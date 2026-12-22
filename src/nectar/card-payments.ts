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
import { daysBetween, requireDate, today } from './dates'
import { cents, plainMoney } from './decimal'
import { Input } from './input'
import { alertStatements } from './notifications'
import { deliverAlerts } from './notification-mail'
import { invoicePageTakingSql } from './payment-links-invoice'
import { allocationFactStatements, paymentFactStatement, UNALLOCATED_SQL } from './receivables'

/** One list stays one transaction and one page a person can read. */
export const MAX_CARD_PAYMENTS = 40
/** Two entries of one amount this close together can be the same money, as in bank matching. */
const SAME_MONEY_DAYS = 5
export const OUTSIDE_CARD = 'Card payment taken outside Nectar.'
const FACTS = ['amount', 'received_on', 'reference', 'told', 'told_by', 'separate_from']
const IN = 'IN (SELECT value FROM json_each(?))'

/** What was said about one card payment. */
export interface CardFacts { amountCents: number; receivedOn: string; reference: string; told: string; toldBy: string; separateFrom?: string }
export interface CardLine extends CardFacts { invoice: string; number: string; customer: string; customerName: string; currency: string }
interface Known { id: string; reference: string; receivedOn: string; amountCents: number; method: string; bills: string[] }
export type Verdict = { state: 'fits' } | { state: 'recorded'; payment: Known } | { state: 'refused'; code: string; detail?: Row }
interface Bill { id: string; number: string; status: string; currency: string; customer: string; balance: number; paying: boolean }

/** What to do about a payment Nectar did not take. The door, the API and the approval page say the same. */
export const CARD_NEXT: Record<string, string> = {
  invoice_not_found: 'No issued bill has this number or invoice ID. Read the number on the bill. A bill that still waits for approval has none yet: say what was paid when you prepare it, as card_payment in nectar.bills.propose.',
  invoice_not_issued: 'This bill is not issued yet. A person issues it first; then send this payment again.',
  invoice_already_settled: 'This bill is already paid, so nothing was added; detail says with what. If this card payment is other money, the customer paid twice: ask a person whether to give it back or keep it as credit.',
  invoice_not_owed: 'This bill asks for nothing any more: it was voided, credited or written off. If it was replaced, detail names the new bill: send the payment for that one. Otherwise ask a person what the card payment was for.',
  invoice_payment_in_progress: 'The customer is paying this bill online now. Look again in a few minutes. Ask whether they paid twice before you send it again.',
  currency_mismatch: 'The bill is in another currency, which detail names, and Nectar never converts. Check the card receipt. If the card really was charged in the other currency, a person decides what it settles.',
  card_payment_waiting: 'Another card payment brought for this bill already covers what it owes; detail gives how much. If it is the same money under another reference, leave it. If the customer paid twice, ask a person whether to give it back or keep it as credit.',
  exceeds_balance: 'This is more than the bill still owes; detail gives how much that is. Check the amount on the receipt. If the customer paid more on purpose, send what this bill owes and ask a person about the rest.',
  reference_in_use: 'This reference already names another payment; detail shows it. If it is the same money, leave it. If one card payment covered several bills, or the machine gives one number for the day, add the bill number to each reference.',
  payment_may_be_recorded: 'A payment of the same amount from this customer around the same day is already in; detail shows it. Ask whether it is the same money. If it is, leave it: a person puts it on the right bill when it is on none. If it really is a second payment, send it again with separate_from set to that payment’s ID.',
  received_on_in_future: 'The day has not come yet in the company’s timezone. Send the day on the card receipt.',
  card_payments_changed: 'Other records changed at the same moment, and nothing was recorded. Send the same request again.',
  card_payments_required: 'Send payments: a list of 1 to 40, each with bill, amount, currency, received_on, reference, told and told_by.',
}

const OTHER_WORDS = 'The same amount is already on this bill under the reference in payment, so it was taken for the same money and not counted again. If the receipts show two charges, the customer paid twice: tell a person.'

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

/** The words the payment keeps for good. */
const evidence = (line: CardFacts, agent: string, proposal: string, approver: string) =>
  `${OUTSIDE_CARD} Nectar did not see the card charge. Brought by ${agent}, approved by ${approver}, proposal ${proposal}. ${line.toldBy} said: “${line.told}”`

/** Judges each payment against its bill and the money already in, in order, so two lines never spend one balance twice. */
function judge(lines: CardLine[], bills: Bill[], known: (Known & { customer: string; currency: string; left: number })[], ends: Row[]): Verdict[] {
  const left = new Map(bills.map(bill => [bill.id, bill.balance])), named = new Set<string>()
  const shown = ({ id, reference, receivedOn, amountCents, method, bills: on }: Known): Known => ({ id, reference, receivedOn, amountCents, method, bills: on })
  return lines.map((line): Verdict => {
    const refused = (code: string, detail?: Row): Verdict => ({ state: 'refused', code, ...(detail ? { detail } : {}) })
    const bill = bills.find(row => row.id === line.invoice)
    if (!bill) return refused('invoice_not_found')
    const same = (row: Known & { currency: string }) => row.amountCents === line.amountCents && row.currency === line.currency
    const own = known.find(row => row.customer === bill.customer && row.reference === line.reference)
    if (own) return same(own) && own.bills.includes(bill.number) ? { state: 'recorded', payment: shown(own) }
      : same(own) && own.left >= line.amountCents ? refused('payment_may_be_recorded', { payment: shown(own) }) : refused('reference_in_use', { payment: shown(own) })
    if (bill.status !== 'issued') return refused('invoice_not_issued')
    const other = known.find(row => row.reference === line.reference)
    if (other || named.has(line.reference)) return refused('reference_in_use', other ? { payment: shown(other) } : { named_twice: true })
    if (bill.currency !== line.currency) return refused('currency_mismatch', { bill_currency: bill.currency })
    // Someone may have typed the same money under other words.
    const twin = known.find(row => row.customer === bill.customer && same(row) && row.id !== line.separateFrom && Math.abs(daysBetween(row.receivedOn, line.receivedOn)) <= SAME_MONEY_DAYS && (row.bills.includes(bill.number) || row.left > 0))
    const owed = left.get(bill.id)!
    if (twin && owed <= 0 && twin.bills.includes(bill.number)) return { state: 'recorded', payment: shown(twin) }
    if (bill.balance <= 0) {
      const paid = known.filter(row => row.bills.includes(bill.number)), end = ends.find(row => row.invoice_id === bill.id)
      return paid.length && !end ? refused('invoice_already_settled', { payments: paid.map(shown) }) : refused('invoice_not_owed', end ? { replaced_by: end.number ?? null } : undefined)
    }
    if (twin) return refused('payment_may_be_recorded', { payment: shown(twin) })
    if (bill.paying) return refused('invoice_payment_in_progress')
    if (line.amountCents > owed) return line.amountCents <= bill.balance ? refused('card_payment_waiting', { owed_cents: bill.balance, waiting_cents: bill.balance - owed }) : refused('exceeds_balance', { owed_cents: bill.balance })
    left.set(bill.id, owed - line.amountCents)
    named.add(line.reference)
    return { state: 'fits' }
  })
}

/** Reads the bills and the money already in for these lines. `planned` stands in for a bill that is not issued yet. */
async function verdicts(env: Bindings, lines: CardLine[], planned?: Bill): Promise<Verdict[]> {
  if (!lines.length) return []
  const ids = JSON.stringify([...new Set(lines.map(line => line.invoice))]), customers = JSON.stringify([...new Set(lines.map(line => line.customer))])
  const references = JSON.stringify([...new Set(lines.map(line => line.reference))])
  const [bills, known, ends] = await Promise.all([
    planned ? [] : all(env, `SELECT i.id,i.number,i.status,i.currency,i.customer_id,${BALANCE_SQL} AS balance,
        EXISTS(SELECT 1 FROM nc_invoice_partial_reservations r WHERE r.invoice_id=i.id) OR ${invoicePageTakingSql('i.id')} AS paying
      FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id WHERE i.id ${IN} AND c.erased_at IS NULL`, ids),
    // Money near these days, money on these bills, and any payment that already has one of these references.
    all(env, `SELECT p.id,p.customer_id,p.reference,p.received_on,p.amount_cents,p.currency,p.method,${UNALLOCATED_SQL} AS left_cents,
        (SELECT json_group_array(DISTINCT i.number) FROM nc_allocations a JOIN nc_invoices i ON i.id=a.invoice_id WHERE a.payment_id=p.id) AS bills
      FROM nc_payments p WHERE (p.reference ${IN} OR p.customer_id ${IN} AND p.amount_cents IN (SELECT value FROM json_each(?)) OR p.id IN (SELECT payment_id FROM nc_allocations WHERE invoice_id ${IN}))
      AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=p.id) ORDER BY p.received_on,p.recorded_at,p.id`, references, customers, JSON.stringify([...new Set(lines.map(line => line.amountCents))]), ids),
    planned ? [] : all(env, `SELECT n.invoice_id,(SELECT number FROM nc_invoices WHERE id=n.void_replacement_id) AS number FROM nc_credit_notes n WHERE n.void_replacement_id IS NOT NULL AND n.invoice_id ${IN}`, ids),
  ])
  return judge(lines, planned ? [planned] : bills.map(row => ({ id: row.id, number: row.number, status: row.status, currency: row.currency, customer: row.customer_id, balance: row.balance, paying: !!row.paying })),
    known.map(row => ({ id: row.id, customer: row.customer_id, reference: row.reference, receivedOn: row.received_on, amountCents: row.amount_cents, currency: row.currency, method: row.method, left: row.left_cents, bills: parseJson<string[]>(row.bills, []) })), ends)
}

/** The payment, its allocation and their audits. Every write of a card payment goes through here. */
function cardStatements(env: Bindings, actor: Actor, line: CardLine, proposal: Row, approver: string) {
  const payment = newId(), allocation = newId(), by = actorLabel(actor)
  return { payment, statements: [
    guard(env, 'customer_erased', 'EXISTS(SELECT 1 FROM nc_customers WHERE id=? AND erased_at IS NULL)', line.customer),
    paymentFactStatement(env, actor, { paymentId: payment, customerId: line.customer, amountCents: line.amountCents, receivedOn: line.receivedOn, method: 'card_external', reference: line.reference, currency: line.currency,
      evidence: evidence(line, proposal.created_by, proposal.id, approver) }),
    ...allocationFactStatements(env, actor, payment, { id: line.invoice }, line.amountCents, allocation),
  ], audits: [
    { actor: by, action: 'payment.record', subject: payment, detail: { customer: line.customer, amount: line.amountCents, received: line.receivedOn, method: 'card_external', reference: line.reference, proposal: proposal.id, preparedBy: proposal.created_by, toldBy: line.toldBy } },
    { actor: by, action: 'payment.allocate', subject: allocation, detail: { payment: line.reference, invoice: line.number, amount: line.amountCents } },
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

/** Lines of earlier lists for these bills, oldest first. */
const earlierLines = (env: Bindings, invoices: string[]) => all(env, `SELECT p.id,p.status,p.decision_note,l.value AS line FROM nc_proposals p,json_each(p.payload_json,'$.payments') l
  WHERE json_extract(p.payload_json,'$.card_payments')=1 AND p.status IN ('pending','rejected') AND json_extract(l.value,'$.invoice') ${IN} ORDER BY p.created_at,p.rowid`, JSON.stringify(invoices))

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
    const placed = lines.filter(line => line !== null), before = (await earlierLines(env, [...new Set(placed.map(line => line.invoice))])).map(row => ({ id: row.id as string, status: row.status as string, note: row.decision_note as string | null, line: parseJson<CardLine>(row.line, {} as CardLine) }))
    const waits = before.filter(row => row.status === 'pending'), mine = (line: CardLine) => (row: typeof before[number]) => row.line.invoice === line.invoice && row.line.reference === line.reference
    // What already waits for a yes is judged first, so a new line sees only what the bill would still owe.
    const waiting = waits.map(row => row.line).filter(line => !placed.some(other => other.invoice === line.invoice && other.reference === line.reference))
    const judged = (await verdicts(env, [...waiting, ...placed])).slice(waiting.length)
    const fresh: CardLine[] = []
    const results = read.map((line, index): Row => {
      if (!('facts' in line)) return { ...line.said, ...line.error }
      const full = lines[index]
      if (!full) return { bill: line.bill, reference: line.facts.reference, ...refusal('invoice_not_found') }
      const said = { bill: full.number, reference: full.reference, customer: full.customerName, amount_cents: full.amountCents, currency: full.currency, received_on: full.receivedOn }
      const verdict = judged[placed.indexOf(full)], earlier = before.filter(mine(full)), pending = earlier.find(row => row.status === 'pending'), rejected = earlier.at(-1)
      if (verdict.state === 'recorded') return { ...said, state: 'recorded', payment: view(verdict.payment), ...(verdict.payment.reference === full.reference ? {} : { next: OTHER_WORDS }) }
      if (pending) return pending.line.amountCents === full.amountCents && pending.line.receivedOn === full.receivedOn && pending.line.currency === full.currency ? { ...said, state: 'waiting', proposal: pending.id }
        : { ...said, ...refusal('reference_in_use', { waiting: { proposal: pending.id, amount_cents: pending.line.amountCents, received_on: pending.line.receivedOn } }) }
      if (rejected && rejected.id !== replaces) return { ...said, state: 'rejected', proposal: rejected.id, ...(rejected.note ? { why: rejected.note } : {}), next: 'A person said no to this payment. Ask why. To bring it again, send replaces with this proposal’s ID.' }
      if (verdict.state === 'refused') return { ...said, ...refusal(verdict.code, verdict.detail && { ...verdict.detail, ...(verdict.detail.payment ? { payment: view(verdict.detail.payment) } : {}), ...(verdict.detail.payments ? { payments: verdict.detail.payments.map(view) } : {}) }) }
      fresh.push(full)
      return { ...said, state: 'waiting', new: true }
    })
    if (!fresh.length) return { proposal: null, results }
    const id = newId(), by = actorLabel(actor), totals = totalsOf(fresh)
    const title = `${fresh.length} card payment${fresh.length === 1 ? '' : 's'} taken outside Nectar: ${totals.map(row => `${row.currency} ${plainMoney(row.cents)}`).join(' and ')}`
    await commit(env, [unchanged(env, seq), ...await alertStatements(env, 'proposals', id, `/app/proposals/${id}`),
      stmt(env, "INSERT INTO nc_proposals (id,kind,title,payload_json,evidence_json,impact_json,basis_json,status,created_by,created_by_kind,created_at,prepared_by_id) VALUES (?,'amendment',?,?,'{}',?,'{}','pending',?,?,?,?)",
        id, title, JSON.stringify({ card_payments: true, payments: fresh }), JSON.stringify({ cardPayments: { count: fresh.length, totals } }), by, actor.kind, now(), actor.id)],
    { actor: by, action: 'proposal.create', subject: id, detail: { kind: 'card_payments', title } })
    await deliverAlerts(env, 'proposals', id, by)
    return { proposal: id, results: results.map(({ new: made, ...row }) => made ? { ...row, proposal: id } : row) }
  })
}
const view = (payment: Known) => ({ id: payment.id, reference: payment.reference, received_on: payment.receivedOn, amount_cents: payment.amountCents, method: payment.method, on_bills: payment.bills })
const totalsOf = (lines: CardLine[]) => [...new Set(lines.map(line => line.currency))].map(currency => ({ currency, cents: lines.reduce((sum, line) => sum + (line.currency === currency ? line.amountCents : 0), 0) }))

/** A list as it stands: what a yes would do now, or what the yes did. Erased lines keep only their money. */
export async function cardPaymentLines(env: Bindings, status: string, payload: Row, result: Row | null): Promise<Row[]> {
  const lines = payload.payments as CardLine[]
  const now = status === 'pending' ? await verdicts(env, lines) : []
  return lines.map((line, index) => ({ ...line, ...(status === 'pending' ? outcome(now[index]) : status === 'rejected' ? { state: 'rejected' } : result?.payments?.[index] ?? {}) }))
}
const outcome = (verdict: Verdict): Row => verdict.state === 'fits' ? { state: 'fits' } : verdict.state === 'recorded' ? { state: 'already_recorded', payment: verdict.payment }
  : { state: 'not_recorded', code: verdict.code, ...(verdict.detail ? { detail: verdict.detail } : {}), ...(CARD_NEXT[verdict.code] ? { next: CARD_NEXT[verdict.code] } : {}) }

/** One yes. Every payment that still fits is recorded together; each other one is named with its reason. */
export async function approveCardPayments(env: Bindings, actor: Actor, row: Row, payload: Row, close: (result: unknown) => D1PreparedStatement[], audit: Audit) {
  requireCapability(actor, 'receivables')
  return await settled(async () => {
    const seq = await lastAudit(env), lines = payload.payments as CardLine[]
    insist(await one(env, "SELECT 1 FROM nc_proposals WHERE id=? AND status='pending'", row.id), 'already_decided', 409)
    const judged = await verdicts(env, lines), statements: D1PreparedStatement[] = [], audits: Audit[] = [audit]
    const payments = lines.map((line, index): Row => {
      const about = { invoice: line.invoice, number: line.number, reference: line.reference }, verdict = judged[index]
      if (verdict.state !== 'fits') return { ...about, ...outcome(verdict) }
      const made = cardStatements(env, actor, line, row, actorLabel(actor))
      statements.push(...made.statements)
      audits.push(...made.audits)
      return { ...about, state: 'recorded', payment: { id: made.payment } }
    })
    await commit(env, [unchanged(env, seq), ...statements, ...close({ payments })], audits)
    return { id: row.id as string, status: 'approved', recorded: payments.filter(line => line.state === 'recorded').length, payments }
  })
}

// ---- A card payment said together with its bill: one yes issues the bill as paid.

/** Read beside the signed bill and never part of its key: the same bill is billed once, whatever is said about paying it. */
export async function plannedCardPayment(env: Bindings, stated: unknown): Promise<CardFacts> {
  const { facts } = readFacts(stated), { timezone } = await requireBusiness(env)
  notAhead(facts, today(timezone, clockInstant(env)))
  return facts
}

const billLine = (payload: Row, number: string): CardLine => ({ invoice: payload.invoice, number, customer: payload.customer, customerName: '', currency: payload.currency, ...payload.card_payment })

/** Whether the payment would go on this bill if it were issued now. */
export async function plannedCardVerdict(env: Bindings, payload: Row, totalCents: number): Promise<Verdict> {
  return (await verdicts(env, [billLine(payload, '')], { id: payload.invoice, number: '', status: 'issued', currency: payload.currency, customer: payload.customer, balance: totalCents, paying: false }))[0]
}

/** Inside the issue transaction, so the bill never exists unpaid and its mail never asks. If the money no longer
 * fits, the bill is issued as it is and its reader is told why. `owed` is what earlier credit leaves of the total. */
export async function issueCardPayment(env: Bindings, actor: Actor, invoice: Row, number: string, owed: number) {
  const proposal = await one(env, "SELECT id,created_by,decided_by,payload_json FROM nc_proposals WHERE status='approved' AND json_extract(payload_json,'$.one_off_invoice')=1 AND json_extract(payload_json,'$.invoice')=? AND json_type(payload_json,'$.card_payment')='object'", invoice.id)
  if (!proposal) return null
  const payload = parseJson<Row>(proposal.payload_json, {}), line = billLine({ ...payload, customer: invoice.customer_id }, number)
  const count = Number((await one(env, 'SELECT COUNT(*) AS n FROM nc_payments WHERE customer_id=?', line.customer))!.n)
  if ((await plannedCardVerdict(env, payload, owed)).state !== 'fits') return null
  const made = cardStatements(env, actor, line, proposal, proposal.decided_by)
  return { amountCents: line.amountCents, audits: made.audits,
    statements: [guard(env, 'card_payment_changed', '(SELECT COUNT(*) FROM nc_payments WHERE customer_id=?)=?', line.customer, count), ...made.statements] }
}

/** What became of the payment said with a bill. Read from the payments themselves, never from what was planned. */
export async function billCardPayment(env: Bindings, status: string, payload: Row, invoice: Row | null, totalCents: number): Promise<Row | null> {
  if (!payload.card_payment || status === 'rejected') return null
  const { amountCents, receivedOn, reference, told, toldBy } = payload.card_payment as CardFacts, said = { amountCents, receivedOn, reference, told, toldBy }
  if (invoice?.status !== 'issued') {
    const verdict = await plannedCardVerdict(env, payload, totalCents)
    return { ...said, ...(verdict.state === 'fits' ? { state: 'waiting' } : outcome(verdict)) }
  }
  const [verdict] = await verdicts(env, [{ ...billLine(payload, invoice.number), customer: invoice.customer ?? payload.customer }])
  return { ...said, ...(verdict.state === 'recorded' ? { state: verdict.payment.reference === reference ? 'recorded' : 'already_recorded', payment: verdict.payment }
    : verdict.state === 'fits' ? { state: 'not_recorded', next: 'It did not fit when the bill was issued. It fits now: send it with nectar.card_payments.propose.' } : outcome(verdict)) }
}
