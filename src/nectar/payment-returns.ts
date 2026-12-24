// A person records money the business sent back outside Nectar, from a wire,
// check or other received payment already allocated to a paid invoice. The
// invoice and receipt stay as issued; a numbered credit reverses the revenue
// and tax, and the cash refunds report shows the return on its own date.
import type { Bindings } from '../auth.server'
import { actorLabel, requireMember, type Actor } from './actor'
import { reopenedSql } from './balance-sql'
import { requireBusiness } from './business'
import { clockInstant } from './clock'
import { all, canonical, commit, fingerprint, guard, insist, NectarError, newId, one, parseJson, stmt, type Audit, type Row } from './core'
import { aboveTwoPersonLimit, creditPolicy } from './credit-policy'
import { cents } from './decimal'
import { localDate, requireDate, today, zonedStart } from './dates'
import type { Input } from './input'
import { documentNumberAllocation } from './invoice-numbering'
import { requireFreshFactor } from './mfa'
import { countsAt, RETURNED_FROM_BALANCE, startOf } from './money-back'
import { reversingTax } from './payment-matching'
import { refundActorGuard } from './prepaid-refund-records'
import { cashRefunds } from './processor-reports'
import { revenueCreditStatements } from './revenue-records'

/** What a recorded return rests on, for whoever reads it later. */
export const RETURN_EVIDENCE = { basis: 'person_record', note: 'A person recorded this from the reference they gave. The bank or card company had not confirmed it to Nectar then, and Nectar sent no money.' } as const

/** Stripe's own references of a refund. */
const PROVIDER_REFUND = /^(re|pyr)_[A-Za-z0-9_]+$/
const PROCESSOR_REFUNDS = `SELECT r.refund_ref AS refund,r.amount AS amountCents,COALESCE(r.native_id,CASE WHEN ${reopenedSql('r.account_ref', 'r.refund_ref')} THEN 'reopened' END) AS native_id FROM (${cashRefunds}) r WHERE r.processor_id IS NOT NULL AND r.invoice_id=?`

/** A card refund can also reach Nectar from the card company, before or after a person records
 * it. Before: the processor's evidence takes the credit instead. After: the shared account and
 * reference make both one refund. Returns the account the reference belongs to, when known. */
async function cardRefundAccount(env: Bindings, payment: Row, invoice: string, reference: string): Promise<string | null> {
  const seen = await all(env, PROCESSOR_REFUNDS, invoice)
  insist(!seen.some(row => row.refund === reference && row.native_id), 'refund_already_credited', 409, { refund: reference })
  const open = seen.filter(row => !row.native_id).map(({ refund, amountCents }) => ({ refund, amountCents }))
  insist(!open.length, 'processor_refund_not_credited', 409, { refundsNotCredited: open })
  const started = await one(env, `SELECT account_ref FROM nc_native_collections WHERE invoice_id=?1 AND status IN ('claimed','uncertain','customer_action_required','collected')
    UNION SELECT account_ref FROM nc_automatic_collections WHERE invoice_id=?1 AND claimed_at IS NOT NULL
    UNION SELECT account_ref FROM nc_invoice_partial_payments WHERE invoice_id=?1 AND session_ref IS NOT NULL`, invoice)
  // The card company will report a refund of a charge Nectar started, so only its own reference tells the two records are one.
  insist(!started || PROVIDER_REFUND.test(reference), 'card_refund_reference_required', 409)
  if (!PROVIDER_REFUND.test(reference)) return null
  return started?.account_ref ?? (await one(env, 'SELECT account_ref FROM nc_stripe_customer_bindings WHERE customer_id=? ORDER BY created_at DESC,id LIMIT 1', payment.customer_id))?.account_ref ?? null
}

const RETURNED = `COALESCE((SELECT SUM(r.amount_cents) FROM nc_invoice_refunds r WHERE r.payment_id=? AND r.invoice_id=? AND r.destination='original' AND r.status IN ('claimed','uncertain','completed')),0)`
const ALLOCATED = `COALESCE((SELECT SUM(amount_cents) FROM nc_allocations WHERE payment_id=? AND invoice_id=?),0)`
const CREDITED = `COALESCE((SELECT SUM(amount_cents) FROM nc_credit_notes WHERE invoice_id=?),0)`
const CREDITED_TAX = `COALESCE((SELECT SUM(tax_cents) FROM nc_credit_notes WHERE invoice_id=?),0)`
const view = (row: Row, extra: Row = {}) => {
  const quote = parseJson<Row>(row.quote_json, {})
  return { id: row.id, status: row.status, payment: row.payment_id, invoice: row.invoice_id, amountCents: row.amount_cents,
    reference: quote.paymentReturn.reference, returnedOn: quote.paymentReturn.returnedOn, credit: row.credit_id, evidence: RETURN_EVIDENCE, ...extra }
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
  // A payment a person recorded has no such evidence, a card taken on the desk terminal included.
  insist(!payment.reference.startsWith('stripe:') && !await one(env, `SELECT 1 FROM nc_processor_transactions WHERE payment_id=? UNION ALL SELECT 1 FROM nc_automatic_collections WHERE payment_id=?`, payment.id, payment.id), 'processor_refund_required', 409)
  insist(!await one(env, "SELECT 1 FROM nc_invoice_lines WHERE invoice_id=? AND kind IN ('prepaid_purchase','prepaid_drawdown','prepaid_credit','usage_correction','plan_change')", invoiceId), 'invoice_refund_source_not_supported', 409)
  const amount = saved?.amount_cents ?? cents(input.text('amount', { max: 20 }))
  insist(amount > 0, 'invalid_amount')
  const reference = stated?.reference ?? input.text('reference', { max: 120 })
  const returnedOn = stated?.returnedOn ?? requireDate(input.text('returned_on', { max: 10 }), 'returned_on')
  insist(returnedOn >= payment.received_on && returnedOn <= today(business.timezone, at), 'invalid_returned_on')
  const reason = saved?.reason ?? input.text('reason', { max: 500 })

  // The same transfer may be recorded already: on this bill, or out of the customer's balance.
  const fromBalance = [payment.customer_id, amount, reference]
  const recorded = async () => {
    const prior = await one(env, "SELECT * FROM nc_invoice_refunds WHERE payment_id=? AND json_extract(quote_json,'$.paymentReturn.reference')=? AND id<>?", payment.id, reference, saved?.id ?? '')
    insist(!prior || same(prior, invoiceId, amount, returnedOn), 'reference_in_use', 409)
    insist(prior || !await one(env, `SELECT 1 WHERE ${RETURNED_FROM_BALANCE}`, ...fromBalance), 'return_reference_exists', 409)
    return prior ? view(prior, { replayed: true }) : null
  }
  /** Two people can record it at one moment. The batch then takes one and refuses the other without
   * saying why, so look again and give the same answer as a moment later. */
  const once = async (statements: D1PreparedStatement[], event: Audit) => {
    try { await commit(env, statements, event); return null } catch (error) {
      if (!(error instanceof NectarError) || error.code !== 'precondition_failed') throw error
      if (saved) insist((await one(env, 'SELECT status FROM nc_invoice_refunds WHERE id=?', saved.id))?.status === 'pending', 'invoice_refund_not_pending', 409)
      const prior = await recorded()
      if (!prior) throw error
      return prior
    }
  }
  const prior = await recorded()
  if (prior) return prior
  const card = payment.method === 'card_external', processorAccount = card ? await cardRefundAccount(env, payment, invoiceId, reference) : null
  const accountRef = processorAccount ?? `payment:${payment.id}`
  insist(!await one(env, 'SELECT 1 FROM nc_original_method_refunds WHERE account_ref=? AND refund_ref=?', accountRef, reference), 'reference_in_use', 409)
  const facts = (await one(env, `SELECT ${ALLOCATED} AS allocated,${RETURNED} AS returned,${CREDITED} AS credited,${CREDITED_TAX} AS creditedTax`, payment.id, invoiceId, payment.id, invoiceId, invoiceId, invoiceId))!
  insist(amount <= facts.allocated - facts.returned && amount <= invoice.total_cents - facts.credited, 'exceeds_returnable_amount', 409, { returnableCents: Math.min(facts.allocated - facts.returned, invoice.total_cents - facts.credited) })
  const tax = reversingTax({ total: invoice.total_cents, tax: invoice.tax_cents }, { amount: facts.credited, tax: facts.creditedTax }, amount)

  const policy = await creditPolicy(env)
  const needsSecond = aboveTwoPersonLimit(policy, amount, invoice.currency)
  const id = saved?.id ?? newId(), revision = newId(), credit = newId()
  const quote = { paymentReturn: { reference, returnedOn, method: payment.method, paymentReference: payment.reference }, preparedName: by }
  const audit = (action: string, detail: Row = {}) => ({ actor: by, action, subject: id, detail: { invoice: invoiceId, payment: payment.id, amountCents: amount, returnedOn, refundRef: reference, ...detail } })
  const prepare = saved ? [guard(env, 'invoice_refund_state_changed', "EXISTS(SELECT 1 FROM nc_invoice_refunds WHERE id=? AND status='pending' AND revision=?)", saved.id, saved.revision)] : [
    guard(env, 'reference_in_use', "NOT EXISTS(SELECT 1 FROM nc_invoice_refunds WHERE payment_id=? AND json_extract(quote_json,'$.paymentReturn.reference')=?)", payment.id, reference),
    guard(env, 'return_reference_exists', `NOT ${RETURNED_FROM_BALANCE}`, ...fromBalance),
    stmt(env, "INSERT INTO nc_invoice_refunds(id,invoice_id,customer_id,payment_id,amount_cents,destination,basis_hash,quote_json,reason,prepared_by_id,prepared_at,status,intent_key,revision) VALUES(?,?,?,?,?,'original',?,?,?,?,?,'pending',?,?)",
      id, invoiceId, invoice.customer_id, payment.id, amount, await fingerprint(quote), canonical(quote), reason, actor.id, at, newId(), revision)]
  const shared = [refundActorGuard(env, actor), guard(env, 'credit_policy_changed', 'COALESCE((SELECT revision FROM nc_credit_policy WHERE singleton=1),0)=?', policy.revision), ...prepare]
  if (needsSecond && !saved) {
    const repeated = await once(shared, audit('payment.return.prepare', { reason }))
    return repeated ?? view((await one(env, 'SELECT * FROM nc_invoice_refunds WHERE id=?', id))!, { needsSecondApprover: true })
  }

  const customer = (await one(env, 'SELECT * FROM nc_customers WHERE id=?', invoice.customer_id))!
  const number = await documentNumberAllocation(env, business, customer, 'credit-note')
  // The return happened on the day the person states. Recorded after a month end, its credit note still
  // belongs to that day, but never to one before the invoice.
  const completedAt = Math.min(zonedStart(returnedOn, business.timezone), at), went = startOf(returnedOn > invoice.issue_date ? returnedOn : invoice.issue_date, at, business.timezone)
  const { at: issuedAt, open } = await countsAt(env, went, at, business.timezone), creditDate = localDate(issuedAt, business.timezone)
  // The books take the money and its credit note on one day, which a closed month can move from the day it left.
  const proof = { proof: 'person-recorded-payment-return', accountRef, method: payment.method, reference, returnedOn, ...(creditDate === returnedOn ? {} : { countsOn: creditDate }), amountCents: amount, recordedBy: by }
  const repeated = await once([...shared, open, ...(saved ? [guard(env, 'return_reference_exists', `NOT ${RETURNED_FROM_BALANCE}`, ...fromBalance)] : []),
    guard(env, 'exceeds_returnable_amount', `${ALLOCATED}-${RETURNED}>=? AND ${CREDITED}=?`, payment.id, invoiceId, payment.id, invoiceId, amount, invoiceId, facts.credited),
    guard(env, 'reference_in_use', 'NOT EXISTS(SELECT 1 FROM nc_original_method_refunds WHERE account_ref=? AND refund_ref=?)', accountRef, reference),
    ...(card ? [guard(env, 'processor_refund_not_credited', `NOT EXISTS(SELECT 1 FROM (${PROCESSOR_REFUNDS}) WHERE native_id IS NULL)`, invoiceId)] : []),
    stmt(env, "UPDATE nc_invoice_refunds SET status='claimed',approved_by_id=?,approved_at=?,claimed_at=? WHERE id=?", actor.id, at, at, id),
    ...number.statements,
    stmt(env, 'INSERT INTO nc_credit_notes(id,number,invoice_id,customer_id,amount_cents,currency,reason,issued_by,issued_at,applied_cents,subtotal_cents,tax_cents,billing_entity_id,billing_route_json,invoice_refund_id) VALUES(?,?,?,?,?,?,?,?,?,0,?,?,?,?,?)',
      credit, number.number, invoiceId, invoice.customer_id, amount, invoice.currency, 'Payment returned', by, issuedAt, amount - tax, tax, number.entityId, number.routeJson, id),
    ...await revenueCreditStatements(env, { id: credit, invoice: invoiceId, customer: invoice.customer_id, amountCents: amount, subtotalCents: amount - tax, issuedAt, belongsAt: went }),
    stmt(env, "UPDATE nc_invoice_refunds SET status='completed',refund_ref=?,credit_id=?,completed_at=?,proof_json=?,revision=? WHERE id=?", reference, credit, completedAt, canonical(proof), newId(), id),
  ], audit('invoice.refund.complete', { credit, creditNumber: number.number, taxCents: tax, reason, preparedBy: saved ? parseJson<Row>(saved.quote_json, {}).preparedName : by, approvedBy: by }))
  return repeated ?? view((await one(env, 'SELECT * FROM nc_invoice_refunds WHERE id=?', id))!, { creditNumber: number.number, creditDate, taxCents: tax })
}
