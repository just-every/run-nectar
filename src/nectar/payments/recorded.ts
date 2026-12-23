// Stripe announces every charge, also one Nectar asked for itself. Its message
// can be handled before Nectar has saved the answer to its own request. One
// charge is one payment: the message waits while Nectar settles, and settling
// takes over a payment the message already recorded.
import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { clockInstant } from '../clock'
import { all, guard, one, type Row } from '../core'
import { collectedPaymentStatements } from '../receivables'

/** Settling takes seconds. After this the message records the money itself, whatever became of the request. */
const SETTLING_MS = 10 * 60_000

/** Whether Nectar asked for this charge and may still be recording it. */
export async function settlingOwnCharge(env: Bindings, charge: Row, intent: Row | null): Promise<boolean> {
  const request = intent?.metadata?.nectar_native_collection_request
  if (typeof request !== 'string' || Math.abs(clockInstant(env) - charge.created * 1000) >= SETTLING_MS) return false
  return !!await one(env, `SELECT 1 FROM nc_native_collections WHERE id=?1 AND status IN ('claimed','uncertain')
    UNION ALL SELECT 1 FROM nc_automatic_collections WHERE id=?1 AND status IN ('claimed','uncertain')
    UNION ALL SELECT 1 FROM nc_prepaid_topup_claims WHERE id=?1 AND status IN ('claimed','uncertain')
    UNION ALL SELECT 1 FROM nc_invoice_partial_payments WHERE id=?1 AND status IN ('claimed','open','uncertain')`, request)
}

interface Capture { customerId: string; invoiceId: string; amountCents: number }
const RECORDED_SQL = `SELECT p.id AS payment_id,a.id AS allocation_id FROM nc_payments p JOIN nc_allocations a ON a.payment_id=p.id
  WHERE p.customer_id=? AND a.invoice_id=? AND p.amount_cents=? AND a.amount_cents=p.amount_cents
    AND NOT EXISTS(SELECT 1 FROM nc_processor_reversals WHERE allocation_id=a.id)`
const capture = (fact: Capture) => [fact.customerId, fact.invoiceId, fact.amountCents]

/** How much of the invoice is already paid by a claim's own charge. A claim that never learned its payment
 * intent takes the only payment of its amount from its account; settling then compares the exact reference. */
export async function recordedCents(env: Bindings, claim: Row): Promise<number> {
  const account = `stripe:${claim.account_ref}:`, fact = { customerId: claim.customer_id, invoiceId: claim.invoice_id, amountCents: claim.amount_cents }
  const found = claim.payment_intent_ref ? await all(env, `${RECORDED_SQL} AND p.reference=?`, ...capture(fact), account + claim.payment_intent_ref)
    : await all(env, `${RECORDED_SQL} AND substr(p.reference,1,length(?))=?`, ...capture(fact), account, account)
  return found.length === 1 ? claim.amount_cents : 0
}

/** The statements that record a captured charge, or that keep the payment already recorded for it. */
export async function settledPaymentStatements(env: Bindings, actor: Actor, fact: Parameters<typeof collectedPaymentStatements>[2]) {
  const recorded = await one<{ payment_id: string; allocation_id: string }>(env, `${RECORDED_SQL} AND p.reference=?`, ...capture(fact), fact.reference)
  if (!recorded) return { ...await collectedPaymentStatements(env, actor, fact), recorded: false }
  return { paymentId: recorded.payment_id, allocationId: recorded.allocation_id, recorded: true, audits: [],
    statements: [guard(env, 'collection_payment_changed', `EXISTS(${RECORDED_SQL} AND p.reference=? AND a.id=?)`, ...capture(fact), fact.reference, recorded.allocation_id)] }
}
