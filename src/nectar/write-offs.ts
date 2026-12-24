// AR-004: a person with approval writes off an uncollectable balance. The saved
// request holds the exact balance, amount, reason and bad-debt journal effect;
// above the owner's GOV-002 limit a different authorized person executes it.
// Execution reduces the invoice balance (issued evidence is never edited), saves
// the journal posting in the same transaction and stops collection. A recovery
// pairs a recorded payment allocation with the write-off it reverses.
import type { Bindings } from '../auth.server'
import { actorLabel, requireMember, canRead, requireRead, type Actor } from './actor'
import { UNALLOCATED_SQL, issuedInvoice } from './receivables'
import { BALANCE_SQL } from './balance-sql'
import { CARRIED_AVAILABLE_SQL, CARRIED_CREDIT_SQL, carriedUsageCredits } from './usage-correction-records'
import { all, canonical, commit, fingerprint, guard, insist, newId, one, parseJson, stmt, type Row } from './core'
import { clockInstant } from './clock'
import { creditPolicy, dayAbove } from './credit-policy'
import { cents } from './decimal'
import type { Input } from './input'
import { valueAddedTax } from './invoice-tax-facts'
import { ledgerPostingView, postingStatement, postLedgerEntry, type LedgerPosting } from './ledger-postings'
import { BAD_DEBT_ACCOUNT, RECEIVABLE_ACCOUNT, type JournalLine } from './ledger/quickbooks'
import { requireFreshFactor } from './mfa'
import { reversingTax, shareCents } from './payment-matching'

const docNumber = (prefix: string, id: string) => `${prefix}-${id.replaceAll('-', '').slice(0, 16)}`
const entry = (amountCents: number, recovery: boolean): JournalLine[] => recovery
  ? [{ side: 'debit', account: RECEIVABLE_ACCOUNT, amountCents, customer: true }, { side: 'credit', account: BAD_DEBT_ACCOUNT, amountCents }]
  : [{ side: 'debit', account: BAD_DEBT_ACCOUNT, amountCents }, { side: 'credit', account: RECEIVABLE_ACCOUNT, amountCents, customer: true }]

/** The VAT or GST inside a write-off, in the invoice's own ratio after its earlier credits and write-offs, so
 * together they never give back more than it charged. Null where the invoice has neither. An older row that saved
 * no tax takes the invoice's ratio. */
async function writeOffTax(env: Bindings, invoice: Row, amountCents: number) {
  const label = valueAddedTax(parseJson<Row>(invoice.calculation_json, {}).tax)
  if (!label) return null
  const whole = { total: invoice.total_cents, tax: invoice.tax_cents }, earlier = { amount: 0, tax: 0 }
  for (const row of await all(env, `SELECT amount_cents AS amount,CASE WHEN subtotal_cents+tax_cents=amount_cents THEN tax_cents END AS tax FROM nc_credit_notes WHERE invoice_id=?
    UNION ALL SELECT amount_cents,tax_cents FROM nc_write_offs WHERE invoice_id=? AND status='executed'
    UNION ALL SELECT -r.amount_cents,-r.tax_cents FROM nc_write_off_recoveries r WHERE r.invoice_id=?`, invoice.id, invoice.id, invoice.id)) {
    earlier.amount += row.amount; earlier.tax += row.tax ?? shareCents(whole.tax, row.amount, whole.total)
  }
  return { label, cents: reversingTax(whole, earlier, amountCents) }
}

/** The accounting effect saved with the request: what the approver is approving. */
function accountingEffect(invoice: Row, amountCents: number, tax: { label: string; cents: number } | null) {
  const route = parseJson<Row>(invoice.billing_route_json, {})
  return { ledger: 'quickbooks-online', companyRef: typeof route.ledgerCompanyRef === 'string' ? route.ledgerCompanyRef : null, entityId: route.entityId ?? null, invoice: invoice.number, amountCents, entries: entry(amountCents, false),
    ...(invoice.currency === 'USD' ? {} : { currency: invoice.currency }), ...(tax ? { taxLabel: tax.label, taxCents: tax.cents } : {}) }
}
const basisOf = (invoice: Row, policy: Row, effect: unknown, amount: number, reason: string) => fingerprint({ invoice: invoice.id, balanceCents: invoice.balance_cents, totalCents: invoice.total_cents, amount, reason, effect, policyRevision: policy.revision, threshold: policy.two_person_above_cents })
const activeMember = (env: Bindings, id: string) => guard(env, 'forbidden', "EXISTS(SELECT 1 FROM nc_members WHERE id=? AND status='active')", id)

/** A correction can leave credit the customer has not spent while its invoice is still unpaid. Writing that
 * invoice off would leave them money they never paid, so the credit is used up first. Carried credit is spent
 * oldest first, so detail.billCents counts the earlier credit too. */
async function refuseUnusedCredit(env: Bindings, invoice: Row) {
  const own = new Set((await all(env, 'SELECT id FROM nc_credit_notes WHERE invoice_id=?', invoice.id)).map(note => note.id))
  const carried = await carriedUsageCredits(env, invoice.customer_id), first = carried.slice(0, carried.findLastIndex(credit => own.has(credit.id)) + 1)
  const sum = (credits: typeof carried) => credits.reduce((n, credit) => n + credit.availableCents, 0)
  insist(!first.length, 'write_off_carried_credit', 409, { creditNotes: first.filter(c => own.has(c.id)).map(c => c.number), billCents: sum(first), olderCents: sum(first.filter(c => !own.has(c.id))) })
}
const unusedCreditGuard = (env: Bindings, invoiceId: string) => guard(env, 'write_off_carried_credit', `NOT EXISTS(SELECT 1 FROM nc_credit_notes n WHERE n.invoice_id=? AND ${CARRIED_CREDIT_SQL} AND ${CARRIED_AVAILABLE_SQL}>0)`, invoiceId)

async function source(env: Bindings, actor: Actor, invoiceId: string, amountText: string, reasonText: string) {
  requireMember(actor, 'approve')
  await requireFreshFactor(env, actor)
  const invoice = await issuedInvoice(env, invoiceId)
  const amount = cents(amountText)
  insist(amount > 0, 'invalid_amount')
  insist(amount <= invoice.balance_cents, 'exceeds_balance', 409)
  const customer = await one(env, 'SELECT * FROM nc_customers WHERE id=?', invoice.customer_id)
  insist(customer && !customer.erased_at, 'customer_not_found', 404)
  await refuseUnusedCredit(env, invoice)
  const policy = await creditPolicy(env), tax = await writeOffTax(env, invoice, amount), effect = accountingEffect(invoice, amount, tax)
  return { invoice, amount, reason: reasonText, policy, effect, tax: tax?.cents ?? null, day: await dayAbove(env, actor, policy, invoice.customer_id, amount, invoice.currency), customer, basis: await basisOf(invoice, policy, effect, amount, reasonText) }
}
const policyGuard = (env: Bindings, policy: Row) => guard(env, 'credit_policy_changed', 'COALESCE((SELECT revision FROM nc_credit_policy WHERE singleton=1),0)=?', policy.revision)
const balanceGuard = (env: Bindings, invoiceId: string, balance: number) => guard(env, 'write_off_stale', `(SELECT ${BALANCE_SQL} FROM nc_invoices i WHERE i.id=? AND i.status='issued')=?`, invoiceId, balance)

/** Execution statements shared by the direct door and the approved request. */
async function executeStatements(env: Bindings, actor: Actor, id: string, s: Awaited<ReturnType<typeof source>>, mode: 'single-person' | 'two-person', saved: boolean) {
  const at = clockInstant(env)
  const postingId = newId(), posting = postingStatement(env, { id: postingId, kind: 'bad_debt', sourceId: id, writeOffId: id, invoiceId: s.invoice.id, customerId: s.invoice.customer_id,
    entityId: s.effect.entityId, companyRef: s.effect.companyRef, amountCents: s.amount, lines: entry(s.amount, false), docNumber: docNumber('WO', id) })
  return { postingId, statements: [
    policyGuard(env, s.policy), activeMember(env, actor.id), balanceGuard(env, s.invoice.id, s.invoice.balance_cents), unusedCreditGuard(env, s.invoice.id), ...(mode === 'two-person' ? [] : s.day.alone),
    guard(env, 'customer_erased', 'EXISTS(SELECT 1 FROM nc_customers WHERE id=? AND erased_at IS NULL)', s.invoice.customer_id),
    ...(saved
      ? [guard(env, 'write_off_not_pending', "EXISTS(SELECT 1 FROM nc_write_offs WHERE id=? AND status='pending')", id),
         ...(mode === 'two-person' ? [guard(env, 'second_approver_required', 'EXISTS(SELECT 1 FROM nc_write_offs WHERE id=? AND prepared_by_id<>?)', id, actor.id)] : []),
         stmt(env, "UPDATE nc_write_offs SET status='executed',approved_by_id=?,approved_name=?,approved_at=?,approval_mode=? WHERE id=? AND status='pending'", actor.id, actorLabel(actor), at, mode, id)]
      : [stmt(env, "INSERT INTO nc_write_offs(id,invoice_id,customer_id,amount_cents,reason,effect_json,balance_cents,basis,policy_revision,prepared_by_id,prepared_name,prepared_at,status,approved_by_id,approved_name,approved_at,approval_mode,currency,tax_cents) VALUES(?,?,?,?,?,?,?,?,?,?,?,?, 'executed',?,?,?,?,?,?)",
          id, s.invoice.id, s.invoice.customer_id, s.amount, s.reason, canonical(s.effect), s.invoice.balance_cents, s.basis, s.policy.revision, actor.id, actorLabel(actor), at, actor.id, actorLabel(actor), at, mode, s.invoice.currency, s.tax)]),
    posting,
  ] }
}

const audit = (actor: Actor, id: string, s: Awaited<ReturnType<typeof source>>, mode: string, prepared: string, postingId: string) =>
  ({ actor: actorLabel(actor), action: 'writeoff.execute', subject: id, detail: { invoice: s.invoice.number, amount: s.amount, currency: s.invoice.currency, balanceBefore: s.invoice.balance_cents, reason: s.reason, effect: s.effect, preparedBy: prepared, approvedBy: actorLabel(actor), approval: mode, posting: postingId } })

/** Said with every figure, because Nectar counts by its own dates and the law may set a later one. */
export const WRITE_OFF_TAX_NOTE = 'taxCents is the VAT or GST inside this amount. The tax reports lower tax in the month of the write-off and raise it in the month of a recovery. A country may allow the relief only later: in the UK, six months after payment was due and the supply was made. Check that date before a tax return uses this figure. The ledger journal carries the amount with tax; its tax adjustment is made in the ledger.'
const taxFigures = (currency: string, tax: number | null) => ({ currency, taxCents: tax, ...(tax ? { taxNote: WRITE_OFF_TAX_NOTE } : {}) })

async function finish(env: Bindings, actor: Actor, id: string, postingId: string, s: Awaited<ReturnType<typeof source>>) {
  const posting = await postLedgerEntry(env, actor, postingId)
  return { id: s.invoice.id, writeOff: id, amountCents: s.amount, ...taxFigures(s.invoice.currency, s.tax), posting: { id: posting.id, status: posting.status, error: posting.error } }
}

/** Direct execution: allowed while what this person gave the customer in 24 hours stays within the owner's two-person limit. */
export async function issueWriteOff(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  const s = await source(env, actor, input.text('invoice', { max: 100 }), input.text('amount', { max: 20 }), input.text('reason', { max: 500 }))
  insist(!s.day.above, 'second_approver_required', 409, s.day.detail)
  const id = newId(), run = await executeStatements(env, actor, id, s, 'single-person', false)
  await commit(env, run.statements, audit(actor, id, s, 'single-person', actorLabel(actor), run.postingId))
  return await finish(env, actor, id, run.postingId, s)
}

export async function prepareWriteOff(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  const s = await source(env, actor, input.text('invoice', { max: 100 }), input.text('amount', { max: 20 }), input.text('reason', { max: 500 }))
  const id = newId()
  await commit(env, [policyGuard(env, s.policy), activeMember(env, actor.id), balanceGuard(env, s.invoice.id, s.invoice.balance_cents), unusedCreditGuard(env, s.invoice.id),
    stmt(env, "INSERT INTO nc_write_offs(id,invoice_id,customer_id,amount_cents,reason,effect_json,balance_cents,basis,policy_revision,prepared_by_id,prepared_name,prepared_at,status,currency,tax_cents) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'pending',?,?)",
      id, s.invoice.id, s.invoice.customer_id, s.amount, s.reason, canonical(s.effect), s.invoice.balance_cents, s.basis, s.policy.revision, actor.id, actorLabel(actor), clockInstant(env), s.invoice.currency, s.tax)],
  { actor: actorLabel(actor), action: 'writeoff.prepare', subject: id, detail: { invoice: s.invoice.number, amount: s.amount, currency: s.invoice.currency, balance: s.invoice.balance_cents, reason: s.reason, effect: s.effect, basis: s.basis, policyRevision: s.policy.revision } })
  return { id: s.invoice.id, request: id, amountCents: s.amount, ...taxFigures(s.invoice.currency, s.tax) }
}

/** Execution of a saved request: above the limit its approver is a different person. */
export async function approveWriteOff(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  const request = await one(env, 'SELECT * FROM nc_write_offs WHERE id=?', input.text('request', { max: 100 }))
  insist(request, 'write_off_request_not_found', 404)
  insist(request.status === 'pending', 'write_off_already_executed', 409)
  const s = await source(env, actor, request.invoice_id, (request.amount_cents / 100).toFixed(2), request.reason)
  insist(s.invoice.balance_cents === request.balance_cents && s.basis === request.basis && s.policy.revision === request.policy_revision, 'write_off_stale', 409)
  const different = request.prepared_by_id !== actor.id
  insist(different || !s.day.above, 'second_approver_required', 409, s.day.detail)
  const mode = different ? 'two-person' : 'single-person', run = await executeStatements(env, actor, request.id, s, mode, true)
  await commit(env, run.statements, audit(actor, request.id, s, mode, request.prepared_name, run.postingId))
  return await finish(env, actor, request.id, run.postingId, s)
}

/** A later recovery is recorded against the write-off: money in, bad debt reversed in the ledger. */
export async function recoverWriteOff(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  await requireFreshFactor(env, actor)
  const writeOff = await one(env, "SELECT w.*,COALESCE((SELECT SUM(amount_cents) FROM nc_write_off_recoveries WHERE write_off_id=w.id),0) AS recovered_cents,COALESCE((SELECT SUM(tax_cents) FROM nc_write_off_recoveries WHERE write_off_id=w.id),0) AS recovered_tax FROM nc_write_offs w WHERE w.id=? AND w.status='executed'", input.text('write_off', { max: 100 }))
  insist(writeOff, 'write_off_not_found', 404)
  const payment = await one(env, `SELECT p.*,${UNALLOCATED_SQL} AS unallocated FROM nc_payments p WHERE p.id=?`, input.text('payment', { max: 100 }))
  insist(payment, 'payment_not_found', 404)
  insist(!await one(env, 'SELECT 1 FROM nc_remittances WHERE payment_id=?', payment.id), 'remittance_confirmation_required', 409)
  insist(payment.customer_id === writeOff.customer_id, 'different_customer', 409)
  const amount = cents(input.text('amount', { max: 20 }))
  insist(amount > 0, 'invalid_amount')
  insist(amount <= payment.unallocated, 'exceeds_payment', 409)
  insist(amount <= writeOff.amount_cents - writeOff.recovered_cents, 'exceeds_write_off', 409)
  const invoice = (await one(env, 'SELECT number,currency FROM nc_invoices WHERE id=?', writeOff.invoice_id))!
  // The whole write-off recovered raises exactly the tax it lowered, however many payments it took.
  const tax = writeOff.tax_cents === null ? null : shareCents(writeOff.tax_cents, writeOff.recovered_cents + amount, writeOff.amount_cents) - writeOff.recovered_tax
  const id = newId(), allocation = newId(), postingId = newId(), at = clockInstant(env)
  const effect = parseJson<Row>(writeOff.effect_json, {})
  await commit(env, [
    activeMember(env, actor.id),
    guard(env, 'exceeds_payment', `(SELECT ${UNALLOCATED_SQL} FROM nc_payments p WHERE p.id=?)>=?`, payment.id, amount),
    guard(env, 'customer_erased', 'EXISTS(SELECT 1 FROM nc_customers WHERE id=? AND erased_at IS NULL)', writeOff.customer_id),
    ...(tax === null ? [] : [guard(env, 'write_off_stale', 'COALESCE((SELECT SUM(amount_cents) FROM nc_write_off_recoveries WHERE write_off_id=?),0)=?', writeOff.id, writeOff.recovered_cents)]),
    stmt(env, 'INSERT INTO nc_allocations(id,payment_id,invoice_id,amount_cents,allocated_by,allocated_at) VALUES(?,?,?,?,?,?)', allocation, payment.id, writeOff.invoice_id, amount, actorLabel(actor), at),
    stmt(env, 'INSERT INTO nc_write_off_recoveries(id,write_off_id,invoice_id,customer_id,payment_id,allocation_id,amount_cents,recorded_by,recorded_at,tax_cents) VALUES(?,?,?,?,?,?,?,?,?,?)', id, writeOff.id, writeOff.invoice_id, writeOff.customer_id, payment.id, allocation, amount, actorLabel(actor), at, tax),
    postingStatement(env, { id: postingId, kind: 'bad_debt_recovery', sourceId: id, writeOffId: writeOff.id, invoiceId: writeOff.invoice_id, customerId: writeOff.customer_id, entityId: effect.entityId ?? null,
      companyRef: effect.companyRef ?? null, amountCents: amount, lines: entry(amount, true), docNumber: docNumber('WR', id) }),
  ], { actor: actorLabel(actor), action: 'writeoff.recover', subject: id, detail: { writeOff: writeOff.id, invoice: invoice.number, payment: payment.reference, amount, currency: invoice.currency, ...(tax === null ? {} : { taxCents: tax }), posting: postingId } })
  const posting = await postLedgerEntry(env, actor, postingId)
  return { id: writeOff.invoice_id, recovery: id, writeOff: writeOff.id, amountCents: amount, ...taxFigures(invoice.currency, tax), posting: { id: posting.id, status: posting.status, error: posting.error } }
}

export interface WriteOffView { id: string; invoice: string; invoiceNumber: string; customer: string; currency: string; amountCents: number; taxCents: number | null; reason: string; status: string; balanceCents: number; effect: Row; preparedBy: string; preparedAt: number
  approvedBy: string | null; approvedAt: number | null; approval: string | null; recoveredCents: number; netCents: number; recoveries: Row[]; postings: LedgerPosting[] }

/** Callers authorize with invoice reads. Statuses and amounts only; ledger error text is a code. */
export async function writeOffsFor(env: Bindings, invoiceId?: string, paymentEvidence = true): Promise<WriteOffView[]> {
  const rows = await all(env, `SELECT w.*,i.number AS invoice_number,i.currency AS invoice_currency FROM nc_write_offs w JOIN nc_invoices i ON i.id=w.invoice_id ${invoiceId ? 'WHERE w.invoice_id=?' : ''} ORDER BY w.prepared_at,w.id`, ...(invoiceId ? [invoiceId] : []))
  const recoveries = await all(env, `SELECT r.*,p.reference FROM nc_write_off_recoveries r JOIN nc_payments p ON p.id=r.payment_id ${invoiceId ? 'WHERE r.invoice_id=?' : ''} ORDER BY r.recorded_at,r.id`, ...(invoiceId ? [invoiceId] : []))
  const postings = await all(env, `SELECT * FROM nc_ledger_postings ${invoiceId ? 'WHERE invoice_id=?' : ''} ORDER BY created_at,id`, ...(invoiceId ? [invoiceId] : []))
  return rows.map(row => {
    const mine = recoveries.filter(r => r.write_off_id === row.id), recovered = mine.reduce((n, r) => n + r.amount_cents, 0)
    return { id: row.id, invoice: row.invoice_id, invoiceNumber: row.invoice_number, customer: row.customer_id, currency: row.invoice_currency, amountCents: row.amount_cents, taxCents: row.tax_cents, reason: row.reason, status: row.status, balanceCents: row.balance_cents,
      effect: parseJson<Row>(row.effect_json, {}), preparedBy: row.prepared_name, preparedAt: row.prepared_at, approvedBy: row.approved_name, approvedAt: row.approved_at, approval: row.approval_mode,
      recoveredCents: recovered, netCents: row.status === 'executed' ? row.amount_cents - recovered : 0,
      recoveries: (paymentEvidence ? mine : []).map(r => ({ id: r.id, payment: r.payment_id, reference: r.reference, amountCents: r.amount_cents, taxCents: r.tax_cents, recordedBy: r.recorded_by, recordedAt: r.recorded_at })),
      postings: postings.filter(p => p.write_off_id === row.id).map(ledgerPostingView) }
  })
}

export async function writeOffList(env: Bindings, actor: Actor, invoiceId?: string) {
  requireRead(actor, 'invoices')
  return { writeOffs: await writeOffsFor(env, invoiceId, canRead(actor, 'payments')) }
}
