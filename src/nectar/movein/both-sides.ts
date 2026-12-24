// A follow-up task about money Stripe Billing took says what each side did, as the records stand when it is read: a bill
// here can be issued, paid or credited after the task was opened. Dates of a plan never count as a charge here, and what
// no record shows is said to be unknown. What to do next is one direction: it never asks to give back what a bank may
// still return, or to collect what may already be paid.
import type { Bindings } from '../../auth.server'
import { canRead, type Actor } from '../actor'
import { BALANCE_SQL, holdingDisputeSql, MONEY_HELD_SQL, PROCESSOR_REVERSED_SQL, reopenedSql } from '../balance-sql'
import { clockInstant } from '../clock'
import { all, commit, guard, one, readsTogether, stmt, type Row } from '../core'
import { daysBetween, formatDate, periodsText, today, type Days } from '../dates'
import { namedMoney } from '../decimal'
import { chargeUnresolvedSql } from '../invoice-voids'
import { UNALLOCATED_SQL } from '../receivables'
import { cashReturnedCents } from '../refund-credits'
import { CARRIED_CREDIT_SQL } from '../usage-correction-records'
import { CHARGED_THERE, keptThere, latestChargedThere, readFacts, type ChargedThere } from './charged-there'

/** `disputed`: a bank has yet to decide on a payment of either side. A charge or refund can also be unresolved.
 * `both_paid`: both hold money for the shared days. `unpaid_here`: a bill here asks for them too. `closed_here`: a bill here holds
 * no money. `draft_here` and `not_billed_here`: Nectar asked the customer for nothing yet. `not_running_here`: the plan ended here
 * before those days. `returned_there`: Stripe holds none of its money any more. */
export type BothSidesState = 'disputed' | 'charge_unresolved' | 'refund_unresolved' | 'both_paid' | 'unpaid_here' | 'closed_here' | 'draft_here' | 'not_billed_here' | 'not_running_here' | 'returned_there'
export interface BillHere {
  invoice: string; number: string | null; currency: string; totalCents: number; receivedCents: number; returnedCents: number
  creditedCents: number; owedCents: number; moneyHeld: boolean; disputed: boolean; chargeUnresolved: boolean; refundUnresolved: boolean
}
interface Held { currency: string; cents: number }
export interface BothSides { state: BothSidesState; stripe: Omit<ChargedThere, 'customer'>; here: BillHere[]; onNoBill: Held[]; finding: string; next: string }

/** One day at the edge belongs to the bill beside it, unless one day is all there is. */
const covers = (row: Row, days: Days) => daysBetween(row.period_start > days.from ? row.period_start : days.from, row.period_end < days.to ? row.period_end : days.to) >= Math.min(2, daysBetween(days.from, days.to))

/** Bills of this plan whose own lines cover shared days, also one its parent pays. */
async function billsHere(env: Bindings, facts: ChargedThere) {
  const lines = await all(env, `SELECT i.id, i.number, i.status, i.currency, i.total_cents, l.period_start, l.period_end, ${BALANCE_SQL} AS owed, ${MONEY_HELD_SQL} AS money_held, ${chargeUnresolvedSql('i.id')} AS unresolved,
      EXISTS(SELECT 1 FROM nc_processor_objects o WHERE o.invoice_id = i.id AND o.status <> 'lost' AND ${holdingDisputeSql('o')}) AS disputed,
      COALESCE((SELECT SUM(o.amount_cents) FROM nc_processor_objects o WHERE o.invoice_id = i.id AND o.kind = 'dispute' AND o.status = 'lost' AND NOT ${reopenedSql('o.account_ref', 'o.object_ref')}), 0) AS lost,
      ${PROCESSOR_REVERSED_SQL} AS reversed,
      COALESCE((SELECT SUM(n.amount_cents - n.applied_cents) FROM nc_credit_notes n WHERE n.invoice_id = i.id AND ${CARRIED_CREDIT_SQL}), 0) AS credited,
      (EXISTS(SELECT 1 FROM nc_invoice_refunds WHERE invoice_id = i.id AND status IN ('pending','claimed','uncertain'))
        OR EXISTS(SELECT 1 FROM nc_processor_objects WHERE invoice_id = i.id AND kind = 'refund' AND status IN ('pending','requires_action'))) AS refund_unresolved,
      COALESCE((SELECT SUM(amount_cents) FROM nc_allocations WHERE invoice_id = i.id), 0) AS received
    FROM nc_invoices i JOIN nc_invoice_lines l ON l.invoice_id = i.id
    WHERE i.status IN ('draft', 'approved', 'issued') AND l.amount_cents <> 0 AND l.period_start < ? AND l.period_end > ?
      AND EXISTS(SELECT 1 FROM nc_subscriptions s WHERE s.provider_ref = ? AND s.customer_id = ? AND (s.id = i.subscription_id OR EXISTS(SELECT 1 FROM nc_hierarchy_sources h WHERE h.invoice_id = i.id AND h.subscription_id = s.id)))
    ORDER BY i.issue_date, i.id`, facts.shared.at(-1)!.to, facts.shared[0]!.from, facts.subscription, facts.customer)
  const bills = new Map(lines.filter(row => facts.shared.some(days => covers(row, days))).map(row => [row.id as string, row]))
  return Promise.all([...bills.values()].map(async row => {
    // A reopened bill records its return as a reversal instead. Credit carried to a later bill is relief even
    // after it has been used, but a credit note for a cash refund must never count a second time.
    const returnedCents = row.received > 0 ? Math.min(row.received, row.reversed + row.lost + await cashReturnedCents(env, row.id)) : 0
    return { issued: row.status === 'issued', bill: { invoice: row.id, number: row.number, currency: row.currency, totalCents: row.total_cents, receivedCents: row.received - returnedCents, returnedCents,
      moneyHeld: row.status === 'issued' && !!row.money_held, creditedCents: row.credited, owedCents: row.status === 'issued' ? row.owed : 0, disputed: !!row.disputed, chargeUnresolved: !!row.unresolved, refundUnresolved: !!row.refund_unresolved } as BillHere }
  }))
}

/** What Stripe's invoice holds beside the shared days, so that a match on some lines or days is not read as the whole of it. */
function restOf(facts: ChargedThere, stripe: (cents: number) => string) {
  if (facts.whole) return ''
  const outside = facts.theirs.some(line => !facts.shared.some(days => days.from <= line.from && days.to >= line.to)), others = facts.sharedCents !== facts.linesCents
  return ` Not all of Stripe’s invoice is for these days.${others ? ` Only ${stripe(facts.sharedCents)} of its ${stripe(facts.linesCents)}, before tax and discounts, is on lines that reach into them.` : ''}${outside ? ` ${others ? 'Those' : 'Its'} lines run ${periodsText(facts.theirs)}, so only a part of their amount is for the shared days.` : ''}`
}
const sum = (rows: Held[]) => rows.map(row => namedMoney(row.cents, row.currency)).join(' and ')

interface Read { facts: ChargedThere; beside: ChargedThere[]; state: BothSidesState; bills: BillHere[]; running: Days[]; ends: string | null; onNoBill: Held[] }
function said({ facts, beside, state, bills, running, ends, onNoBill }: Read) {
  const stripe = (cents: number) => namedMoney(cents, facts.currency), kept = keptThere(facts), days = periodsText(facts.shared)
  const list = (rows: BillHere[]) => rows.map(row => row.number).filter(Boolean).join(' and '), names = list(bills)
  const on = (of: 'receivedCents' | 'owedCents' | 'returnedCents' | 'creditedCents') => bills.filter(row => row[of] > 0).map(row => `${namedMoney(row[of], row.currency)} on ${row.number}`).join(' and ')
  const received = on('receivedCents'), owed = on('owedCents'), returned = on('returnedCents'), credited = on('creditedCents')
  const onward = `Nectar cannot see whether the plan still runs in Stripe, so look there first. ${ends ? `Here it ends on ${formatDate(ends)}: if you end it in Stripe as well, nobody bills the customer after that.` : 'Then let one side go on billing: end the plan on the other, never on both, or you lose the subscription.'}`
  const back = [facts.refundedCents ? `Stripe gave ${stripe(facts.refundedCents)} back.` : '', facts.lostCents ? `The bank took ${stripe(facts.lostCents)} back from Stripe.` : '',
    facts.dispute === 'closed' ? 'The bank has closed its dispute in Stripe without taking the money back.' : '', returned ? `Of Nectar’s money, ${returned} went back.` : '',
    credited ? `Nectar already gave ${credited} as credit for later bills. Count it even if already used.` : ''].filter(Boolean).map(text => ` ${text}`).join('')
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
      `${compare} ${bills.every(row => row.receivedCents <= row.creditedCents) ? 'The credit already covers the payment here. Do not refund or credit it again.' : 'Return only a verified duplicate amount still outstanding, once, on one side.'} ${onward}`],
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
    next: `This task alone does not stop billing or collection. Pause affected schedules on both sides. ${held && !waiting ? `First find out what the ${held} on no bill is for, and leave it there until you have compared both sides. Keep unrelated deposits separate. Only use or return a verified overpayment once. ` : ''}${next}` }
}

/** `told` are the facts of every such task: a bank can still be deciding on another Stripe invoice for the same days. */
async function bothSides(env: Bindings, facts: ChargedThere, told: ChargedThere[]): Promise<BothSides> {
  const beside = told.filter(row => row.dispute === 'open' && row.invoice !== facts.invoice && row.subscription === facts.subscription && row.customer === facts.customer && row.shared.some(a => facts.shared.some(b => a.from < b.to && b.from < a.to)))
  const [found, plan, onNoBill] = await Promise.all([billsHere(env, facts), one(env, 'SELECT end_date FROM nc_subscriptions WHERE provider_ref = ? AND customer_id = ?', facts.subscription, facts.customer),
    all<Held>(env, `SELECT p.currency, SUM(${UNALLOCATED_SQL}) AS cents FROM nc_payments p WHERE p.customer_id = ? GROUP BY p.currency HAVING cents > 0 ORDER BY p.currency`, facts.customer)])
  const ends: string | null = plan?.end_date ?? null, running = facts.shared.map(days => ({ from: days.from, to: ends && ends < days.to ? ends : days.to })).filter(days => days.from < days.to)
  const issued = found.filter(row => row.issued).map(row => row.bill), bills = issued.length ? issued : found.map(row => row.bill)
  const state: BothSidesState = facts.dispute === 'open' || beside.length || issued.some(row => row.disputed) ? 'disputed'
    : issued.some(row => row.chargeUnresolved) ? 'charge_unresolved' : issued.some(row => row.refundUnresolved) ? 'refund_unresolved' : !keptThere(facts) ? 'returned_there'
    : issued.some(row => row.receivedCents > 0) ? 'both_paid' : issued.some(row => row.owedCents > 0) ? 'unpaid_here' : issued.length ? 'closed_here' : found.length ? 'draft_here' : running.length ? 'not_billed_here' : 'not_running_here'
  const { customer: _customer, ...stripe } = facts
  return { state, stripe, here: bills, onNoBill, ...said({ facts, beside, state, bills, running, ends, onNoBill }) }
}

/** The latest facts of every task of this kind, by task, read in one pass over the record. */
const toldFacts = async (env: Bindings) => new Map((await all(env, 'SELECT subject, detail, MAX(seq) FROM nc_audit WHERE action = ? GROUP BY subject', CHARGED_THERE))
  .map(row => [row.subject as string, readFacts(row.detail)] as const).filter((entry): entry is readonly [string, ChargedThere] => !!entry[1]))

/** Adds both sides to each open task that needs them, for a reader who may see bills and payments. */
export async function withBothSides(source: Bindings, actor: Actor, tasks: Row[]): Promise<Row[]> {
  const asks = (row: Row) => row.status === 'open' && row.created_by === 'system:processor'
  if (!canRead(actor, 'invoices') || !canRead(actor, 'payments') || !tasks.some(asks)) return tasks
  const told = await toldFacts(source), facts = [...told.values()], env = readsTogether(source)
  return Promise.all(tasks.map(async row => asks(row) && told.has(row.id) ? { ...row, bothSides: await bothSides(env, told.get(row.id)!, facts) } : row))
}

/** Every task of this kind that is `status`, for a customer who was not erased, with both sides. */
async function every(source: Bindings, status: 'open' | 'done') {
  const told = await toldFacts(source)
  if (!told.size) return []
  const facts = [...told.values()], env = readsTogether(source), rows = await all(source, `WITH closed AS MATERIALIZED (SELECT subject, json_extract(detail, '$.paidHere') AS paid_here, MAX(seq) FROM nc_audit WHERE action = 'task.complete' GROUP BY subject)
    SELECT t.id, t.done_at, closed.paid_here FROM nc_tasks t JOIN nc_customers c ON c.id = t.customer_id LEFT JOIN closed ON closed.subject = t.id
    WHERE t.id IN (SELECT value FROM json_each(?)) AND t.status = ? AND c.erased_at IS NULL`, JSON.stringify([...told.keys()]), status)
  // Money that was in view when a person closed the task was dismissed with it.
  return Promise.all(rows.filter(row => status === 'open' || row.paid_here === 0).map(async task => ({ task, ...await bothSides(env, told.get(task.id)!, facts) })))
}

/** Bills here that an open task asks a person to compare with Stripe's before anybody collects them. */
export const billsToCompare = async (env: Bindings) => new Set((await every(env, 'open')).filter(row => row.state !== 'returned_there').flatMap(row => row.here.map(bill => bill.invoice)))

/** What a person who closes such a task had before them: whether a bill here held money for those days. */
export async function closedWith(env: Bindings, task: Row): Promise<{ paidHere?: boolean }> {
  const facts = task.created_by === 'system:processor' ? await latestChargedThere(env, task.id) : null
  return facts ? { paidHere: (await bothSides(env, facts, [])).here.some(bill => bill.receivedCents > 0) } : {}
}

/** A task closed before Nectar had any money for those days did not decide on two payments. Once both sides hold money it is
 * opened again, one time: closing it then is final. Nothing is charged, ended, refunded or mailed. */
export async function reopenPaidTwice(env: Bindings) {
  const paid = (await every(env, 'done')).filter(row => row.state === 'both_paid')
  if (!paid.length) return
  const timezone = (await one(env, 'SELECT timezone FROM nc_business WHERE singleton=1'))!.timezone, at = clockInstant(env)
  for (const { task } of paid) await commit(env, [guard(env, 'stale', "EXISTS(SELECT 1 FROM nc_tasks t JOIN nc_customers c ON c.id = t.customer_id WHERE t.id = ? AND t.status = 'done' AND t.done_at = ? AND c.erased_at IS NULL)", task.id, task.done_at),
    stmt(env, "UPDATE nc_tasks SET status = 'open', due_date = ? WHERE id = ?", today(timezone, at), task.id)], { actor: 'system:processor', action: 'task.reopen', subject: task.id, detail: { reason: 'both_paid' } })
}
