// A person records money the business sent back outside Nectar, from a wire,
// check or other received payment already allocated to a paid invoice. The
// invoice and receipt stay as issued; a numbered credit reverses the revenue
// and tax, and the cash refunds report shows the return on its own date.
import type { Bindings } from '../auth.server'
import { actorLabel, requireMember, type Actor } from './actor'
import { requireBusiness } from './business'
import { clockInstant } from './clock'
import { all, canonical, commit, fingerprint, guard, insist, newId, one, parseJson, stmt, type Row } from './core'
import { creditPolicy } from './credit-policy'
import { MANUAL_ONLY_CURRENCIES } from './currency'
import { cents } from './decimal'
import { requireDate, today, zonedStart } from './dates'
import type { Input } from './input'
import { documentNumberAllocation } from './invoice-numbering'
import { requireFreshFactor } from './mfa'
import { reversingTax } from './payment-matching'
import { refundActorGuard } from './prepaid-refund-records'
import { revenueCreditStatements } from './revenue-records'

/** Nectar collects nothing in a manual-only currency, so a person's record is the
 * only evidence of a payment there, a card taken on the desk terminal included. */
export const processorHoldsCard = (method: string, currency: string) => method === 'card_external' && !MANUAL_ONLY_CURRENCIES.includes(currency)

const RETURNED = `COALESCE((SELECT SUM(r.amount_cents) FROM nc_invoice_refunds r WHERE r.payment_id=? AND r.invoice_id=? AND r.destination='original' AND r.status IN ('claimed','uncertain','completed')),0)`
const ALLOCATED = `COALESCE((SELECT SUM(amount_cents) FROM nc_allocations WHERE payment_id=? AND invoice_id=?),0)`
const CREDITED = `COALESCE((SELECT SUM(amount_cents) FROM nc_credit_notes WHERE invoice_id=?),0)`
const CREDITED_TAX = `COALESCE((SELECT SUM(tax_cents) FROM nc_credit_notes WHERE invoice_id=?),0)`
const view = (row: Row, extra: Row = {}) => {
  const quote = parseJson<Row>(row.quote_json, {})
  return { id: row.id, status: row.status, payment: row.payment_id, invoice: row.invoice_id, amountCents: row.amount_cents,
    reference: quote.paymentReturn.reference, returnedOn: quote.paymentReturn.returnedOn, credit: row.credit_id, ...extra }
}
const same = (row: Row, invoice: string, amount: number, returnedOn: string) =>
  row.invoice_id === invoice && row.amount_cents === amount && parseJson<Row>(row.quote_json, {}).paymentReturn.returnedOn === returnedOn

export async function returnPayment(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  await requireFreshFactor(env, actor)
  const by = actorLabel(actor), at = clockInstant(env)
  const saved = input.has('refund') ? await one(env, "SELECT * FROM nc_invoice_refunds WHERE id=? AND json_type(quote_json,'$.paymentReturn')='object'", input.text('refund', { max: 100 })) : null
  if (input.has('refund')) {
    input.only(['refund', 'returnTo'])
    insist(saved, 'invoice_refund_not_found', 404)
    insist(saved.status === 'pending', 'invoice_refund_not_pending', 409)
    insist(saved.prepared_by_id !== actor.id, 'second_approver_required', 409)
  }
  const stated = saved ? parseJson<Row>(saved.quote_json, {}).paymentReturn : null
  const business = await requireBusiness(env)
  const payment = await one(env, `SELECT p.* FROM nc_payments p JOIN nc_customers c ON c.id=p.customer_id WHERE p.id=? AND c.erased_at IS NULL`, saved?.payment_id ?? input.text('payment', { max: 100 }))
  insist(payment, 'payment_not_found', 404)
  const allocated = await all(env, 'SELECT DISTINCT invoice_id FROM nc_allocations WHERE payment_id=?', payment.id)
  insist(allocated.length, 'payment_not_allocated', 409)
  const invoiceId = saved?.invoice_id ?? (input.has('invoice') || allocated.length > 1 ? input.text('invoice', { max: 100 }) : allocated[0].invoice_id)
  insist(allocated.some(row => row.invoice_id === invoiceId), 'payment_not_allocated', 409)
  const invoice = (await one(env, 'SELECT * FROM nc_invoices WHERE id=?', invoiceId))!
  insist(invoice.status === 'issued', 'invoice_not_issued', 409)
  // A processor holds the evidence for money it collected; its own refund is the record.
  insist(!processorHoldsCard(payment.method, invoice.currency) && !payment.reference.startsWith('stripe:') && !await one(env, `SELECT 1 FROM nc_processor_transactions WHERE payment_id=? UNION ALL SELECT 1 FROM nc_automatic_collections WHERE payment_id=?`, payment.id, payment.id), 'processor_refund_required', 409)
  insist(!await one(env, "SELECT 1 FROM nc_invoice_lines WHERE invoice_id=? AND kind IN ('prepaid_purchase','prepaid_drawdown','prepaid_credit','usage_correction','plan_change')", invoiceId), 'invoice_refund_source_not_supported', 409)
  const amount = saved?.amount_cents ?? cents(input.text('amount', { max: 20 }))
  insist(amount > 0, 'invalid_amount')
  const reference = stated?.reference ?? input.text('reference', { max: 120 })
  const returnedOn = stated?.returnedOn ?? requireDate(input.text('returned_on', { max: 10 }), 'returned_on')
  insist(returnedOn >= payment.received_on && returnedOn <= today(business.timezone, at), 'invalid_returned_on')
  const reason = saved?.reason ?? input.text('reason', { max: 500 })

  const prior = await one(env, "SELECT * FROM nc_invoice_refunds WHERE payment_id=? AND json_extract(quote_json,'$.paymentReturn.reference')=? AND id<>?", payment.id, reference, saved?.id ?? '')
  if (prior) {
    insist(same(prior, invoiceId, amount, returnedOn), 'reference_in_use', 409)
    return view(prior, { replayed: true })
  }
  const facts = (await one(env, `SELECT ${ALLOCATED} AS allocated,${RETURNED} AS returned,${CREDITED} AS credited,${CREDITED_TAX} AS creditedTax`, payment.id, invoiceId, payment.id, invoiceId, invoiceId, invoiceId))!
  insist(amount <= facts.allocated - facts.returned && amount <= invoice.total_cents - facts.credited, 'exceeds_returnable_amount', 409, { returnableCents: Math.min(facts.allocated - facts.returned, invoice.total_cents - facts.credited) })
  const tax = reversingTax({ total: invoice.total_cents, tax: invoice.tax_cents }, { amount: facts.credited, tax: facts.creditedTax }, amount)

  const policy = await creditPolicy(env)
  // The second-approver limit is a USD amount; another currency is never compared with it.
  insist(invoice.currency === 'USD' || policy.two_person_above_cents === null, 'currency_credit_policy_not_supported', 409)
  const needsSecond = policy.two_person_above_cents !== null && amount > policy.two_person_above_cents
  const id = saved?.id ?? newId(), revision = newId(), credit = newId()
  const quote = { paymentReturn: { reference, returnedOn, method: payment.method, paymentReference: payment.reference }, preparedName: by }
  const audit = (action: string, detail: Row = {}) => ({ actor: by, action, subject: id, detail: { invoice: invoiceId, payment: payment.id, amountCents: amount, returnedOn, refundRef: reference, ...detail } })
  const prepare = saved ? [guard(env, 'invoice_refund_state_changed', "EXISTS(SELECT 1 FROM nc_invoice_refunds WHERE id=? AND status='pending' AND revision=?)", saved.id, saved.revision)] : [
    guard(env, 'reference_in_use', "NOT EXISTS(SELECT 1 FROM nc_invoice_refunds WHERE payment_id=? AND json_extract(quote_json,'$.paymentReturn.reference')=?)", payment.id, reference),
    stmt(env, "INSERT INTO nc_invoice_refunds(id,invoice_id,customer_id,payment_id,amount_cents,destination,basis_hash,quote_json,reason,prepared_by_id,prepared_at,status,intent_key,revision) VALUES(?,?,?,?,?,'original',?,?,?,?,?,'pending',?,?)",
      id, invoiceId, invoice.customer_id, payment.id, amount, await fingerprint(quote), canonical(quote), reason, actor.id, at, newId(), revision)]
  const shared = [refundActorGuard(env, actor), guard(env, 'credit_policy_changed', 'COALESCE((SELECT revision FROM nc_credit_policy WHERE singleton=1),0)=?', policy.revision), ...prepare]
  if (needsSecond && !saved) {
    await commit(env, shared, audit('payment.return.prepare', { reason }))
    return view((await one(env, 'SELECT * FROM nc_invoice_refunds WHERE id=?', id))!, { needsSecondApprover: true })
  }

  const customer = (await one(env, 'SELECT * FROM nc_customers WHERE id=?', invoice.customer_id))!
  const number = await documentNumberAllocation(env, business, customer, 'credit-note')
  // The return happened on the day the person states; its credit note is issued today.
  const completedAt = Math.min(zonedStart(returnedOn, business.timezone), at)
  const proof = { proof: 'person-recorded-payment-return', accountRef: `payment:${payment.id}`, method: payment.method, reference, returnedOn, amountCents: amount, recordedBy: by }
  await commit(env, [...shared,
    guard(env, 'exceeds_returnable_amount', `${ALLOCATED}-${RETURNED}>=? AND ${CREDITED}=?`, payment.id, invoiceId, payment.id, invoiceId, amount, invoiceId, facts.credited),
    stmt(env, "UPDATE nc_invoice_refunds SET status='claimed',approved_by_id=?,approved_at=?,claimed_at=? WHERE id=?", actor.id, at, at, id),
    ...number.statements,
    stmt(env, 'INSERT INTO nc_credit_notes(id,number,invoice_id,customer_id,amount_cents,currency,reason,issued_by,issued_at,applied_cents,subtotal_cents,tax_cents,billing_entity_id,billing_route_json,invoice_refund_id) VALUES(?,?,?,?,?,?,?,?,?,0,?,?,?,?,?)',
      credit, number.number, invoiceId, invoice.customer_id, amount, invoice.currency, 'Payment returned', by, at, amount - tax, tax, number.entityId, number.routeJson, id),
    ...await revenueCreditStatements(env, { id: credit, invoice: invoiceId, customer: invoice.customer_id, amountCents: amount, subtotalCents: amount - tax, issuedAt: at }),
    stmt(env, "UPDATE nc_invoice_refunds SET status='completed',refund_ref=?,credit_id=?,completed_at=?,proof_json=?,revision=? WHERE id=?", reference, credit, completedAt, canonical(proof), newId(), id),
  ], audit('invoice.refund.complete', { credit, creditNumber: number.number, taxCents: tax, reason, preparedBy: saved ? parseJson<Row>(saved.quote_json, {}).preparedName : by, approvedBy: by }))
  return view((await one(env, 'SELECT * FROM nc_invoice_refunds WHERE id=?', id))!, { creditNumber: number.number, taxCents: tax })
}
