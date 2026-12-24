// A follow-up task about money Stripe Billing took says what each side did, as the records stand when it is read: a bill
// here can be issued, paid or credited after the task was opened. Dates of a plan never count as a charge here, and what
// no record shows is said to be unknown. What to do next is one direction: it never asks to give back what a bank may
// still return, or to collect what may already be paid.
import type { Bindings } from '../../auth.server'
import { canRead, type Actor } from '../actor'
import { BALANCE_SQL, holdingDisputeSql, MONEY_HELD_SQL } from '../balance-sql'
import { clockInstant } from '../clock'
import { all, commit, fingerprint, guard, NectarError, one, readsTogether, stmt, type Row } from '../core'
import { daysBetween, formatDate, periodsText, today, type Days } from '../dates'
import { namedMoney } from '../decimal'
import { chargeUnresolvedSql } from '../invoice-voids'
import { UNALLOCATED_SQL } from '../receivables'
import { CARRIED_CREDIT_SQL } from '../usage-correction-records'
import { cameInThen, cameSince, closesOf, type CameIn, type Close, type CloseRecord, type Held, type HeldThen, type Seen } from './both-sides-closes'
import { cameInThere, CHARGED_THERE, keptThere, readFacts, type ChargedThere, type ToldThere } from './charged-there'
import { moneyHere, type Carried, type MoneyHere } from './money-here'

/** `disputed`: a bank has yet to decide on a payment of either side. A charge or refund can also be unresolved.
 * `both_paid`: both hold money for the shared days. `unpaid_here`: a bill here asks for them too. `closed_here`: a bill here holds
 * no money. `draft_here` and `not_billed_here`: Nectar asked the customer for nothing yet. `not_running_here`: the plan ended here
 * before those days. `returned_there`: Stripe holds none of its money any more. */
export type BothSidesState = 'disputed' | 'charge_unresolved' | 'refund_unresolved' | 'both_paid' | 'unpaid_here' | 'closed_here' | 'draft_here' | 'not_billed_here' | 'not_running_here' | 'returned_there'
export interface BillHere {
  invoice: string; number: string | null; currency: string; totalCents: number; receivedCents: number; returnedCents: number
  /** What earlier bills received and credit took on to this one. */
  carried: Carried[]
  creditedCents: number; owedCents: number; moneyHeld: boolean; disputed: boolean; chargeUnresolved: boolean; refundUnresolved: boolean
}
/** `basis` names exactly what is shown, and `changed` says what came in since the task was last closed. */
export interface BothSides { state: BothSidesState; stripe: Omit<ChargedThere, 'customer' | 'unread'>; here: BillHere[]; onNoBill: Held[]; finding: string; next: string; basis: string; changed: string | null }
interface Compared { shown: Omit<BothSides, 'changed'>; seen: Seen; currency: string; both: boolean }

/** One day at the edge belongs to the bill beside it, unless one day is all there is. */
const covers = (row: Row, days: Days) => daysBetween(row.period_start > days.from ? row.period_start : days.from, row.period_end < days.to ? row.period_end : days.to) >= Math.min(2, daysBetween(days.from, days.to))

/** Bills of this plan whose own lines cover shared days, also one its parent pays. */
async function billsHere(env: Bindings, facts: ChargedThere) {
  const lines = await all(env, `SELECT i.id, i.number, i.status, i.currency, i.total_cents, l.period_start, l.period_end, ${BALANCE_SQL} AS owed, ${MONEY_HELD_SQL} AS money_held, ${chargeUnresolvedSql('i.id')} AS unresolved,
      EXISTS(SELECT 1 FROM nc_processor_objects o WHERE o.invoice_id = i.id AND o.status <> 'lost' AND ${holdingDisputeSql('o')}) AS disputed,
      COALESCE((SELECT SUM(n.amount_cents - n.applied_cents) FROM nc_credit_notes n WHERE n.invoice_id = i.id AND ${CARRIED_CREDIT_SQL}), 0) AS credited,
      (EXISTS(SELECT 1 FROM nc_invoice_refunds WHERE invoice_id = i.id AND status IN ('pending','claimed','uncertain'))
        OR EXISTS(SELECT 1 FROM nc_processor_objects WHERE invoice_id = i.id AND kind = 'refund' AND status IN ('pending','requires_action'))) AS refund_unresolved
    FROM nc_invoices i JOIN nc_invoice_lines l ON l.invoice_id = i.id
    WHERE i.status IN ('draft', 'approved', 'issued') AND l.amount_cents <> 0 AND l.period_start < ? AND l.period_end > ?
      AND EXISTS(SELECT 1 FROM nc_subscriptions s WHERE s.provider_ref = ? AND s.customer_id = ? AND (s.id = i.subscription_id OR EXISTS(SELECT 1 FROM nc_hierarchy_sources h WHERE h.invoice_id = i.id AND h.subscription_id = s.id)))
    ORDER BY i.issue_date, i.id`, facts.shared.at(-1)!.to, facts.shared[0]!.from, facts.subscription, facts.customer)
  const bills = new Map(lines.filter(row => facts.shared.some(days => covers(row, days))).map(row => [row.id as string, row]))
  return Promise.all([...bills.values()].map(async row => {
    const money = await moneyHere(env, row.id)
    // Credit carried to a later bill is relief on this one even after it has been used.
    return { issued: row.status === 'issued', money, bill: { invoice: row.id, number: row.number, currency: row.currency, totalCents: row.total_cents, receivedCents: money.receivedCents, returnedCents: money.returnedCents, carried: money.carried,
      moneyHeld: row.status === 'issued' && !!row.money_held, creditedCents: row.credited, owedCents: row.status === 'issued' ? row.owed : 0, disputed: !!row.disputed, chargeUnresolved: !!row.unresolved, refundUnresolved: !!row.refund_unresolved } as BillHere }
  }))
}
/** The customer's money on one bill, wherever it was first received. */
const paidOn = (bill: BillHere) => bill.receivedCents + bill.carried.reduce((sum, row) => sum + row.cents, 0)

/** What both sides hold for the shared days, and all that ever came in. Credit between two of these bills is one receipt. */
function moneyOf({ facts, history }: Told, bills: { bill: BillHere; money: MoneyHere }[]): { held: HeldThen; cameIn: CameIn } {
  const own = new Set(bills.map(row => row.bill.invoice)), nectar = new Map<string, number>(), cameIn: CameIn = { stripe: cameInThere(history) }
  const add = (key: string, cents: number) => { cameIn[key] = (cameIn[key] ?? 0) + cents }
  for (const { bill, money } of bills) {
    const carried = bill.carried.filter(row => !own.has(row.invoice))
    nectar.set(bill.currency, (nectar.get(bill.currency) ?? 0) + bill.receivedCents + carried.reduce((sum, row) => sum + row.cents, 0))
    for (const row of money.payments) add(`payment:${row.payment}`, row.cents)
    for (const row of carried) add(`credit:${row.invoice}`, row.cents)
    for (const row of money.back) cameIn[`back:${row.ref}`] = row.cents
  }
  return { held: { stripe: { currency: facts.currency, cents: keptThere(facts) }, nectar: [...nectar].map(([currency, cents]) => ({ currency, cents })) }, cameIn }
}

/** What Stripe's invoice holds beside the shared days, so that a match on some lines or days is not read as the whole of it. */
function restOf(facts: ChargedThere, stripe: (cents: number) => string) {
  if (facts.whole) return ''
  const outside = facts.theirs.some(line => !facts.shared.some(days => days.from <= line.from && days.to >= line.to)), others = facts.sharedCents !== facts.linesCents
  return ` Not all of Stripe’s invoice is for these days.${others ? ` Only ${stripe(facts.sharedCents)} of its ${stripe(facts.linesCents)}, before tax and discounts, is on lines that reach into them.` : ''}${outside ? ` ${others ? 'Those' : 'Its'} lines run ${periodsText(facts.theirs)}, so only a part of their amount is for the shared days.` : ''}`
}
const sum = (rows: Held[]) => rows.map(row => namedMoney(row.cents, row.currency)).join(' and ')

interface Read { facts: ChargedThere; beside: ChargedThere[]; also: ChargedThere[]; state: BothSidesState; bills: BillHere[]; running: Days[]; ends: string | null; onNoBill: Held[] }
function said({ facts, beside, also, state, bills, running, ends, onNoBill }: Read) {
  const stripe = (cents: number) => namedMoney(cents, facts.currency), kept = keptThere(facts), days = periodsText(facts.shared)
  const list = (rows: BillHere[]) => rows.map(row => row.number).filter(Boolean).join(' and '), names = list(bills)
  const on = (of: 'receivedCents' | 'owedCents' | 'returnedCents' | 'creditedCents') => bills.filter(row => row[of] > 0).map(row => `${namedMoney(row[of], row.currency)} on ${row.number}`).join(' and ')
  const owed = on('owedCents'), returned = on('returnedCents'), credited = on('creditedCents')
  const carried = bills.flatMap(row => row.carried.map(from => `${namedMoney(from.cents, row.currency)} on ${row.number}, as credit from ${from.number}`)).join(' and ')
  const received = [on('receivedCents'), carried].filter(Boolean).join(' and ')
  const onward = `Nectar cannot see whether the plan still runs in Stripe, so look there first. ${ends ? `Here it ends on ${formatDate(ends)}: if you end it in Stripe as well, nobody bills the customer after that.` : 'Then let one side go on billing: end the plan on the other, never on both, or you lose the subscription.'}`
  const back = [facts.refundedCents ? `Stripe gave ${stripe(facts.refundedCents)} back.` : '', facts.lostCents ? `The bank took ${stripe(facts.lostCents)} back from Stripe.` : '',
    facts.dispute === 'closed' ? 'The bank has closed its dispute in Stripe without taking the money back.' : '', returned ? `Of Nectar’s money, ${returned} went back.` : '',
    credited ? `Nectar already gave ${credited} as credit for later bills. Count it even if already used.` : '',
    carried ? 'The customer paid that credit’s money on the earlier bill, so it is one payment. Count it once.' : '',
    also.length ? `Stripe also holds ${also.map(row => `${namedMoney(keptThere(row), row.currency)} on invoice ${row.number}`).join(' and ')} for these days. Settle them together and count Nectar’s money once.` : ''].filter(Boolean).map(text => ` ${text}`).join('')
  const other = bills.some(row => row.currency !== facts.currency) ? ' The two are in different currencies, so compare them with what was agreed.' : ''
  const there = kept > 0 ? `Stripe holds ${stripe(kept)} for ${days}.` : `Stripe holds no money for ${days} any more.`
  const nectar = received ? `Nectar holds ${received} for them.` : owed ? `${owed} is still owed here for them.` : names ? `Nectar’s bill ${names} for them holds no money.` : bills.length ? 'Nectar has only a draft for them.'
    : running.length ? 'Nectar has issued no bill for them.' : 'The plan no longer runs here on them.'
  const held = onNoBill.length ? sum(onNoBill) : '', waits = held ? `, also not the ${held} on no bill` : ''
  const charges = list(bills.filter(row => row.chargeUnresolved)), refunds = list(bills.filter(row => row.refundUnresolved))
  const uncertain = [charges && `A charge on ${charges} has no answer yet. It is not known whether the customer paid here.`,
    refunds && `A refund or credit on ${refunds} is still pending or unconfirmed.`].filter(Boolean).join(' ')
  const check = `Check the outcome on the bill and in Stripe. Until it is known, give nothing back on either side${waits}, issue no credit and collect nothing more. ${onward}`
  const compare = 'Compare both histories for the same service and dates. Check refunds, bank reversals and credits, including goodwill, before giving anything back.'
  const at = bills.filter(row => row.disputed), disputes = [facts.dispute === 'open' ? `Stripe’s payment of ${stripe(facts.paidCents)}` : '', ...beside.map(row => `Stripe’s payment of ${namedMoney(row.paidCents, row.currency)} on invoice ${row.number} for these days`), at.length ? `the payment on Nectar’s bill ${list(at)}` : ''].filter(Boolean).join(' and ')
  const text: Record<BothSidesState, [string, string]> = {
    disputed: [`A dispute on ${disputes} is unresolved. Check how much is in dispute in Stripe.${facts.dispute === 'open' ? '' : ` ${there}`}${uncertain ? ` ${uncertain}` : at.length ? '' : ` ${nectar}`}`,
      `Answer the dispute in Stripe before its deadline. Until the bank has decided${uncertain ? ' and you have checked the unconfirmed outcome' : ''}, give nothing back on either side${waits}, issue no credit and collect nothing more for these days. ${onward}`],
    charge_unresolved: [`${uncertain} ${there}`, check],
    refund_unresolved: [`${uncertain} ${there}`, check],
    both_paid: [`Both sides hold money for ${days}. Stripe holds ${stripe(kept)} and Nectar holds ${received}.${owed ? ` ${owed} remains due here. Do not collect it before comparing the bills.` : ''}${other}`,
      `${compare} ${bills.every(row => paidOn(row) <= row.creditedCents) ? 'The credit already covers the payment here. Do not refund or credit it again.' : 'Return only a verified duplicate amount still outstanding, once, on one side.'} ${onward}`],
    unpaid_here: [`Nectar’s ${bills.length > 1 ? 'bills' : 'bill'} ${names} ${bills.length > 1 ? 'cover' : 'covers'} ${days} too. ${owed} remains due here.${other}`,
      `Compare the lines before you collect it. If they are for the same service, keep one of the two bills. ${onward}`],
    closed_here: [`Nectar’s bill ${names} for ${days} holds no money. Stripe holds ${stripe(kept)}.`, `No refund is due on Nectar’s bill. Do not ask for it again before you have compared the lines of both. ${onward}`],
    draft_here: [`Nectar has a draft for ${days}, not issued, so no payment has been applied to a bill here for these days.`, `Decide which side bills these days before you issue the draft. ${onward}`],
    not_billed_here: [`Nectar has issued no bill for ${periodsText(running)}, so no payment has been applied to a bill here for these days. The next bill run can still bill them.`, `Decide which side bills them before that run, and keep this task open until then. ${onward}`],
    not_running_here: [`The plan ended here${ends ? ` on ${formatDate(ends)}` : ''}, so Nectar has not billed ${days} and no bill run will.`,
      'Nothing here needs a refund or a collection for these days. Stripe is the only side that bills this plan: see there that it still runs, and end it there only if the customer leaves. Then mark this task done.'],
    returned_there: [`${there} ${nectar}`, `Give nothing back here for Stripe’s payment. If the plan still runs in Stripe, its next renewal charges again. ${onward}`],
  }
  const [finding, next] = text[state], waiting = state === 'disputed' || !!uncertain
  const paused = list(bills.filter(row => row.moneyHeld))
  const hold = paused ? ` New charges, bill email, reminders and pay pages for ${paused} are paused. Review Credit held on each bill before releasing it.` : ''
  return { finding: `${finding}${back}${restOf(facts, stripe)}${held ? ` You also hold ${held} from this customer on no bill. Check its purpose and any decision to keep it apart on the invoice.` : ''}${hold}`,
    next: `This task alone does not stop billing here or in Stripe. Pause affected schedules on both sides. An automatic charge of a bill here for these days waits until the owner releases it. ${held && !waiting ? `First find out what the ${held} on no bill is for, and leave it there until you have compared both sides. Keep unrelated deposits separate. Only use or return a verified overpayment once. ` : ''}${next}` }
}

/** Everything Stripe said about one task's invoice. `facts` is its latest word. */
interface Told { task: string; history: ToldThere[]; facts: ChargedThere }

/** `told` holds every such task: a bank can still be deciding on another Stripe invoice for the same days. */
async function compare(env: Bindings, mine: Told, told: Told[]): Promise<Compared> {
  const { facts } = mine
  const others = told.map(row => row.facts).filter(row => row.invoice !== facts.invoice && row.subscription === facts.subscription && row.customer === facts.customer && row.shared.some(a => facts.shared.some(b => a.from < b.to && b.from < a.to)))
  const beside = others.filter(row => row.dispute === 'open'), also = others.filter(row => row.dispute !== 'open' && keptThere(row) > 0)
  const [found, plan, onNoBill] = await Promise.all([billsHere(env, facts), one(env, 'SELECT end_date FROM nc_subscriptions WHERE provider_ref = ? AND customer_id = ?', facts.subscription, facts.customer),
    all<Held>(env, `SELECT p.currency, SUM(${UNALLOCATED_SQL}) AS cents FROM nc_payments p WHERE p.customer_id = ? GROUP BY p.currency HAVING cents > 0 ORDER BY p.currency`, facts.customer)])
  const ends: string | null = plan?.end_date ?? null, running = facts.shared.map(days => ({ from: days.from, to: ends && ends < days.to ? ends : days.to })).filter(days => days.from < days.to)
  const issued = found.filter(row => row.issued), used = issued.length ? issued : found, bills = used.map(row => row.bill), theirs = keptThere(facts)
  const state: BothSidesState = facts.dispute === 'open' || beside.length || issued.some(row => row.bill.disputed) ? 'disputed'
    : issued.some(row => row.bill.chargeUnresolved) ? 'charge_unresolved' : issued.some(row => row.bill.refundUnresolved) ? 'refund_unresolved' : !theirs ? 'returned_there'
    : issued.some(row => paidOn(row.bill) > 0) ? 'both_paid' : issued.some(row => row.bill.owedCents > 0) ? 'unpaid_here' : issued.length ? 'closed_here' : found.length ? 'draft_here' : running.length ? 'not_billed_here' : 'not_running_here'
  const { customer: _customer, unread: _unread, ...stripe } = facts, seen = { state, ...moneyOf(mine, used) }
  return { seen, currency: bills[0]?.currency ?? facts.currency, both: state !== 'disputed' && theirs > 0 && bills.some(bill => paidOn(bill) > 0),
    shown: { state, stripe, here: bills, onNoBill, ...said({ facts, beside, also, state, bills, running, ends, onNoBill }), basis: await fingerprint({ stripe, here: bills, onNoBill, seen }) } }
}

/** Every task of this kind with all that Stripe said, read in one pass over the record. */
async function toldTasks(env: Bindings): Promise<Map<string, Told>> {
  const told = new Map<string, Told>()
  for (const row of await all(env, 'SELECT seq, subject, detail FROM nc_audit WHERE action = ? ORDER BY seq', CHARGED_THERE)) {
    const facts = readFacts(row.detail)
    if (facts) told.set(row.subject, { task: row.subject, facts, history: [...told.get(row.subject)?.history ?? [], { seq: row.seq, facts }] })
  }
  return told
}

/** What came in since the task was last closed. */
const changedSince = async (env: Bindings, told: Told, { seen, shown, currency }: Compared, close: CloseRecord | undefined) =>
  cameSince(await cameInThen(env, close, told.history, shown.here.map(bill => bill.invoice)), seen.cameIn, told.facts.currency, currency)

/** A bill that asks for money for days Stripe holds money for. Closing its task settles nothing about it. */
const stillAsks = ({ shown: { state, here } }: Compared) => state === 'returned_there' ? [] : here.filter(bill => bill.owedCents > 0 || bill.chargeUnresolved || state === 'draft_here')

/** Adds both sides to each open task that needs them, for a reader who may see bills and payments. A closed task gets them as
 * `sinceClosed` when money came in after it was closed or a bill here still asks for it. `closes` keeps every outcome. */
export async function withBothSides(source: Bindings, actor: Actor, tasks: Row[]): Promise<Row[]> {
  if (!canRead(actor, 'invoices') || !canRead(actor, 'payments') || !tasks.some(row => row.created_by === 'system:processor')) return tasks
  const told = await toldTasks(source), every = [...told.values()], env = readsTogether(source), closes = await closesOf(source, tasks.map(row => row.id).filter(id => told.has(id)))
  return Promise.all(tasks.map(async row => {
    const mine = told.get(row.id)
    if (!mine) return row
    const before = closes.get(row.id) ?? [], shownCloses = before.map(({ seq: _seq, cameIn: _cameIn, ...close }): Close => close)
    if (row.status === 'done' && !keptThere(mine.facts)) return { ...row, closes: shownCloses }
    const compared = await compare(env, mine, every), changed = before.length ? await changedSince(env, mine, compared, before.at(-1)) || null : null
    const sides: BothSides = { ...compared.shown, changed }
    if (row.status === 'open') return { ...row, closes: shownCloses, bothSides: sides }
    return { ...row, closes: shownCloses, ...changed || stillAsks(compared).length ? { sinceClosed: { ...sides, opensAgain: !!changed && compared.both } } : {} }
  }))
}

/** Every task of this kind that is `status`, for a customer who was not erased. */
async function tasksThat(env: Bindings, told: Map<string, Told>, status: 'open' | 'done') {
  const rows = told.size ? await all(env, 'SELECT t.id, t.done_at FROM nc_tasks t JOIN nc_customers c ON c.id = t.customer_id WHERE t.id IN (SELECT value FROM json_each(?)) AND t.status = ? AND c.erased_at IS NULL', JSON.stringify([...told.keys()]), status) : []
  // Once a task is closed, only money that Stripe still has can matter to it.
  return rows.map(row => ({ doneAt: row.done_at as number, told: told.get(row.id)! })).filter(row => status === 'open' || keptThere(row.told.facts) > 0)
}

/** Bills here that a person has yet to compare with Stripe's before anybody collects them. An open task asks for all of its
 * bills. Closing it early does not take the question away: a bill that still asks for those days stays in the set. */
export async function billsToCompare(source: Bindings): Promise<Set<string>> {
  const told = await toldTasks(source), every = [...told.values()], env = readsTogether(source)
  const of = async (status: 'open' | 'done', which: (compared: Compared) => BillHere[]) => (await Promise.all((await tasksThat(source, told, status)).map(async row => which(await compare(env, row.told, every))))).flat()
  const bills = await Promise.all([of('open', compared => compared.shown.state === 'returned_there' ? [] : compared.shown.here), of('done', stillAsks)])
  return new Set(bills.flat().map(bill => bill.invoice))
}

/** What a person who closes such a task has before them, or null for any other task. */
export async function closedWith(env: Bindings, task: Row): Promise<{ seen: Seen; basis: string } | null> {
  if (task.created_by !== 'system:processor') return null
  const told = await toldTasks(env), mine = told.get(task.id)
  if (!mine) return null
  const { seen, shown } = await compare(env, mine, [...told.values()])
  return { seen, basis: shown.basis }
}

/** Opens a closed task again when both sides hold money and some of it came in, or came back, after the close. Each task stands
 * alone: one that fails is reported and tried again by the next daily run. Nothing is charged, ended, refunded or mailed. */
export async function reopenPaidTwice(env: Bindings): Promise<{ status: 'failed' } | null> {
  const told = await toldTasks(env), every = [...told.values()], tasks = await tasksThat(env, told, 'done')
  if (!tasks.length) return null
  const closes = await closesOf(env, tasks.map(row => row.told.task)), { timezone } = (await one(env, 'SELECT timezone FROM nc_business WHERE singleton=1'))!, at = clockInstant(env), together = readsTogether(env)
  const reopening = async (through: Bindings, { told: mine }: (typeof tasks)[number]) => {
    const compared = await compare(through, mine, every), close = closes.get(mine.task)?.at(-1)
    const changed = compared.both ? await changedSince(through, mine, compared, close) : ''
    return changed ? { reason: 'both_paid', changed, before: close?.held ?? null, after: compared.seen.held } : null
  }
  // Reads go together. One that breaks its group is read again by itself, so it hides no other task.
  const found = await Promise.all(tasks.map(row => reopening(together, row).catch(() => reopening(env, row)).catch(() => 'failed' as const)))
  let failed = found.includes('failed')
  for (const [index, { told: { task }, doneAt }] of tasks.entries()) {
    const detail = found[index]
    if (!detail || detail === 'failed') continue
    try {
      await commit(env, [guard(env, 'stale', "EXISTS(SELECT 1 FROM nc_tasks t JOIN nc_customers c ON c.id = t.customer_id WHERE t.id = ? AND t.status = 'done' AND t.done_at = ? AND c.erased_at IS NULL)", task, doneAt),
        stmt(env, "UPDATE nc_tasks SET status = 'open', due_date = ? WHERE id = ?", today(timezone, at), task)], { actor: 'system:processor', action: 'task.reopen', subject: task, detail })
    } catch (error) {
      // Somebody else opened or erased it in the meantime, so there is nothing left to do.
      failed ||= !(error instanceof NectarError && error.code === 'stale')
    }
  }
  return failed ? { status: 'failed' } : null
}
