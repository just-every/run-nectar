// A link that pays one invoice Nectar already issued, so an existing customer
// pays by card without a second customer record or a second bill. The invoice
// fixes the amount and its tax. The page names the invoice and never the
// customer, and nobody types a name or address there.
import type { Bindings } from '../auth.server'
import type { Business } from './business'
import { BALANCE_SQL, CHARGE_SENT_SQL, holdingDisputeSql, MONEY_HELD_SQL, PAID_SQL } from './balance-sql'
import { clockInstant } from './clock'
import { canonical, commit, guard, insist, newId, one, parseJson, stmt, type Row } from './core'
import { moneyHeld } from './held-credit'
import { currentLinkMode } from './live-payment-links'
import { frozenPaymentLinkTerms, paymentLinkCaptureGuard, type LinkTerms } from './payment-links'
import { paymentLinkSystem } from './payment-links-one-time'
import { attemptGuard, paymentLinkAttemptView } from './payment-links-state'
import { nativeCollectionSource } from './payments/source'
import { allocationFactStatements, paymentFactStatement } from './receivables'

/** False when another way of paying is already at work on this invoice, when money held for the customer may pay it, or
 * when it is not one customer's plain USD bill. */
const payable = `i.status='issued' AND i.currency='USD' AND i.billing_entity_id IS NULL AND c.status='active' AND c.erased_at IS NULL
  AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (i.id,c.id))
  AND NOT EXISTS(SELECT 1 FROM nc_invoice_payers WHERE invoice_id=i.id)
  AND NOT EXISTS(SELECT 1 FROM nc_invoice_lines WHERE invoice_id=i.id AND kind='prepaid_purchase')
  AND NOT EXISTS(SELECT 1 FROM nc_cadence_disputes WHERE invoice_id=i.id AND resolved_at IS NULL)
  AND NOT EXISTS(SELECT 1 FROM nc_invoice_partial_reservations WHERE invoice_id=i.id)
  AND NOT EXISTS(SELECT 1 FROM nc_native_collections WHERE invoice_id=i.id AND ${CHARGE_SENT_SQL})
  AND NOT EXISTS(SELECT 1 FROM nc_automatic_collections WHERE invoice_id=i.id AND status IN ('active','claimed','uncertain','pending_settlement'))
  AND NOT EXISTS(SELECT 1 FROM nc_prepaid_topup_claims WHERE invoice_id=i.id)
  AND NOT EXISTS(SELECT 1 FROM nc_processor_cash_applications WHERE invoice_id=i.id AND status='uncertain')
  AND NOT EXISTS(SELECT 1 FROM nc_processor_objects p WHERE p.invoice_id=i.id AND ${holdingDisputeSql('p')})
  AND NOT ${MONEY_HELD_SQL}`
const owes = (invoice: string, amount: string) => `EXISTS(SELECT 1 FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id WHERE i.id=${invoice} AND ${payable} AND ${BALANCE_SQL}=${amount})`

/** The invoice of link `l` still owes exactly the amount its page shows. */
export const linkInvoiceOwedSql = (l: string) => owes(`json_extract(${l}.terms_json,'$.invoice.id')`, `json_extract(${l}.terms_json,'$.totalCents')`)
export const linkInvoiceOwed = async (env: Bindings, terms: LinkTerms) =>
  !!await one(env, `SELECT 1 WHERE ${owes('?', '?')}`, terms.invoice!.id, terms.totalCents)
export const linkInvoiceGuard =(env: Bindings, terms: LinkTerms) =>
  guard(env, 'payment_link_terms_changed', owes('?', '?'), terms.invoice!.id, terms.totalCents)

/** Terms come from the invoice alone; the caller names no amount, tax or customer. */
export async function invoiceLinkTerms(env: Bindings, business: Business, invoice: string): Promise<LinkTerms> {
  insist(await one(env, 'SELECT 1 FROM nc_invoices WHERE id=?', invoice), 'invoice_not_found', 404)
  const { row } = await nativeCollectionSource(env, invoice), amountCents = row.balance_cents
  const terms: LinkTerms = { v: 1, kind: 'one_time', invoice: { id: row.id, number: row.number }, merchant: business.legal_name, timezone: business.timezone, currency: 'USD', items: [],
    oneTime: { description: `Invoice ${row.number}`, amountCents, taxable: false }, trialDays: 0, renewal: null, promotionCode: null, promotion: null,
    tax: { mode: business.tax_mode, rate: business.tax_rate, jurisdiction: business.tax_jurisdiction, reviewedAt: business.tax_reviewed_at ?? 0 },
    subtotalCents: amountCents, taxCents: 0, totalCents: amountCents, debitAuthority: false, ...((await currentLinkMode(env)).mode === 'live' ? { livemode: true as const } : {}) }
  insist(!await moneyHeld(env, invoice), 'invoice_money_held', 409)
  insist(await linkInvoiceOwed(env, terms), 'invoice_pay_page_unavailable', 409)
  return terms
}

/** 'paid' when the customer's money settled it. A void or a full credit owes nothing either, but nobody paid. 'money_held'
 * lasts until a person decides about the money held, and the page then opens again if the bill still owes the same. */
export async function closedInvoiceLink(env: Bindings, terms: LinkTerms) {
  return await one(env, `SELECT 1 FROM nc_invoices i WHERE i.id=? AND i.status='issued' AND ${PAID_SQL}`, terms.invoice!.id) ? 'paid' : await moneyHeld(env, terms.invoice!.id) ? 'money_held' : 'terms_changed'
}

const claimed = "a.payment_intent_ref IS NOT NULL AND a.status IN ('open','captured')"
/** A pay page of this invoice is taking money that is not recorded yet. */
export const invoicePageTakingSql = (invoice: string) => `EXISTS(SELECT 1 FROM nc_payment_link_attempts a WHERE a.invoice_id=${invoice} AND ${claimed})`
/** Another page of this invoice took a hold whose money is not recorded yet. */
export const invoicePageClaimed = (env: Bindings, row: Row) =>
  one(env, `SELECT 1 FROM nc_payment_link_attempts a WHERE a.invoice_id=? AND a.id<>? AND ${claimed}`, row.invoice_id, row.id)
/** Before the hold is taken: the invoice still owes this, and no other page or charge is taking it. */
export const invoicePageClaimGuards = (env: Bindings, terms: LinkTerms, row: Row) => [linkInvoiceGuard(env, terms),
  guard(env, 'payment_link_already_paid', `NOT EXISTS(SELECT 1 FROM nc_payment_link_attempts a WHERE a.invoice_id=? AND a.id<>? AND ${claimed})`, row.invoice_id, row.id)]

/** Money already taken is always recorded. What the invoice no longer owes stays unallocated on the customer. */
export async function recordInvoiceLinkPayment(env: Bindings, link: Row, row: Row) {
  const terms = await frozenPaymentLinkTerms(link, row), proof = parseJson<Row>(row.proof_json, {})
  insist(row.status === 'captured' && proof.proof === 'succeeded-payment-intent-and-captured-charge' && proof.amountCents === terms.totalCents
    && proof.accountRef === link.account_ref && proof.customerRef === row.customer_ref && proof.paymentIntentRef === row.payment_intent_ref
    && proof.chargeRef === row.charge_ref && row.invoice_id === terms.invoice?.id, 'payment_link_evidence_mismatch', 409)
  const invoice = await one(env, `SELECT i.*,${BALANCE_SQL} AS balance_cents FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id WHERE i.id=? AND i.status='issued' AND c.erased_at IS NULL`, row.invoice_id)
  insist(invoice, 'payment_link_source_missing', 409)
  const actor = paymentLinkSystem(row.id), by = `agent:payment-link:${row.id}`, at = clockInstant(env)
  const payment = newId(), allocation = newId(), applied = Math.max(0, Math.min(invoice.balance_cents, proof.amountCents)), reference = `stripe:${link.account_ref}:${proof.paymentIntentRef}`
  await commit(env, [attemptGuard(env, row), paymentLinkCaptureGuard(env, link, row),
    guard(env, 'payment_link_state_changed', "EXISTS(SELECT 1 FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id WHERE i.id=? AND i.status='issued' AND c.id=? AND c.erased_at IS NULL)", invoice.id, invoice.customer_id),
    paymentFactStatement(env, actor, { paymentId: payment, customerId: invoice.customer_id, amountCents: proof.amountCents, currency: 'USD', receivedOn: proof.receivedOn, method: 'card_external', reference,
      evidence: canonical({ accountRef: link.account_ref, paymentIntentRef: proof.paymentIntentRef, chargeRef: proof.chargeRef, amountCents: proof.amountCents, capturedAt: proof.capturedAt, proof: proof.proof }) }),
    ...(applied ? allocationFactStatements(env, actor, payment, invoice, applied, allocation) : []),
    stmt(env, `INSERT INTO nc_payment_link_attributions(id,link_id,customer_id,invoice_id,payment_id,status,account_ref,customer_ref,session_ref,payment_intent_ref,charge_ref,method_json,consent_hash,default_choice,created_at)
      VALUES(?,?,?,?,?,'complete',?,?,?,?,?,?,?,0,?)`, row.id, link.id, invoice.customer_id, invoice.id, payment, link.account_ref, row.customer_ref, row.session_ref, proof.paymentIntentRef, proof.chargeRef, row.method_json, row.consent_hash, at),
    stmt(env, "UPDATE nc_payment_link_attempts SET status='complete',payment_id=?,completed_at=?,order_id=?,revision=? WHERE id=?", payment, at, newId(), newId(), row.id),
    guard(env, 'payment_link_state_changed', 'EXISTS(SELECT 1 FROM nc_payment_links WHERE id=? AND reserved_count>0)', link.id),
    stmt(env, 'UPDATE nc_payment_links SET used_count=used_count+1,reserved_count=reserved_count-1 WHERE id=?', link.id)],
    [{ actor: by, action: 'payment.record', subject: payment, detail: { customer: invoice.customer_id, amount: proof.amountCents, received: proof.receivedOn, method: 'card_external', reference } },
      ...(applied ? [{ actor: by, action: 'payment.allocate', subject: allocation, detail: { payment, invoice: invoice.number, amount: applied } }] : []),
      { actor: by, action: 'payment_link.complete', subject: row.id, detail: { link: link.id, customer: invoice.customer_id, invoice: invoice.id, payment, owner: link.created_by, amountCents: proof.amountCents, capturedAt: proof.capturedAt } }])
  return paymentLinkAttemptView((await one(env, 'SELECT * FROM nc_payment_link_attempts WHERE id=?', row.id))!)
}
