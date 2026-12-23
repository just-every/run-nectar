// A read-only source-bound quote. It grants no authority to move money.
import type { Bindings } from '../auth.server'
import { requireRead, type Actor } from './actor'
import { BALANCE_SQL } from './balance-sql'
import { all, fingerprint, insist, one, parseJson, type Row } from './core'
import { aboveTwoPersonLimit, creditPolicy } from './credit-policy'
import { cents } from './decimal'
import type { Input } from './input'
import { modeOf } from './live-payment-links'
import { stripeForAccount } from './payments/stripe'
import { uncreditedRefunds } from './refund-credits'

export async function previewInvoiceRefund(env: Bindings, actor: Actor, input: Input) {
  requireRead(actor, 'invoices')
  requireRead(actor, 'payments')
  return invoiceRefundQuote(env, input)
}

/** The estimate beside what Stripe has already sent back for this charge, also when no event told Nectar. The
 * basis stays with Nectar's own records; a refund reads the charge again before it moves money. */
export async function currentInvoiceRefundPreview(env: Bindings, actor: Actor, input: Input) {
  return withStripeRefunds(env, await previewInvoiceRefund(env, actor, input))
}
export async function withStripeRefunds<T extends Awaited<ReturnType<typeof invoiceRefundQuote>>>(env: Bindings, quote: T) {
  const proof = parseJson<Row>((await cardCapture(env, quote.original.payment, quote.invoice))?.proof_json, {})
  let charge: Row
  try { charge = await (await stripeForAccount(env, proof.accountRef)).stripe(`/charges/${encodeURIComponent(proof.chargeRef)}`) }
  catch { return { ...quote, stripe: { checked: false as const } } }
  if (charge.object !== 'charge' || charge.id !== proof.chargeRef || !Number.isSafeInteger(charge.amount_refunded)) return { ...quote, stripe: { checked: false as const } }
  const refundableCents = await requireRefundable(env, quote, charge.amount_refunded)
  return { ...quote, stripe: { checked: true as const, refundedCents: charge.amount_refunded as number, disputed: charge.disputed === true, refundableCents } }
}

/** What Stripe sent back and what Nectar credited to the customer never pass the invoice together. */
export async function requireRefundable(env: Bindings, quote: Awaited<ReturnType<typeof invoiceRefundQuote>>, refundedAtStripeCents: number): Promise<number> {
  const toBalance = (await one(env, "SELECT COALESCE(SUM(amount_cents),0) AS cents FROM nc_invoice_refunds WHERE invoice_id=? AND destination='balance' AND status='completed'", quote.invoice))!.cents
  const refundableCents = Math.max(0, quote.original.totalCents - Math.max(quote.prior.creditCents, refundedAtStripeCents + toBalance))
  insist(quote.amountCents <= refundableCents, 'exceeds_refundable_amount', 409, { refundableCents, refundedAtStripeCents })
  return refundableCents
}

/** The saved evidence of the one card capture behind a payment: a native
 * collection, a one-time payment link the buyer completed, or an automatic
 * charge, whose proof is kept on its payment. All save the same proof, and a
 * refund re-reads the charge before it moves money. Where Stripe's message
 * recorded the payment first, the settled automatic charge itself is the proof. */
export const cardCapture = (env: Bindings, payment: string, invoice: string) => one(env, `SELECT id,proof_json FROM nc_native_collections WHERE payment_id=?1 AND invoice_id=?2 AND status='collected'
  UNION ALL SELECT id,proof_json FROM nc_payment_link_attempts WHERE payment_id=?1 AND invoice_id=?2 AND status='complete'
  UNION ALL SELECT a.id,CASE WHEN json_extract(p.evidence,'$.kind')='verified_processor_capture' THEN json_object('accountRef',a.account_ref,'customerRef',a.stripe_customer_ref,
    'paymentMethodRef',a.payment_method_ref,'paymentIntentRef',a.payment_intent_ref,'chargeRef',a.charge_ref,'amountCents',a.amount_cents,'currency',lower(p.currency),
    'livemode',json(iif(json_extract(p.evidence,'$.livemode'),'true','false')),'proof','succeeded-payment-intent-and-captured-charge') ELSE p.evidence END FROM nc_automatic_collections a JOIN nc_payments p ON p.id=a.payment_id WHERE a.payment_id=?1 AND a.invoice_id=?2 AND a.status='collected' AND a.method_kind='card'`, payment, invoice)

/** Internal calculation; public callers enforce record authority first. */
export async function invoiceRefundQuote(env: Bindings, input: Input) {
  const invoice = await one(env, `SELECT i.*,${BALANCE_SQL} AS balance_cents FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id WHERE i.id=? AND c.erased_at IS NULL`, input.text('invoice', { max: 100 }))
  insist(invoice, 'invoice_not_found', 404)
  insist(invoice.status === 'issued' && invoice.balance_cents === 0 && invoice.total_cents > 0, 'paid_invoice_required', 409)
  const amountCents = cents(input.text('amount', { max: 20 }))
  const destination = input.text('destination', { max: 10 })
  insist(destination === 'original' || destination === 'balance', 'invalid_refund_destination')
  const allocations = await all(env, 'SELECT a.id,a.payment_id,a.amount_cents,p.method FROM nc_allocations a JOIN nc_payments p ON p.id=a.payment_id WHERE a.invoice_id=? ORDER BY a.id', invoice.id)
  insist(allocations.length === 1 && allocations[0].method === 'card_external' && allocations[0].amount_cents === invoice.total_cents, 'original_card_capture_required', 409)
  const receipt = await cardCapture(env, allocations[0].payment_id, invoice.id)
  const proof = parseJson<Row>(receipt?.proof_json, {})
  insist(proof.proof === 'succeeded-payment-intent-and-captured-charge' && proof.amountCents === invoice.total_cents && proof.currency === invoice.currency.toLowerCase() && typeof proof.livemode === 'boolean', 'verified_card_capture_required', 409)
  // The processor already sent this money back. Credit it first, so no request sends or credits it again.
  const outside = (await uncreditedRefunds(env, invoice.id)).filter(row => !row.blocked)
  insist(!outside.length, 'processor_refund_not_credited', 409, { refundsNotCredited: outside.map(row => ({ refund: row.reference, amountCents: row.amountCents })) })
  const credits = await all(env, 'SELECT id,amount_cents,subtotal_cents,tax_cents,issued_at FROM nc_credit_notes WHERE invoice_id=? ORDER BY issued_at,id', invoice.id)
  // An unattributed credit cannot acquire invented historical tax evidence.
  insist(credits.every(row => Number.isSafeInteger(row.subtotal_cents) && Number.isSafeInteger(row.tax_cents) && row.subtotal_cents + row.tax_cents === row.amount_cents), 'refund_tax_attribution_required', 409)
  const reversedCents = credits.reduce((sum, row) => sum + row.amount_cents, 0)
  const reversedTaxCents = credits.reduce((sum, row) => sum + row.tax_cents, 0)
  insist(amountCents > 0 && amountCents <= invoice.total_cents - reversedCents, 'exceeds_refundable_amount', 409)
  const roundedTax = (BigInt(invoice.tax_cents) * BigInt(reversedCents + amountCents) * 2n + BigInt(invoice.total_cents)) / (2n * BigInt(invoice.total_cents))
  const taxCents = Number(roundedTax) - reversedTaxCents
  insist(taxCents >= 0 && taxCents <= amountCents, 'refund_tax_attribution_required', 409)
  const policy = await creditPolicy(env)
  const basis = await fingerprint({ invoice: invoice.id, source: invoice.source_fingerprint, allocations, credits, receipt: receipt!.id, proof, policyRevision: policy.revision, threshold: policy.two_person_above_cents, amountCents, destination })
  return {
    invoice: invoice.id, customer: invoice.customer_id, source: `/app/invoices/${invoice.id}`,
    basis, mode: modeOf(proof), currency: invoice.currency as string, amountCents, destination,
    original: { totalCents: invoice.total_cents, subtotalCents: invoice.subtotal_cents, taxCents: invoice.tax_cents, payment: allocations[0].payment_id, capture: proof.chargeRef },
    prior: { creditCents: reversedCents, taxCents: reversedTaxCents },
    reversing: { subtotalCents: amountCents - taxCents, taxCents, totalCents: amountCents },
    effects: { owedBeforeCents: 0, owedAfterCents: 0, cashCents: destination === 'original' ? -amountCents : 0, customerBalanceCents: destination === 'balance' ? amountCents : 0, revenueCents: -(amountCents - taxCents) },
    needsSecondApprover: aboveTwoPersonLimit(policy, amountCents, invoice.currency),
    executionAvailable: invoice.tax_cents === 0,
    providerOutcome: 'not-attempted',
    boundary: 'Read-only estimate from issued records. No processor refund, provider tax reversal, customer balance credit, approval or customer message is created.',
  }
}
