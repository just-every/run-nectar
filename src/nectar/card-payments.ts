// Card money taken outside Nectar: a card machine at the desk, a payment link
// elsewhere. No bank line and no processor event proves it, so it rests on what
// somebody said. An agent may bring that word; only a person who may record
// payments makes it a payment. One yes covers a whole list, and each payment is
// an ordinary one on its bill, marked as told and never as seen by Nectar.
import type { Bindings } from '../auth.server'
import { actorLabel, requireCapability, requireRead, type Actor } from './actor'
import { BALANCE_SQL } from './balance-sql'
import { requireBusiness } from './business'
import { clockInstant } from './clock'
import { all, commit, guard, insist, NectarError, newId, now, one, parseJson, stmt, type Audit, type Row } from './core'
import { billingCurrency } from './currency'
import { creditPolicy } from './credit-policy'
import { daysBetween, requireDate, today } from './dates'
import { cents, plainMoney } from './decimal'
import { Input } from './input'
import { alertStatements } from './notifications'
import { deliverAlerts } from './notification-mail'
import { invoicePageTakingSql } from './payment-links-invoice'
import { cardTakenOutside } from './payment-mode'
import { withdrawn } from './proposal-withdraw'
import { allocationFactStatements, paymentFactStatement, UNALLOCATED_SQL } from './receivables'
import { asideSeen, keepAside, SET_ASIDE_NEXT, setAsideJson, setAsides, type SetAside } from './set-aside'
import { carriedUsageCredits, usageCreditAllocations } from './usage-correction-records'

/** One list stays one transaction and one page a person can read. */
export const MAX_CARD_PAYMENTS = 40
/** Two entries of one amount this close together can be the same money, as in bank matching. */
const SAME_MONEY_DAYS = 5
export const OUTSIDE_CARD = 'Card payment taken outside Nectar.'
const FACTS = ['amount', 'received_on', 'reference', 'told', 'told_by', 'separate_from']
const IN = 'IN (SELECT value FROM json_each(?))'

/** What was said about one card payment. `creditCents` is the part above the bill, fixed when the payment was
 * brought and shown to whoever says yes. It stays as the customer's credit. */
export interface CardFacts { amountCents: number; receivedOn: string; reference: string; told: string; toldBy: string; separateFrom?: string; creditCents?: number }
export interface CardLine extends CardFacts { invoice: string; number: string; customer: string; customerName: string; currency: string }
interface Known { id: string; customerName: string; reference: string; receivedOn: string; amountCents: number; method: string; bills: string[]; left: number }
/** `beside` is money already in that a person said this payment is not. `owedCents` is what the bill asks for before it. */
export type Verdict = { state: 'fits'; creditCents: number; owedCents: number; beside: Known[] } | { state: 'recorded'; payment: Known } | { state: 'refused'; code: string; detail?: Row }
interface Bill { id: string; number: string; status: string; currency: string; customer: string; balance: number; paying: boolean }

/** What to do about a payment Nectar did not take. The door, the API and the approval page say the same. */
export const CARD_NEXT: Record<string, string> = {
  invoice_not_found: 'No issued bill has this number or invoice ID. Read the number on the bill. A bill that still waits for approval has none yet: say what was paid when you prepare it, as card_payment in nectar.bills.propose.',
  invoice_not_issued: 'This bill is not issued yet. A person issues it first; then send this payment again.',
  invoice_already_settled: 'This bill is already paid, and nothing was added; detail.payments says with what and how. Ask a person whether this card payment is other money. If it is, the customer paid twice: send it again with separate_from set to detail.separate_from. After a yes it stays as the customer’s credit, until a person uses it for another bill or gives it back.',
  invoice_not_owed: 'This bill asks for nothing any more: it was voided, credited or written off. If it was replaced, detail names the new bill: send the payment for that one. Otherwise ask a person what the card payment was for.',
  invoice_payment_in_progress: 'The customer is paying this bill online now. Look again in a few minutes. Ask whether they paid twice before you send it again.',
  currency_mismatch: 'The bill is in another currency, which detail names, and Nectar never converts. Check the card receipt. If the card really was charged in the other currency, a person decides what it settles.',
  card_payment_waiting: 'Another card payment brought for this bill waits for a yes and covers it, or part of it; detail gives how much. If it is the same money under another reference, leave it. If it is other money, send it again once the waiting one is decided.',
  exceeds_balance: 'The bill owes less than when this was brought; detail gives how much. Check the receipt and send the payment again: the new list then shows what would stay as the customer’s credit.',
  credit_changed: 'What the bill owes changed since this was brought, so another part of the money would stay as credit than the page said; detail gives both. Send the payment again: the new list shows the right part.',
  not_offered: 'It did not fit when the person opened the list, so they could not say yes to it. It fits now: send it again.',
  reference_in_use: 'This reference already names another payment; detail shows it. If it is the same money, leave it. If one card payment covered several bills, or the machine gives one number for the day, add the bill number to each reference.',
  payment_may_be_recorded: 'A payment of the same amount from this customer around the same day is already in; detail shows it. Ask whether it is the same money. If it is, leave it: a person puts it on the right bill when it is on none. If it really is other money, send it again with separate_from set to detail.separate_from.',
  received_on_in_future: 'The day has not come yet in the company’s timezone. Send the day on the card receipt.',
  bill_cancelled: 'A person cancelled this bill before it was issued, so its card payment was not recorded either. Ask what the customer paid for. If a new bill takes its place, say the payment with that one, as card_payment in nectar.bills.propose.',
  card_payments_changed: 'Other records changed at the same moment, and nothing was recorded. Send the same request again.',
  card_payments_required: 'Send payments: a list of 1 to 40, each with bill, amount, currency, received_on, reference, told and told_by.',
}

const OTHER_WORDS = 'The same amount is already on this bill as a card payment, under the reference in payment, so it was taken for the same money and not counted again. If the receipts show two charges, the customer paid twice: once a person confirmed that, send it again with separate_from set to that payment’s ID. It then stays as the customer’s credit.'
const CREDIT = 'credit_cents is the part above what the bill owes. Check the amount against the receipt and tell the company. After a yes that part stays as the customer’s credit.'
const SHARED = 'The same reference also waits for the bill in same_reference. One receipt is one payment: read the receipts again and tell the company which bill it belongs to. If one card payment covered both bills, add the bill number to each reference.'

const readFacts = (value: unknown, extra: string[] = []) => {
  insist(value && typeof value === 'object' && !Array.isArray(value), 'invalid_card_payment')
  const input = Input.of(value as Row)
  input.only([...FACTS, ...extra])
  const amountCents = cents(input.text('amount', { max: 20 }))
  insist(amountCents > 0, 'invalid_amount')
  const separateFrom = input.text('separate_from', { max: 100, optional: true })
  return { input, facts: { amountCents, receivedOn: requireDate(input.text('received_on', { max: 10 }), 'received_on'), reference: input.text('reference', { max: 120 }),
    told: input.text('told', { max: 400 }), toldBy: input.text('told_by', { max: 120 }), ...(separateFrom ? { separateFrom } : {}) } as CardFacts }
}
const notAhead = (facts: CardFacts, day: string) => insist(facts.receivedOn <= day, 'received_on_in_future', 400, { today: day })

/** The words the payment keeps for good. The bill it was brought for stands in them, also when it pays none of it. */
const broughtFor = (number: string) => `${OUTSIDE_CARD} Nectar did not see the card charge. Brought for ${number} by `
const evidence = (line: CardLine, agent: string, proposal: string, approver: string) =>
  `${broughtFor(line.number)}${agent}, approved by ${approver}, proposal ${proposal}. ${line.toldBy} said: “${line.told}”`

/** Money already in, in the order it was recorded. `outside` is card money a person recorded. */
type Money = Known & { customer: string; currency: string; outside: boolean; evidence: string }

/** Judges each payment against its bill and the money already in, in order, so two lines never spend one balance twice. */
function judge(lines: CardLine[], bills: Bill[], known: Money[], ends: Row[]): Verdict[] {
  const left = new Map(bills.map(bill => [bill.id, bill.balance])), named = new Set<string>(), credited: CardLine[] = []
  const shown = ({ id, customerName, reference, receivedOn, amountCents, method, bills: on, left }: Known): Known => ({ id, customerName, reference, receivedOn, amountCents, method, bills: on, left })
  return lines.map((line): Verdict => {
    const refused = (code: string, detail?: Row): Verdict => ({ state: 'refused', code, ...(detail ? { detail } : {}) })
    const bill = bills.find(row => row.id === line.invoice)
    if (!bill) return refused('invoice_not_found')
    // Whoever named a payment had read every one recorded up to it. One recorded later is asked about again.
    const told = known.findIndex(row => row.id === line.separateFrom), unasked = (row: Money) => known.indexOf(row) > told
    const same = (row: Money) => row.amountCents === line.amountCents && row.currency === line.currency
    const own = known.find(row => row.customer === bill.customer && row.reference === line.reference)
    if (own) return same(own) && (own.bills.includes(bill.number) || own.outside && !!bill.number && own.evidence.startsWith(broughtFor(bill.number))) ? { state: 'recorded', payment: shown(own) }
      : same(own) && own.left >= line.amountCents && unasked(own) ? refused('payment_may_be_recorded', { payment: shown(own), separate_from: own.id }) : refused('reference_in_use', { payment: shown(own) })
    if (bill.status !== 'issued') return refused('invoice_not_issued')
    const other = known.find(row => row.reference === line.reference)
    if (other || named.has(line.reference)) return refused('reference_in_use', other ? { payment: shown(other) } : { named_twice: true })
    if (bill.currency !== line.currency) return refused('currency_mismatch', { bill_currency: bill.currency })
    // Someone may have typed the same money under other words.
    const twins = known.filter(row => row.customer === bill.customer && same(row) && Math.abs(daysBetween(row.receivedOn, line.receivedOn)) <= SAME_MONEY_DAYS && (row.bills.includes(bill.number) || row.left > 0))
    const twin = twins.findLast(unasked), owed = left.get(bill.id)!
    // Only card money can be this card payment. A transfer or an online charge of the same amount is other money until a person says.
    const typed = owed <= 0 && twins.find(row => row.outside && unasked(row) && row.bills.includes(bill.number))
    if (typed) return { state: 'recorded', payment: shown(typed) }
    const beside = known.filter(row => twins.includes(row) || bill.balance <= 0 && row.bills.includes(bill.number))
    if (bill.balance <= 0) {
      const paid = beside.some(row => row.bills.includes(bill.number)), end = ends.find(row => row.invoice_id === bill.id)
      if (!paid || end) return refused('invoice_not_owed', end ? { replaced_by: end.number ?? null } : undefined)
      if (beside.some(unasked)) return refused('invoice_already_settled', { payments: beside.map(shown), separate_from: beside.at(-1)!.id })
    }
    if (twin) return refused('payment_may_be_recorded', { payment: shown(twin), separate_from: twin.id })
    if (bill.paying) return refused('invoice_payment_in_progress')
    if (line.amountCents > owed && owed < bill.balance) return refused('card_payment_waiting', { owed_cents: bill.balance, waiting_cents: bill.balance - owed })
    if (credited.some(row => row.invoice === line.invoice && row.amountCents === line.amountCents)) return refused('card_payment_waiting', { owed_cents: owed, waiting_cents: line.amountCents })
    // What is above the bill stays with the customer. A yes covers only the part its page showed.
    const creditCents = Math.max(0, line.amountCents - Math.max(0, owed)), agreed = line.creditCents ?? creditCents
    if (creditCents !== agreed) return agreed ? refused('credit_changed', { owed_cents: owed, credit_cents: creditCents, shown_cents: agreed }) : refused('exceeds_balance', { owed_cents: owed })
    left.set(bill.id, owed - line.amountCents + creditCents)
    if (creditCents) credited.push(line)
    named.add(line.reference)
    return { state: 'fits', creditCents, owedCents: Math.max(0, owed), beside: beside.map(shown) }
  })
}

/** Reads the bills and the money already in for these lines, and judges any order of them on that one reading.
 * `planned` stands in for a bill that is not issued yet. */
async function reading(env: Bindings, lines: CardLine[], planned?: Bill): Promise<(lines: CardLine[]) => Verdict[]> {
  if (!lines.length) return () => []
  const ids = JSON.stringify([...new Set(lines.map(line => line.invoice))]), customers = JSON.stringify([...new Set(lines.map(line => line.customer))])
  const references = JSON.stringify([...new Set(lines.map(line => line.reference))])
  const [bills, known, ends] = await Promise.all([
    planned ? [] : all(env, `SELECT i.id,i.number,i.status,i.currency,i.customer_id,${BALANCE_SQL} AS balance,
        EXISTS(SELECT 1 FROM nc_invoice_partial_reservations r WHERE r.invoice_id=i.id) OR ${invoicePageTakingSql('i.id')} AS paying
      FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id WHERE i.id ${IN} AND c.erased_at IS NULL`, ids),
    // Money near these days, money on these bills, and any payment that already has one of these references.
    all(env, `SELECT p.id,p.customer_id,(SELECT name FROM nc_customers WHERE id=p.customer_id) AS customer_name,p.reference,p.received_on,p.amount_cents,p.currency,p.method,p.evidence,${cardTakenOutside('p')} AS outside,${UNALLOCATED_SQL} AS left_cents,
        (SELECT json_group_array(DISTINCT i.number) FROM nc_allocations a JOIN nc_invoices i ON i.id=a.invoice_id WHERE a.payment_id=p.id) AS bills
      FROM nc_payments p WHERE (p.reference ${IN} OR p.customer_id ${IN} AND p.amount_cents IN (SELECT value FROM json_each(?)) OR p.id IN (SELECT payment_id FROM nc_allocations WHERE invoice_id ${IN}))
      AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=p.id) ORDER BY p.recorded_at,p.rowid`, references, customers, JSON.stringify([...new Set(lines.map(line => line.amountCents))]), ids),
    planned ? [] : all(env, `SELECT n.invoice_id,(SELECT number FROM nc_invoices WHERE id=n.void_replacement_id) AS number FROM nc_credit_notes n WHERE n.void_replacement_id IS NOT NULL AND n.invoice_id ${IN}`, ids),
  ])
  const owed: Bill[] = planned ? [planned] : bills.map(row => ({ id: row.id, number: row.number, status: row.status, currency: row.currency, customer: row.customer_id, balance: row.balance, paying: !!row.paying }))
  const money: Money[] = known.map(row => ({ id: row.id, customer: row.customer_id, customerName: row.customer_name, reference: row.reference, receivedOn: row.received_on, amountCents: row.amount_cents, currency: row.currency, method: row.method, left: row.left_cents, bills: parseJson<string[]>(row.bills, []), outside: !!row.outside, evidence: row.evidence }))
  return some => judge(some, owed, money, ends)
}
const verdicts = async (env: Bindings, lines: CardLine[], planned?: Bill) => (await reading(env, lines, planned))(lines)

/** The payment, its allocation and their audits. Every write of a card payment goes through here. What is above the
 * bill is on no bill, which is what Nectar already keeps as a customer's credit. */
function cardStatements(env: Bindings, actor: Actor, line: CardLine, creditCents: number, proposal: Row, approver: string) {
  const payment = newId(), allocation = newId(), by = actorLabel(actor), onBill = line.amountCents - creditCents
  return { payment, statements: [
    guard(env, 'customer_erased', 'EXISTS(SELECT 1 FROM nc_customers WHERE id=? AND erased_at IS NULL)', line.customer),
    paymentFactStatement(env, actor, { paymentId: payment, customerId: line.customer, amountCents: line.amountCents, receivedOn: line.receivedOn, method: 'card_external', reference: line.reference, currency: line.currency,
      evidence: evidence(line, proposal.created_by, proposal.id, approver) }),
    ...(onBill ? allocationFactStatements(env, actor, payment, { id: line.invoice }, onBill, allocation) : []),
  ], audits: [
    { actor: by, action: 'payment.record', subject: payment, detail: { customer: line.customer, amount: line.amountCents, received: line.receivedOn, method: 'card_external', reference: line.reference, proposal: proposal.id, preparedBy: proposal.created_by, toldBy: line.toldBy, broughtFor: line.number, ...(creditCents ? { credit: creditCents } : {}) } },
    ...(onBill ? [{ actor: by, action: 'payment.allocate', subject: allocation, detail: { payment: line.reference, invoice: line.number, amount: onBill } }] : []),
  ] as Audit[] }
}

const lastAudit = async (env: Bindings) => Number((await one(env, 'SELECT COALESCE(MAX(seq),0) AS seq FROM nc_audit'))!.seq)
const unchanged = (env: Bindings, seq: number) => guard(env, 'card_payments_changed', '(SELECT COALESCE(MAX(seq),0) FROM nc_audit)=?', seq)
/** Other work can write between the reading and the commit. Reading again settles it; nothing was written before. */
async function settled<T>(attempt: () => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries++) {
    try { return await attempt() } catch (error) {
      if (tries === 4 || !(error instanceof NectarError) || error.status !== 409 || error.code === 'already_decided') throw error
    }
  }
}

/** Lines of earlier lists for these bills that wait or got a no, oldest first. A line answered by itself has its own result. */
const earlierLines = (env: Bindings, invoices: string[]) => all(env, `SELECT id,said AS status,why AS decision_note,line,aside FROM (SELECT p.id,p.created_at,p.rowid AS place,l.value AS line,
      COALESCE(json_extract(p.result_json,'$.payments['||l.key||'].state'),p.status) AS said,COALESCE(json_extract(p.result_json,'$.payments['||l.key||'].why'),p.decision_note) AS why,json_extract(p.result_json,'$.set_aside.'||l.key) AS aside
    FROM nc_proposals p,json_each(p.payload_json,'$.payments') l WHERE json_extract(p.payload_json,'$.card_payments')=1 AND json_extract(l.value,'$.invoice') ${IN})
  WHERE said IN ('pending','rejected') ORDER BY created_at,place`, JSON.stringify(invoices))

export interface SharedReceipt { bill: string; customer: string; proposal: string }
/** Other bills that wait with the same receipt. One receipt is one payment, so only one of them can be right. */
async function sharedReceipts(env: Bindings, lines: { invoice: string; reference: string }[]) {
  const rows = lines.length ? await all(env, `SELECT * FROM (SELECT p.id AS proposal,p.created_at,json_extract(l.value,'$.reference') AS reference,json_extract(l.value,'$.invoice') AS invoice,json_extract(l.value,'$.number') AS bill,json_extract(l.value,'$.customerName') AS customer
      FROM nc_proposals p,json_each(p.payload_json,'$.payments') l WHERE p.status='pending' AND json_extract(p.payload_json,'$.card_payments')=1
    UNION ALL SELECT p.id,p.created_at,json_extract(p.payload_json,'$.card_payment.reference'),json_extract(p.payload_json,'$.invoice'),p.title,json_extract(p.impact_json,'$.invoice.customer.name')
      FROM nc_proposals p WHERE p.status='pending' AND json_type(p.payload_json,'$.card_payment')='object')
    WHERE reference ${IN} ORDER BY created_at`, JSON.stringify(lines.map(line => line.reference))) : []
  return (line: { invoice: string; reference: string }): SharedReceipt[] => line.reference ? rows.filter(row => row.reference === line.reference && row.invoice !== line.invoice).map(({ bill, customer, proposal }) => ({ bill, customer, proposal })) : []
}

/** The one write of a list. What is left of one keeps whoever brought it, and what a person already set aside. */
const listStatement = (env: Bindings, id: string, lines: CardLine[], from: { by: string; kind: string; person: string | null }, asideOf: (line: CardLine) => SetAside | null | undefined) => {
  const totals = totalsOf(lines), title = `${lines.length} card payment${lines.length === 1 ? '' : 's'} taken outside Nectar: ${totals.map(row => `${row.currency} ${plainMoney(row.cents)}`).join(' and ')}`
  const aside = Object.fromEntries(lines.flatMap((line, index) => { const mark = asideOf(line); return mark ? [[index, mark]] : [] }))
  return { title, statement: stmt(env, "INSERT INTO nc_proposals (id,kind,title,payload_json,evidence_json,impact_json,basis_json,status,created_by,created_by_kind,created_at,prepared_by_id,result_json) VALUES (?,'amendment',?,?,'{}',?,'{}','pending',?,?,?,?,?)",
    id, title, JSON.stringify({ card_payments: true, payments: lines }), JSON.stringify({ cardPayments: { count: lines.length, totals } }), from.by, from.kind, now(), from.person, setAsideJson(aside)) }
}

/** Prepares one list for one yes. A payment that cannot go in is answered by itself and never holds back the others. */
export async function proposeCardPayments(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'propose')
  if (actor.kind === 'member') requireCapability(actor, 'receivables')
  for (const family of ['customers', 'invoices', 'payments'] as const) requireRead(actor, family)
  input.only(['payments', 'replaces'])
  const sent = input.json('payments'), replaces = input.text('replaces', { max: 100, optional: true })
  insist(Array.isArray(sent) && sent.length > 0 && sent.length <= MAX_CARD_PAYMENTS, 'card_payments_required')
  const { timezone } = await requireBusiness(env), day = today(timezone, clockInstant(env))
  const refusal = (code: string, detail?: unknown) => ({ state: 'refused', refused: code, ...(detail === undefined ? {} : { detail }), next: CARD_NEXT[code] ?? 'The code names the field that is missing or not valid. Each payment needs bill, amount such as "90.00", currency, received_on as YYYY-MM-DD, reference, told and told_by.' })
  const read = (sent as unknown[]).map((value): { bill: string; currency: string; facts: CardFacts } | { said: Row; error: Row } => {
    try {
      const { input: line, facts } = readFacts(value, ['bill', 'currency'])
      notAhead(facts, day)
      return { bill: line.text('bill', { max: 100 }), currency: billingCurrency(line.text('currency', { max: 3 })), facts }
    } catch (error) {
      if (!(error instanceof NectarError)) throw error
      const said = value as Row | null
      return { said: { bill: typeof said?.bill === 'string' ? said.bill : null, reference: typeof said?.reference === 'string' ? said.reference : null }, error: refusal(error.code, error.detail) }
    }
  })
  return await settled(async () => {
    const seq = await lastAudit(env), named = JSON.stringify(read.flatMap(line => 'facts' in line ? [line.bill] : []))
    const found = await all(env, `SELECT i.id,i.number,i.customer_id,c.name FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id WHERE (i.number ${IN} OR i.id ${IN}) AND c.erased_at IS NULL`, named, named)
    const lines = read.map((line): CardLine | null => {
      const bill = 'facts' in line && found.find(row => row.number === line.bill || row.id === line.bill)
      return bill && 'facts' in line ? { invoice: bill.id, number: bill.number, customer: bill.customer_id, customerName: bill.name, currency: line.currency, ...line.facts } : null
    })
    const placed = lines.filter(line => line !== null), before = (await earlierLines(env, [...new Set(placed.map(line => line.invoice))])).map(row => ({ id: row.id as string, status: row.status as string, note: row.decision_note as string | null, aside: parseJson<SetAside | null>(row.aside, null), line: parseJson<CardLine>(row.line, {} as CardLine) }))
    const waits = before.filter(row => row.status === 'pending').map(row => ({ ...row, line: held(row.line) })), mine = (line: CardLine) => (row: typeof before[number]) => row.line.invoice === line.invoice && row.line.reference === line.reference
    // What already waits for a yes is judged first, so a new line sees only what the bill would still owe.
    const waiting = waits.map(row => row.line).filter(line => !placed.some(other => other.invoice === line.invoice && other.reference === line.reference))
    const judge = await reading(env, [...waits.map(row => row.line), ...placed]), judged = judge([...waiting, ...placed]).slice(waiting.length)
    // A line can wait in a list that would no longer record it. Said again so that it fits, it goes into a new one.
    const stands = judge(waits.map(row => row.line)), good = waits.filter((_, index) => stands[index].state === 'fits')
    const fresh: CardLine[] = [], aside = new Map<CardLine, SetAside>(), sharedBy = await sharedReceipts(env, placed)
    const results = read.map((line, index): Row => {
      if (!('facts' in line)) return { ...line.said, ...line.error }
      const full = lines[index]
      if (!full) return { bill: line.bill, reference: line.facts.reference, ...refusal('invoice_not_found') }
      const said = { bill: full.number, reference: full.reference, customer: full.customerName, amount_cents: full.amountCents, currency: full.currency, received_on: full.receivedOn }
      const verdict = judged[placed.indexOf(full)], pending = good.find(mine(full)), stuck = waits.find(mine(full)), last = before.findLast(mine(full)), shared = sharedBy(full)
      const about = (creditCents = 0, mark?: SetAside | null) => {
        const next = [creditCents ? CREDIT : '', shared.length ? SHARED : '', mark ? SET_ASIDE_NEXT : ''].filter(Boolean).join(' ')
        return { ...(creditCents ? { credit_cents: creditCents } : {}), ...(shared.length ? { same_reference: shared } : {}), ...(mark ? { set_aside: true } : {}), ...(next ? { next } : {}) }
      }
      if (verdict.state === 'recorded') return { ...said, state: 'recorded', payment: view(verdict.payment), ...(verdict.payment.reference === full.reference ? {} : { next: OTHER_WORDS }) }
      if (pending) return pending.line.amountCents === full.amountCents && pending.line.receivedOn === full.receivedOn && pending.line.currency === full.currency ? { ...said, state: 'waiting', proposal: pending.id, ...about(pending.line.creditCents, pending.aside) }
        : { ...said, ...refusal('reference_in_use', { waiting: { proposal: pending.id, amount_cents: pending.line.amountCents, received_on: pending.line.receivedOn } }) }
      if (last?.status === 'rejected' && last.id !== replaces) return { ...said, state: 'rejected', proposal: last.id, ...(last.note ? { why: last.note } : {}), next: `${withdrawn(last.note) ? 'This payment was taken back before a person decided it' : `A person said no to this payment. ${last.note ? 'why is their reason. Clear it up first' : 'Ask why'}`}. To bring it again, send replaces with this proposal’s ID.` }
      if (verdict.state === 'refused') return { ...said, ...refusal(verdict.code, shownDetail(verdict.detail)), ...(stuck ? { proposal: stuck.id } : {}) }
      const made = { ...full, creditCents: verdict.creditCents }
      fresh.push(made)
      if (stuck?.aside) aside.set(made, stuck.aside)
      return { ...said, state: 'waiting', new: true, ...about(verdict.creditCents, stuck?.aside) }
    })
    if (!fresh.length) return { proposal: null, results }
    const id = newId(), by = actorLabel(actor), { title, statement } = listStatement(env, id, fresh, { by, kind: actor.kind, person: actor.id }, line => aside.get(line))
    await commit(env, [unchanged(env, seq), ...await alertStatements(env, 'proposals', id, `/app/proposals/${id}`), statement],
    { actor: by, action: 'proposal.create', subject: id, detail: { kind: 'card_payments', title } })
    await deliverAlerts(env, 'proposals', id, by)
    return { proposal: id, results: results.map(({ new: made, ...row }) => made ? { ...row, proposal: id } : row) }
  })
}
const view = (payment: Known) => ({ id: payment.id, customer: payment.customerName, reference: payment.reference, received_on: payment.receivedOn, amount_cents: payment.amountCents, method: payment.method, on_bills: payment.bills, ...(payment.left > 0 ? { credit_cents: payment.left } : {}) })
const shownDetail = (detail?: Row) => detail && { ...detail, ...(detail.payment ? { payment: view(detail.payment) } : {}), ...(detail.payments ? { payments: detail.payments.map(view) } : {}) }
/** A line as it was brought. One kept before a list said what stays as credit never leaves any. */
const held = (line: CardLine): CardLine => ({ ...line, creditCents: line.creditCents ?? 0 })
const totalsOf = (lines: CardLine[]) => [...new Set(lines.map(line => line.currency))].map(currency => ({ currency, cents: lines.reduce((sum, line) => sum + (line.currency === currency ? line.amountCents : 0), 0) }))

/** A list as it stands: what a yes would do now, or what the yes did. Erased lines keep only their money. */
export async function cardPaymentLines(env: Bindings, row: Row, payload: Row): Promise<Row[]> {
  const lines = (payload.payments as CardLine[]).map(held), status = row.status as string, result = parseJson<Row | null>(row.result_json, null), aside = setAsides(row)
  const now = status === 'pending' ? await verdicts(env, lines) : [], shared = await sharedReceipts(env, status === 'pending' ? lines : []), credit = await creditUse(env, lines.some(line => line.creditCents))
  return lines.map((line, index) => ({ ...line, ...(line.creditCents ? credit : {}), ...(status === 'pending' ? { ...outcome(now[index]), sharedReceipt: shared(line), ...(aside[index] ? { setAside: aside[index] } : {}) } : result?.payments?.[index] ?? (status === 'rejected' ? { state: 'rejected' } : {})) }))
}
/** What the company's own policy does with a customer's credit, for whoever reads that some stays. */
const creditUse = async (env: Bindings, asked: boolean) => asked ? { creditUse: (await creditPolicy(env)).balance_application as string } : {}
const outcome = (verdict: Verdict): Row => verdict.state === 'fits' ? { state: 'fits', owedCents: verdict.owedCents, ...(verdict.beside.length ? { beside: verdict.beside } : {}) } : verdict.state === 'recorded' ? { state: 'already_recorded', payment: verdict.payment }
  : { state: 'not_recorded', code: verdict.code, ...(verdict.detail ? { detail: verdict.detail } : {}), ...(CARD_NEXT[verdict.code] ? { next: CARD_NEXT[verdict.code] } : {}) }

/** What a person said to one line. `left_out` is a line their page showed as not fitting: they could not say yes to
 * it, so it is never recorded by this answer, whatever has changed since. `seen` is what their page said about setting it aside. */
export interface LineAnswer { answer: 'yes' | 'no' | 'later' | 'left_out'; why: string; seen?: string }

/** The answers of one list by receipt reference, or null when one yes covers the whole list. */
export function lineAnswers(input: Input): Map<string, LineAnswer> | null {
  if (!input.has('line')) return null
  const lines = input.list('line', { keepEmpty: true }), answer = input.list('answer', { keepEmpty: true }), why = input.list('why', { keepEmpty: true }), seen = input.list('seen', { keepEmpty: true })
  insist(answer.length === lines.length && [why, seen].every(list => [0, lines.length].includes(list.length)), 'line_answers_incomplete')
  insist(new Set(lines).size === lines.length, 'answer_repeated')
  insist(answer.every(value => ['yes', 'no', 'later', 'left_out'].includes(value)), 'invalid_answer')
  insist(why.every(value => value.length <= 500), 'too_long_why')
  return new Map(lines.map((line, index) => [line, { answer: answer[index] as LineAnswer['answer'], why: why[index] ?? '', seen: seen[index] }]))
}

/** One yes, or one answer for each line. Every payment with a yes that still fits is recorded together, a no keeps its
 * reason, and a line nobody answered goes on waiting in a list of its own. A “not now” is kept with it. */
export async function approveCardPayments(env: Bindings, actor: Actor, row: Row, payload: Row, close: (result: unknown, status: string) => D1PreparedStatement[], note: string, answers: Map<string, LineAnswer> | null) {
  requireCapability(actor, 'receivables')
  const by = actorLabel(actor), lines = (payload.payments as CardLine[]).map(held)
  // An erased line has no reference left and can never be recorded.
  const aside = setAsides(row), markOf = (line: CardLine) => aside[lines.indexOf(line)], given = (line: CardLine) => answers?.get(line.reference)
  // A yes from a page opened before somebody set the line aside did not see that. The line stays aside.
  const unseen = (line: CardLine) => { const answer = given(line); return answer?.answer === 'yes' && answer.seen !== undefined && answer.seen !== asideSeen(markOf(line)) }
  // One yes to the whole list names no line, so it leaves what a person set aside where it is.
  const said = (line: CardLine) => !answers ? markOf(line) ? 'later' : 'yes' : unseen(line) ? 'later' : given(line)?.answer ?? (line.reference ? 'later' : 'left_out')
  for (const reference of answers?.keys() ?? []) insist(lines.some(line => line.reference === reference), 'card_payment_not_on_list', 404, { reference })
  const later = lines.filter(line => said(line) === 'later'), decided = lines.filter(line => said(line) !== 'later')
  const about = (line: CardLine) => ({ invoice: line.invoice, number: line.number, reference: line.reference }), changed = (line: CardLine) => unseen(line) ? { code: 'set_aside_meanwhile' } : !answers && markOf(line) ? { code: 'set_aside' } : {}
  // Nobody said yes or no. The list goes on waiting as it is, and each “not now” is kept on it.
  if (answers && later.length && decided.every(line => said(line) === 'left_out')) {
    const left = later.filter(line => given(line)?.answer === 'later')
    await keepAside(env, actor, row, left.map(line => String(lines.indexOf(line))), { kind: 'card_payments', payments: left.map(line => line.reference) })
    return { id: row.id as string, status: 'pending', recorded: 0, rejected: 0, payments: lines.map((line): Row => ({ ...about(line), state: said(line) === 'left_out' ? 'left_out' : 'waiting', ...changed(line) })), waiting: { proposal: row.id as string, payments: later.length } }
  }
  insist(decided.length, answers ? 'nothing_decided' : 'card_payments_set_aside', answers ? 400 : 409)
  const status = decided.every(line => said(line) === 'no') ? 'rejected' : 'approved'
  return await settled(async () => {
    const seq = await lastAudit(env)
    const current = await one(env, "SELECT result_json FROM nc_proposals WHERE id=? AND status='pending'", row.id)
    insist(current, 'already_decided', 409)
    insist(current.result_json === row.result_json, 'card_payments_changed', 409)
    const asked = decided.filter(line => said(line) !== 'no').sort((a, b) => Number(said(a) !== 'yes') - Number(said(b) !== 'yes')), judged = await verdicts(env, asked)
    const statements: D1PreparedStatement[] = [], audits: Audit[] = [], rest = later.length ? newId() : null
    const payments = lines.map((line): Row => {
      const answer = said(line)
      if (answer === 'later') return { ...about(line), state: 'moved', proposal: rest, ...changed(line) }
      if (answer === 'no') return { ...about(line), state: 'rejected', ...(answers!.get(line.reference)!.why ? { why: answers!.get(line.reference)!.why } : {}) }
      const verdict = judged[asked.indexOf(line)]
      if (verdict.state !== 'fits') return { ...about(line), ...outcome(verdict) }
      if (answer === 'left_out') return { ...about(line), state: 'not_recorded', code: 'not_offered', next: CARD_NEXT.not_offered }
      const made = cardStatements(env, actor, line, verdict.creditCents, row, by)
      statements.push(...made.statements)
      audits.push(...made.audits)
      return { ...about(line), state: 'recorded', payment: { id: made.payment } }
    })
    const count = (state: string) => payments.filter(line => line.state === state).length
    if (rest) {
      const { title, statement } = listStatement(env, rest, later, { by: row.created_by, kind: row.created_by_kind, person: row.prepared_by_id },
        line => markOf(line) ?? (given(line)?.answer === 'later' ? { by, at: now() } : null))
      statements.push(statement)
      audits.push({ actor: by, action: 'proposal.create', subject: rest, detail: { kind: 'card_payments', title, leftFrom: row.id } })
    }
    await commit(env, [unchanged(env, seq), ...statements, ...close({ payments }, status)],
      [{ actor: by, action: status === 'approved' ? 'proposal.approve' : 'proposal.reject', subject: row.id, detail: { kind: 'card_payments', note, ...(answers ? { recorded: count('recorded'), rejected: count('rejected'), later: later.length } : {}) } }, ...audits])
    return { id: row.id as string, status, recorded: count('recorded'), ...(answers ? { rejected: count('rejected') } : {}), payments, ...(rest ? { waiting: { proposal: rest, payments: later.length } } : {}) }
  })
}

// ---- A card payment said together with its bill: one yes issues the bill as paid.

/** Read beside the signed bill and never part of its key: the same bill is billed once, whatever is said about paying it. */
export async function plannedCardPayment(env: Bindings, stated: unknown): Promise<CardFacts> {
  const { facts } = readFacts(stated), { timezone } = await requireBusiness(env)
  notAhead(facts, today(timezone, clockInstant(env)))
  return facts
}

const billLine = (payload: Row, number: string): CardLine => held({ invoice: payload.invoice, number, customer: payload.customer, customerName: '', currency: payload.currency, ...payload.card_payment })

const unissuedVerdict = async (env: Bindings, payload: Row, line: CardLine, owed: number): Promise<Verdict> =>
  (await verdicts(env, [line], { id: payload.invoice, number: '', status: 'issued', currency: payload.currency, customer: payload.customer, balance: owed, paying: false }))[0]

/** Whether the payment would go on this bill if it were issued now. Credit carried from corrections pays the bill first,
 * as it does at issue. While the bill is being prepared, what the payment leaves as credit is not `fixed` yet. */
export async function plannedCardVerdict(env: Bindings, payload: Row, totalCents: number, fixed = true): Promise<Verdict> {
  const line = billLine(payload, ''), carried = usageCreditAllocations(await carriedUsageCredits(env, payload.customer), totalCents)
  return await unissuedVerdict(env, payload, fixed ? line : { ...line, creditCents: undefined }, totalCents - carried.reduce((sum, credit) => sum + credit.amountCents, 0))
}

/** The card payment said with a bill, or with any bill of its plan. */
export const saidCards = (p: Row): Row[] => p.bills ? p.bills.flatMap((bill: Row) => bill.cardPayment ? [bill.cardPayment] : []) : p.cardPayment ? [p.cardPayment] : []
/** What a bill's page said would become of its card payments. A yes given on that page covers only this. */
export const cardsSeen = (p: Row) => saidCards(p).map(card => [card.state, card.code ?? '', card.owedCents ?? '', card.creditCents ?? 0].join(':')).join(',')

/** Inside the issue transaction, so the bill never exists unpaid and its mail never asks. If the money no longer
 * fits, the bill is issued as it is and its reader is told why. `owed` is what earlier credit leaves of the total. */
export async function issueCardPayment(env: Bindings, actor: Actor, invoice: Row, number: string, owed: number) {
  const proposal = await one(env, "SELECT id,created_by,decided_by,payload_json FROM nc_proposals WHERE status='approved' AND json_extract(payload_json,'$.one_off_invoice')=1 AND json_extract(payload_json,'$.invoice')=? AND json_type(payload_json,'$.card_payment')='object'", invoice.id)
  if (!proposal) return null
  const payload = parseJson<Row>(proposal.payload_json, {}), line = billLine({ ...payload, customer: invoice.customer_id }, number)
  const count = Number((await one(env, 'SELECT COUNT(*) AS n FROM nc_payments WHERE customer_id=?', line.customer))!.n)
  const verdict = await unissuedVerdict(env, payload, billLine(payload, ''), owed)
  if (verdict.state !== 'fits') return null
  const made = cardStatements(env, actor, line, verdict.creditCents, proposal, proposal.decided_by)
  return { amountCents: line.amountCents - verdict.creditCents, audits: made.audits,
    statements: [guard(env, 'card_payment_changed', '(SELECT COUNT(*) FROM nc_payments WHERE customer_id=?)=?', line.customer, count), ...made.statements] }
}

/** What became of the payment said with a bill. Read from the payments themselves, never from what was planned. */
export async function billCardPayment(env: Bindings, status: string, payload: Row, invoice: Row | null, totalCents: number): Promise<Row | null> {
  if (!payload.card_payment || status === 'rejected') return null
  const { amountCents, receivedOn, reference, told, toldBy, creditCents = 0 } = payload.card_payment as CardFacts
  const said = { amountCents, receivedOn, reference, told, toldBy, ...(creditCents ? { creditCents, ...await creditUse(env, true) } : {}) }
  if (status === 'cancelled') return { ...said, state: 'not_recorded', code: 'bill_cancelled', next: CARD_NEXT.bill_cancelled }
  if (invoice?.status !== 'issued') {
    const verdict = await plannedCardVerdict(env, payload, totalCents), { state, ...rest } = outcome(verdict)
    const line = { invoice: payload.invoice as string, reference }, shared = status === 'pending' ? (await sharedReceipts(env, [line]))(line) : []
    const next = verdict.state === 'fits' ? [creditCents ? CREDIT : '', shared.length ? SHARED : ''].filter(Boolean).join(' ') : ''
    return { ...said, state: verdict.state === 'fits' ? 'waiting' : state, ...rest, ...(shared.length ? { sharedReceipt: shared } : {}), ...(next ? { next } : {}) }
  }
  const [verdict] = await verdicts(env, [{ ...billLine(payload, invoice.number), customer: invoice.customer ?? payload.customer }])
  return { ...said, ...(verdict.state === 'recorded' ? { state: verdict.payment.reference === reference ? 'recorded' : 'already_recorded', payment: verdict.payment }
    : verdict.state === 'fits' ? { state: 'not_recorded', next: 'It did not fit when the bill was issued. It fits now: send it with nectar.card_payments.propose.' } : outcome(verdict)) }
}
