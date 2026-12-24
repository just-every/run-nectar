import { PROCESSOR_REVERSED_SQL } from './balance-sql'
import { sharedCreditNotes } from './shared-credit-custody'
import { carriedUsageCredits } from './usage-correction-records'
import { revenueCreditStatements } from './revenue-records'
import { cadenceSourceGuard, cadenceSourceSequence } from './cadence-policy'
import { clockInstant } from './clock'
import { documentNumberAllocation } from './invoice-numbering'
import { withMetadata } from './metadata'
import { paymentMode } from './payment-mode'
import { metadataFilter,metadataPredicate } from './metadata-query'
import { alertStatements } from './notifications'
import { deliverAlerts } from './notification-mail'
// Flow 11: issued invoices are never edited. A credit note reduces what is
// owed; a payment is evidence of money received outside Nectar, allocated to
// invoices. For every invoice: total = credited + paid + balance, and no
// credit or allocation can take a balance below zero (checked in the batch).
import type { Bindings } from '../auth.server'
import { actorLabel, can, canRead, requireAny, requireCapability, requireMember, requireRead, type Actor } from './actor'
import { requireBusiness } from './business'
import { all, commit, guard, insist, newId, now, one, stmt, type Row } from './core'
import { authorizeCredit, prepareCreditRequest } from './credit-policy'
import { BALANCE_SQL, CARRIED_APPLICATION_SQL, GOODWILL_APPLIED_SQL, WRITE_OFF_NET_SQL } from './balance-sql'
import { cents, plainMoney } from './decimal'
import { addDays, daysBetween, requireDate, today } from './dates'
import { Input } from './input'
import { heldMoney } from './held-credit'
import { keptApart, notKeptApart } from './kept-apart'
import { chargeAnswered } from './invoice-voids'
import { assertSameCurrency, billingCurrency, currenciesOf, customerCurrencyGuard } from './currency'
import { currencyRecord } from './currency-rates'
import { localDate } from './dates'
import { loadPage } from './list-cursor'
import { paymentFacts, paymentTotals, reversingTax } from './payment-matching'
import { paymentMoves } from './payment-moves'
import { SAME_BANK_WORDS_SQL } from './bank-reference'
import { approveRefundCredit, creditRefund, prepareRefundCredit, refundToCredit, uncreditedRefunds } from './refund-credits'

export { BALANCE_SQL, CARRIED_APPLICATION_SQL, GOODWILL_APPLIED_SQL, WRITE_OFF_NET_SQL } from './balance-sql'
const balanceOf = (id: string) => [`(SELECT ${BALANCE_SQL} FROM nc_invoices i WHERE i.id = ?)`, id] as const
export const UNALLOCATED_SQL = `(p.amount_cents - COALESCE((SELECT SUM(amount_cents) FROM nc_allocations WHERE payment_id = p.id), 0) - COALESCE((SELECT SUM(amount_cents) FROM nc_balance_entries WHERE kind='return' AND payment_id = p.id), 0))`

export async function issuedInvoice(env: Bindings, id: string) {
  const invoice = await one(env, `SELECT i.*, ${BALANCE_SQL} AS balance_cents FROM nc_invoices i WHERE i.id = ?`, id)
  insist(invoice, 'invoice_not_found', 404)
  insist(invoice.status === 'issued', 'invoice_not_issued', 409)
  return invoice
}

export async function creditNoteStatements(env: Bindings, actor: Actor, input: Input, proposalId?: string) {
  requireAny(actor, ['approve', 'credits.limited'])
  insist(actor.kind === 'member', 'person_required', 403)
  if (!can(actor, 'approve')) requireRead(actor, 'invoices')
  const business = await requireBusiness(env)
  const invoice = await issuedInvoice(env, input.text('invoice', { max: 100 }))
  assertSameCurrency(invoice.currency, input.text('currency', { max: 3, optional: true }) || invoice.currency)
  const amount = cents(input.text('amount', { max: 20 }))
  insist(amount > 0, 'invalid_amount')
  insist(amount <= invoice.balance_cents, 'exceeds_balance', 409)
  const reason = input.text('reason', { max: 500 })
  const authorization = await authorizeCredit(env, actor, input, invoice, amount, reason, proposalId)
  const credited = await creditedOn(env, invoice.id), tax = creditTax(invoice, credited, amount)
  const customer = await one(env, 'SELECT * FROM nc_customers WHERE id=?', invoice.customer_id)
  insist(customer && !customer.erased_at, 'customer_not_found', 404)
  const allocation = await documentNumberAllocation(env, business, customer, 'credit-note')
  const number = allocation.number
  const id = newId(), issuedAt=clockInstant(env)
  const [balanceSql, balanceParam] = balanceOf(invoice.id)
  return { statements: [
    guard(env, 'invoice_partial_reserved', 'NOT EXISTS(SELECT 1 FROM nc_invoice_partial_reservations WHERE invoice_id=?)', invoice.id),
    ...authorization.guards,
    ...allocation.statements,
    guard(env, 'exceeds_balance', `${balanceSql} >= ?`, balanceParam, amount),
    guard(env, 'credit_basis_changed', `(SELECT COUNT(*) FROM nc_credit_notes WHERE invoice_id=?)=?`, invoice.id, credited.count),
    stmt(env, 'INSERT INTO nc_credit_notes (id, number, invoice_id, customer_id, amount_cents, currency, reason, proposal_id, issued_by, issued_at,subtotal_cents,tax_cents,billing_entity_id,billing_route_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?,?,?,?,?)', id, number, invoice.id, invoice.customer_id, amount, billingCurrency(invoice.currency), reason, proposalId ?? null, actorLabel(actor), issuedAt,amount-tax,tax,allocation.entityId,allocation.routeJson),
    ...await revenueCreditStatements(env,{id,invoice:invoice.id,customer:invoice.customer_id,amountCents:amount,subtotalCents:amount-tax,issuedAt}),
    ...(authorization.request ? [stmt(env, "UPDATE nc_credit_requests SET status='issued',approved_by=?,approved_at=?,credit_id=? WHERE id=?", actorLabel(actor), now(), id, authorization.request.id)] : []),
  ], audits: [{ actor: actorLabel(actor), action: 'credit.issue', subject: id, detail: { number, invoice: invoice.number, amount, tax, reason, request: authorization.request?.id ?? null, preparedBy: authorization.request?.prepared_name ?? actorLabel(actor) } }], result: { id: invoice.id, credit: id, number, beforeTaxCents: amount - tax, taxCents: tax } }
}

/** Earlier credits on an invoice: what they took off, and the tax each saved. */
export async function creditedOn(env: Bindings, invoiceId: string) {
  return (await one<{ count: number; amount: number; tax: number }>(env, 'SELECT COUNT(*) AS count,COALESCE(SUM(amount_cents),0) AS amount,COALESCE(SUM(tax_cents),0) AS tax FROM nc_credit_notes WHERE invoice_id=?', invoiceId))!
}
/** The tax a new credit gives back, in the invoice's own ratio. */
export const creditTax = (invoice: Row, credited: { amount: number; tax: number }, amount: number) =>
  reversingTax({ total: invoice.total_cents, tax: invoice.tax_cents }, credited, amount)

export async function issueCreditNote(env: Bindings, actor: Actor, input: Input) {
  requireAny(actor, ['approve', 'credits.limited'])
  const invoice = await issuedInvoice(env, input.text('invoice', { max: 100 }))
  // A saved request keeps the terms it was approved on, whatever happened since.
  const refund = input.has('request') ? null : await refundToCredit(env, actor, input, invoice)
  if (refund) return await creditRefund(env, actor, input.text('reason', { max: 500 }), refund)
  const credit = await creditNoteStatements(env, actor, input)
  await commit(env, credit.statements, credit.audits)
  // This credit reduced what is owed. A refund on the same invoice still needs its own.
  const refunds = can(actor, 'approve') ? await uncreditedRefunds(env, invoice.id) : []
  return { ...credit.result, ...(refunds.length ? { refundsNotCredited: refunds.map(row => ({ refund: row.reference, amountCents: row.amountCents })) } : {}) }
}

export async function prepareCredit(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  const invoice = await issuedInvoice(env, input.text('invoice', { max: 100 }))
  const refund = await refundToCredit(env, actor, input, invoice)
  return refund ? await prepareRefundCredit(env, actor, input, refund) : await prepareCreditRequest(env, actor, input, invoice)
}

export async function approveCredit(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  const request = await one(env, 'SELECT * FROM nc_credit_requests WHERE id=?', input.text('request', { max: 100 }))
  if (!request) return await approveRefundCredit(env, actor, input.text('request', { max: 100 }))
  return await issueCreditNote(env, actor, Input.of({ invoice: request.invoice_id, amount: plainMoney(request.amount_cents), reason: request.reason, request: request.id }))
}

interface PaymentFact {
  paymentId: string; customerId: string; amountCents: number; receivedOn: string
  method: string; reference: string; evidence: string; currency: string
}
export function paymentFactStatement(env: Bindings, actor: Actor, fact: PaymentFact) {
  return stmt(env, 'INSERT INTO nc_payments (id, customer_id, amount_cents, currency, received_on, method, reference, evidence, recorded_by, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', fact.paymentId, fact.customerId, fact.amountCents, billingCurrency(fact.currency), fact.receivedOn, fact.method, fact.reference, fact.evidence, actorLabel(actor), clockInstant(env))
}
export function allocationFactStatements(env: Bindings, actor: Actor, paymentId: string, invoice: Row, amount: number, id: string) {
  const [balanceSql, balanceParam] = balanceOf(invoice.id)
  return [
    guard(env, 'currency_mismatch', 'EXISTS(SELECT 1 FROM nc_payments p JOIN nc_invoices i ON i.id=? WHERE p.id=? AND p.currency=i.currency)', invoice.id, paymentId),
    guard(env, 'exceeds_payment', `(SELECT ${UNALLOCATED_SQL} FROM nc_payments p WHERE p.id = ?) >= ?`, paymentId, amount),
    guard(env, 'exceeds_balance', `${balanceSql} >= ?`, balanceParam, amount),
    stmt(env, 'INSERT INTO nc_allocations (id, payment_id, invoice_id, amount_cents, allocated_by, allocated_at) VALUES (?, ?, ?, ?, ?, ?)', id, paymentId, invoice.id, amount, actorLabel(actor), clockInstant(env)),
  ]
}

/** The processor collector supplies captured financial facts, then commits these
 * ordinary payment/allocation statements together with its unique attempt and
 * source guards. This helper never calls a provider or commits on its own. */
export async function collectedPaymentStatements(env: Bindings, actor: Actor, fact: {
  customerId: string; invoiceId: string; amountCents: number; receivedOn: string
  reference: string; evidence: string; currency?: string; paymentId?: string; allocationId?: string; method?: 'card_external' | 'bank_transfer'
  /** The whole owed balance when a dispute limits the collected amount below it; otherwise the amount itself. */
  balanceCents?: number
  /** Money already taken may find the invoice paid otherwise. What the invoice no longer owes stays the customer's credit. */
  restToCredit?: boolean
}) {
  requireCapability(actor, 'receivables')
  insist(Number.isSafeInteger(fact.amountCents) && fact.amountCents > 0, 'invalid_amount')
  const customer = await one(env, 'SELECT id,currency FROM nc_customers WHERE id=? AND erased_at IS NULL', fact.customerId)
  insist(customer, 'customer_not_found', 404)
  const invoice = await issuedInvoice(env, fact.invoiceId)
  insist(invoice.customer_id === customer.id, 'different_customer', 409)
  assertSameCurrency(invoice.currency, fact.currency ?? invoice.currency)
  assertSameCurrency(invoice.currency, customer.currency)
  const expectedBalance = fact.balanceCents ?? fact.amountCents, allocated = fact.restToCredit ? Math.min(fact.amountCents, Math.max(0, expectedBalance)) : fact.amountCents
  insist(invoice.balance_cents === expectedBalance && allocated <= expectedBalance, 'collection_balance_changed', 409)
  const received = requireDate(fact.receivedOn, 'received_on')
  insist(typeof fact.reference === 'string' && fact.reference.trim().length > 0 && fact.reference.length <= 120, 'invalid_reference')
  insist(typeof fact.evidence === 'string' && fact.evidence.length <= 1000, 'invalid_evidence')
  insist(!await one(env, 'SELECT 1 FROM nc_payments WHERE customer_id=? AND reference=?', customer.id, fact.reference), 'payment_reference_exists', 409)
  const paymentId = fact.paymentId ?? newId(), allocationId = fact.allocationId ?? newId()
  return { paymentId, allocationId: allocated ? allocationId : null, statements: [
    guard(env, 'customer_erased', 'EXISTS(SELECT 1 FROM nc_customers WHERE id=? AND erased_at IS NULL)', customer.id),
    guard(env, 'payment_reference_exists', 'NOT EXISTS(SELECT 1 FROM nc_payments WHERE customer_id=? AND reference=?)', customer.id, fact.reference),
    guard(env, 'collection_balance_changed', `(SELECT ${BALANCE_SQL} FROM nc_invoices i WHERE i.id=? AND i.status='issued' AND i.customer_id=?)=?`, invoice.id, customer.id, expectedBalance),
    paymentFactStatement(env, actor, { paymentId, customerId: customer.id, amountCents: fact.amountCents, receivedOn: received, currency: invoice.currency, method: fact.method ?? 'card_external', reference: fact.reference, evidence: fact.evidence }),
    ...(allocated ? allocationFactStatements(env, actor, paymentId, invoice, allocated, allocationId) : []),
  ], audits: [
    { actor: actorLabel(actor), action: 'payment.record', subject: paymentId, detail: { customer: customer.id, amount: fact.amountCents, received, method: fact.method ?? 'card_external', reference: fact.reference } },
    ...(allocated ? [{ actor: actorLabel(actor), action: 'payment.allocate', subject: allocationId, detail: { payment: fact.reference, invoice: invoice.number, amount: allocated } }] : []),
  ] }
}

export async function recordPayment(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'receivables')
  const customer = await one(env, 'SELECT id,currency FROM nc_customers WHERE id = ?', input.text('customer', { max: 100 }))
  insist(customer, 'customer_not_found', 404)
  const currency = billingCurrency(input.text('currency', { max: 3, optional: true }), billingCurrency(customer.currency))
  assertSameCurrency(currency, customer.currency)
  const amount = cents(input.text('amount', { max: 20 }))
  insist(amount > 0, 'invalid_amount')
  const received = requireDate(input.text('received_on', { max: 10 }), 'received_on')
  const method = input.text('method', { max: 20 })
  insist(['bank_transfer', 'check', 'card_external', 'other'].includes(method), 'invalid_method')
  const reference = input.text('reference', { max: 120 })
  const evidence = input.text('evidence', { max: 1000, optional: true })
  // The database keeps one payment for each customer and reference (migration 0014), so any second one is refused.
  // The refusal names the earlier payment, to tell the same money sent again from new money under a reused reference.
  // A statement payment carries a mark after the bank's words, so typing its words, amount and day again is a repeat too.
  const earlier = await one(env, `SELECT id,amount_cents,currency,received_on FROM nc_payments WHERE customer_id = ? AND (reference = ? OR ${SAME_BANK_WORDS_SQL} AND amount_cents = ? AND currency = ? AND received_on = ?) ORDER BY reference = ? DESC`,
    customer.id, reference, reference, amount, currency, received, reference)
  insist(!earlier, 'payment_reference_exists', 409, earlier && canRead(actor, 'payments') ? { payment: earlier.id, amountCents: earlier.amount_cents, currency: earlier.currency, receivedOn: earlier.received_on,
    repeat: earlier.amount_cents === amount && earlier.currency === currency && earlier.received_on === received } : undefined)
  const id = newId()
  const owed = await all(env, `SELECT ${BALANCE_SQL} AS balance_cents FROM nc_invoices i WHERE i.customer_id=? AND i.status='issued'`,customer.id)
  const mismatch = owed.some(i=>i.balance_cents>0) && !owed.some(i=>i.balance_cents===amount)
  const alerts = mismatch ? await alertStatements(env,'payment_mismatch',id,`/app/customers/${customer.id}#payment-${id}`) : []
  await commit(env, [customerCurrencyGuard(env, customer.id, currency),...alerts,paymentFactStatement(env, actor, { paymentId: id, customerId: customer.id, amountCents: amount, receivedOn: received, currency, method, reference, evidence })],
    { actor: actorLabel(actor), action: 'payment.record', subject: id, detail: { customer: customer.id, amount, received, method, reference } })
  if (mismatch) await deliverAlerts(env,'payment_mismatch',id,actorLabel(actor))
  return { id: customer.id, payment: id }
}

/** Money a person kept apart from this bill goes on it only when somebody with approval sends the review of that decision.
 * The guard refuses a decision that lands while this one is being saved. */
async function reviewedHeld(env: Bindings, actor: Actor, input: Input, invoice: Row, payment: string, seq: number) {
  const apart = (await keptApart(env, invoice.id)).has(payment)
  if (input.has('held')) {
    const held = await heldMoney(env, invoice)
    insist(input.text('held', { max: 100 }) === held?.basis, 'held_money_changed', 409)
    if (apart) requireMember(actor, 'approve')
  } else insist(!apart, 'held_money_kept_apart', 409)
  return apart ? cadenceSourceGuard(env, seq) : notKeptApart(env, invoice.id, payment)
}

export async function allocate(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'receivables')
  const seq = await cadenceSourceSequence(env)
  const payment = await one(env, `SELECT p.*, ${UNALLOCATED_SQL} AS unallocated FROM nc_payments p WHERE p.id = ?`, input.text('payment', { max: 100 }))
  insist(payment, 'payment_not_found', 404)
  insist(!await one(env, 'SELECT 1 FROM nc_remittances WHERE payment_id=?', payment.id), 'remittance_confirmation_required', 409)
  const invoice = await issuedInvoice(env, input.text('invoice', { max: 100 }))
  insist(invoice.customer_id === payment.customer_id, 'different_customer', 409)
  assertSameCurrency(payment.currency, invoice.currency)
  const amount = cents(input.text('amount', { max: 20 }))
  insist(amount > 0, 'invalid_amount')
  insist(amount <= payment.unallocated, 'exceeds_payment', 409)
  insist(amount <= invoice.balance_cents, 'exceeds_balance', 409)
  const answered = await chargeAnswered(env, invoice.id), id = newId(), decided = await reviewedHeld(env, actor, input, invoice, payment.id, seq)
  await commit(env, [answered, decided, ...allocationFactStatements(env, actor, payment.id, invoice, amount, id)], { actor: actorLabel(actor), action: 'payment.allocate', subject: id, detail: { payment: payment.reference, invoice: invoice.number, amount } })
  return { id: invoice.id, allocation: id }
}

export async function payments(env: Bindings, actor: Actor, customerId?: string,url?:URL) {
  requireRead(actor, 'payments')
  if (!url) return await paymentRows(env, customerId)
  // Page through every payment; without paging the newest 200 return, as before.
  const customer = url.searchParams.get('customer'), filter = metadataPredicate('payment', 'p.id', metadataFilter(url))
  const from = requireDate(url.searchParams.get('from') ?? '0001-01-01', 'from'), to = requireDate(url.searchParams.get('to') ?? '9999-12-31', 'to')
  const ids = await all(env, `SELECT p.id FROM nc_payments p WHERE ${filter.sql} AND p.received_on>=? AND p.received_on<=? ${customer ? 'AND p.customer_id=?' : ''} ORDER BY p.received_on DESC,p.recorded_at DESC,p.id`, ...filter.params, from, to, ...(customer ? [customer] : []))
  return await loadPage(ids, url, 'payments', 200, async page => {
    const rows = await paymentRows(env, undefined, undefined, page.map(row => row.id))
    // Which invoice a payment settled, and its tax, are invoice facts.
    if (!canRead(actor, 'invoices')) return rows
    const facts = await paymentFacts(env, rows.map(row => row.id as string))
    return rows.map(row => ({ ...row, ...paymentTotals(facts.get(row.id)!), ...facts.get(row.id)! }))
  })
}

/** Callers authorize first: the payments door, or a customer record's own ledger (GOV-001). */
async function paymentRows(env: Bindings, customerId?: string,url?:URL,ids?:string[]) {
  const filter=metadataPredicate('payment','p.id',url?metadataFilter(url):null)
  const rows = await all(env, `SELECT p.*, (SELECT r.id FROM nc_remittances r WHERE r.payment_id=p.id) AS remittance_id, c.name AS customer_name, ${paymentMode('p.id')} AS mode, ${UNALLOCATED_SQL} AS unallocated_cents FROM nc_payments p JOIN nc_customers c ON c.id = p.customer_id WHERE ${filter.sql} ${customerId ? 'AND p.customer_id = ?' : ''} ${ids ? 'AND p.id IN (SELECT value FROM json_each(?))' : ''} ORDER BY p.received_on DESC, p.recorded_at DESC, p.id ${customerId ? '' : 'LIMIT 200'}`, ...filter.params,...(customerId ? [customerId] : []),...(ids ? [JSON.stringify(ids)] : []))
  return withMetadata(env, 'payment', await Promise.all(rows.map(row => currencyRecord(env, row, row.amount_cents, row.received_on))))
}

/** Open (issued, unpaid) invoices with their balances. */
export async function openInvoices(env: Bindings, customerId?: string, invoiceId?: string) {
  return await all(env, `SELECT i.id, i.number, i.source_fingerprint, i.customer_id, c.name AS customer_name, c.billing_email, i.issue_date, i.due_date, i.currency, i.total_cents, ${BALANCE_SQL} AS balance_cents
    FROM nc_invoices i JOIN nc_customers c ON c.id = i.customer_id WHERE i.status = 'issued'
    ${customerId ? 'AND i.customer_id = ?' : ''} ${invoiceId === undefined ? '' : 'AND i.id = ?'}
    AND ${BALANCE_SQL} > 0 ORDER BY i.due_date, i.number`, ...(customerId ? [customerId] : []), ...(invoiceId === undefined ? [] : [invoiceId]))
}

export async function customerLedger(env: Bindings, actor: Actor, customerId: string) {
  requireRead(actor, 'customers')
  // This projection combines invoice and payment evidence. Customer access,
  // including access through a parent record, grants neither financial read.
  if (!canRead(actor, 'invoices')) {
    const customer = await one(env, 'SELECT currency FROM nc_customers WHERE id=?', customerId)
    return {
      currency: billingCurrency(customer?.currency),
      carriedUsageCredits: [], paymentMoves: [], invoices: [], payments: [], credits: [],
      invoicedCents: null, creditedCents: null, paidCents: null,
      writtenOffCents: null, balanceCents: null, unallocatedCents: null,
    }
  }
  const invoices = await all(env, `SELECT i.id, i.number, i.issue_date, i.due_date, i.currency, i.total_cents, ${BALANCE_SQL} AS balance_cents,
    COALESCE((SELECT SUM(COALESCE(applied_cents,amount_cents)) FROM nc_credit_notes WHERE invoice_id = i.id), 0) + ${CARRIED_APPLICATION_SQL} + ${GOODWILL_APPLIED_SQL} AS credited_cents,
    COALESCE((SELECT SUM(amount_cents) FROM nc_allocations WHERE invoice_id = i.id), 0) - ${PROCESSOR_REVERSED_SQL} AS paid_cents, ${WRITE_OFF_NET_SQL} AS written_off_cents
    FROM nc_invoices i WHERE i.customer_id = ? AND i.status = 'issued' ORDER BY i.issue_date, i.number`, customerId)
  // Invoice facts and balances need invoice authority; payment references need both.
  const paymentEvidence = canRead(actor, 'payments')
  const pays = paymentEvidence ? await paymentRows(env, customerId) : []
  const credits = await sharedCreditNotes(env,'n.customer_id=?',customerId)
  const customer = await one(env, 'SELECT currency FROM nc_customers WHERE id=?', customerId)
  const moves = paymentEvidence ? await paymentMoves(env, 'customer_id', customerId) : []
  const business = await requireBusiness(env)
  const reportedInvoices = await Promise.all(invoices.map(row => currencyRecord(env, row, row.total_cents, row.issue_date)))
  const reportedPayments = await Promise.all(pays.map(row => currencyRecord(env, row, row.amount_cents, row.received_on)))
  const reportedCredits = await Promise.all(credits.map(row => currencyRecord(env, row, row.amount_cents, localDate(row.issued_at, business.timezone))))
  return {
    currency: billingCurrency(customer?.currency),
    carriedUsageCredits:await carriedUsageCredits(env,customerId),paymentMoves:moves,
    invoices:await withMetadata(env,'invoice',reportedInvoices), payments: reportedPayments, credits:await withMetadata(env,'credit-note',reportedCredits),
    invoicedCents: invoices.reduce((sum, row) => sum + row.total_cents, 0),
    creditedCents: invoices.reduce((sum, row) => sum + row.credited_cents, 0),
    paidCents: invoices.reduce((sum, row) => sum + row.paid_cents, 0),
    writtenOffCents: invoices.reduce((sum, row) => sum + row.written_off_cents, 0),
    balanceCents: invoices.reduce((sum, row) => sum + row.balance_cents, 0),
    unallocatedCents: paymentEvidence ? pays.reduce((sum, row) => sum + row.unallocated_cents, 0) : null,
  }
}

/** The receivables desk: every issued invoice still owed, those settled in the last 30 days with how they
 * were paid, the latest invoicing month's counts and what arrived this month. Each currency has its own totals. */
export async function receivablesDesk(env: Bindings, actor: Actor) {
  requireRead(actor, 'invoices')
  requireRead(actor, 'payments')
  const business = await requireBusiness(env)
  const day = today(business.timezone, clockInstant(env)), month = day.slice(0, 7)
  const rows = await all(env, `SELECT i.id, i.number, i.customer_id, c.name AS customer_name, c.address, i.issue_date, i.due_date, i.currency, i.total_cents, ${BALANCE_SQL} AS balance_cents,
    COALESCE((SELECT SUM(amount_cents) FROM nc_allocations WHERE invoice_id = i.id), 0) - ${PROCESSOR_REVERSED_SQL} AS paid_cents, ${WRITE_OFF_NET_SQL} AS written_off_cents,
    (SELECT MAX(p.received_on) FROM nc_allocations a JOIN nc_payments p ON p.id = a.payment_id WHERE a.invoice_id = i.id) AS paid_on,
    (SELECT p.method FROM nc_allocations a JOIN nc_payments p ON p.id = a.payment_id WHERE a.invoice_id = i.id ORDER BY p.received_on DESC LIMIT 1) AS method
    FROM nc_invoices i JOIN nc_customers c ON c.id = i.customer_id WHERE i.status = 'issued'`)
  const open = rows.filter(row => row.balance_cents > 0).map((row): Row => ({ ...row, daysOverdue: Math.max(0, daysBetween(row.due_date, day)) }))
  const settled = rows.filter(row => row.balance_cents <= 0 && (row.paid_on ?? row.issue_date) >= addDays(day, -30)).sort((a, b) => String(b.paid_on ?? '').localeCompare(String(a.paid_on ?? ''))).slice(0, 10)
  const issueMonth = rows.reduce((latest: string, row) => row.issue_date > latest ? row.issue_date : latest, '').slice(0, 7)
  const ofMonth = rows.filter(row => issueMonth && row.issue_date.startsWith(issueMonth))
  const collected = await all<{ currency: string; cents: number }>(env, 'SELECT currency, SUM(amount_cents) AS cents FROM nc_payments WHERE received_on >= ? AND received_on <= ? GROUP BY currency', `${month}-01`, day)
  const totals = currenciesOf([...open, ...collected], business.currency).map(currency => {
    const owed = open.filter(row => row.currency === currency)
    return { currency, owedCents: owed.reduce((sum, row) => sum + row.balance_cents, 0),
      overdueCents: owed.filter(row => row.daysOverdue > 0).reduce((sum, row) => sum + row.balance_cents, 0),
      collectedCents: collected.find(row => row.currency === currency)?.cents ?? 0 }
  })
  return {
    day, month, currency: business.currency, open, settled, issueMonth, totals,
    issued: ofMonth.length, owed: ofMonth.filter(row => row.balance_cents > 0).length,
    paid: ofMonth.filter(row => row.balance_cents <= 0 && row.paid_cents > 0).length,
  }
}
