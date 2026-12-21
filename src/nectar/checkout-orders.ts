// A checkout receiver holds the dedicated application credential. Only it can
// attest to a verified, consented handoff, and only on the initial claim.
import type { Bindings } from '../auth.server'
import { can, type Actor } from './actor'
import { all, canonical, commit, fingerprint, guard, insist, parseJson, stmt, type Row } from './core'
import type { Input } from './input'
import { cashRefunds } from './processor-reports'

function requireCheckout(actor: Actor | null): asserts actor is Actor {
  insist(actor?.kind === 'agent' && can(actor, 'checkout.source'), 'forbidden', 403)
}

const authority = "EXISTS(SELECT 1 FROM nc_agent_keys WHERE id=? AND scopes='checkout' AND revoked_at IS NULL)"
export const checkoutGuard = (env: Bindings, actor: Actor) => guard(env, 'authority', authority, actor.id)

function attribution(value: Row | null) {
  const opaque = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id)
  if (!value || value.consent !== true || !opaque(value.releaseId) ||
      (value.clickId !== undefined && !opaque(value.clickId)) ||
      Object.keys(value).some(key => !['consent','releaseId','clickId'].includes(key))) return null
  return { releaseId: value.releaseId, ...(value.clickId ? { clickId: value.clickId } : {}) }
}

export function checkoutAttribution(actor: Actor | null, input: Input, oneTime: boolean) {
  if (!input.has('attribution')) return null
  requireCheckout(actor)
  const ids = attribution(input.json('attribution') as Row)
  insist(oneTime && ids, 'invalid_checkout_attribution')
  return canonical({ consent: true, ...ids })
}

export async function withdrawCheckoutAttribution(env: Bindings, actor: Actor, input: Input) {
  requireCheckout(actor)
  input.only(['link','attempt'])
  const link = input.text('link'), attempt = input.text('attempt')
  await commit(env, [
    checkoutGuard(env, actor),
    guard(env, 'payment_link_state_changed', 'EXISTS(SELECT 1 FROM nc_payment_link_attempts WHERE id=? AND link_id=?)', attempt, link),
    stmt(env, 'UPDATE nc_payment_link_attempts SET checkout_attribution_json=NULL WHERE id=? AND link_id=?', attempt, link),
  ], { actor: `agent:${actor.id}`, action: 'checkout.withdraw', subject: attempt })
  return { withdrawn: true }
}

// One snapshot, including live authority and erasure. Use the same first
// allocation and tie break as Business, and elect refunds globally before
// restricting to this payment. No lookup by email, customer or latest charge.
export async function checkoutOrder(env: Bindings, actor: Actor, path: string) {
  requireCheckout(actor)
  const [link, attempt] = path.split('/')
  // Capture can precede the native customer and payment. Only durable proof
  // for the saved pair can signal a hold, even during a concurrent finish.
  const rows = await all(env, `WITH capture AS (
    SELECT a.* FROM nc_payment_link_attempts a
    WHERE a.link_id=? AND a.id=? AND a.subscription_id IS NULL AND ${authority}
      AND json_extract(a.consent_json,'$.kind')='one_time'
      AND json_extract(a.proof_json,'$.livemode')=0
      AND json_extract(a.proof_json,'$.proof')='succeeded-payment-intent-and-captured-charge'
      AND json_extract(a.proof_json,'$.chargeRef')=a.charge_ref
      AND json_extract(a.proof_json,'$.paymentIntentRef')=a.payment_intent_ref
      AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN(a.id,a.customer_id,a.invoice_id,a.payment_id))
  ), held AS (
    SELECT a.id FROM capture a JOIN nc_payment_links l ON l.id=a.link_id
    WHERE a.order_id IS NULL AND a.completed_at IS NULL
      AND json_extract(a.consent_json,'$.basis')=l.basis_hash AND json_extract(l.terms_json,'$.kind')='one_time'
      AND json_extract(a.proof_json,'$.accountRef')=l.account_ref
      AND json_extract(a.proof_json,'$.customerRef')=a.customer_ref
      AND json_extract(a.proof_json,'$.amountCents')=json_extract(l.terms_json,'$.totalCents')
      AND upper(json_extract(a.proof_json,'$.currency'))='USD' AND json_extract(a.proof_json,'$.capturedAt')>0
      AND ((a.status='captured' AND a.customer_id IS NULL AND a.payment_id IS NULL)
        OR (a.status='recording_invoice' AND EXISTS(
          SELECT 1 FROM nc_payment_link_attributions n
          JOIN nc_customers c ON c.id=n.customer_id AND c.origin='native' AND c.status='active' AND c.erased_at IS NULL
          JOIN nc_payments p ON p.id=n.payment_id AND p.customer_id=c.id AND p.method='card_external'
          WHERE n.id=a.id AND n.link_id=a.link_id AND n.status='captured' AND n.consent_hash=a.consent_hash
            AND n.customer_id=a.customer_id AND n.payment_id=a.payment_id AND n.account_ref=l.account_ref
            AND n.charge_ref=a.charge_ref AND n.payment_intent_ref=a.payment_intent_ref
            AND p.amount_cents=json_extract(a.proof_json,'$.amountCents') AND p.currency='USD')))
  ), purchase AS (
    SELECT a.order_id,a.checkout_attribution_json,a.customer_id,a.invoice_id,a.payment_id,n.account_ref,
      p.amount_cents,p.currency,json_extract(a.proof_json,'$.capturedAt') AS captured_at,
      al.id AS allocation_id,al.allocated_at,al.payment_id=(
        SELECT f.payment_id FROM nc_allocations f JOIN nc_invoices i ON i.id=f.invoice_id
        WHERE i.customer_id=a.customer_id AND i.issued_at IS NOT NULL AND i.total_cents>0
        ORDER BY f.allocated_at,f.payment_id LIMIT 1) AS first_paid
    FROM capture a
    JOIN nc_payment_link_attributions n ON n.id=a.id AND n.link_id=a.link_id AND n.customer_id=a.customer_id
      AND n.invoice_id=a.invoice_id AND n.payment_id=a.payment_id AND n.status='complete'
      AND n.charge_ref=a.charge_ref AND n.payment_intent_ref=a.payment_intent_ref AND n.consent_hash=a.consent_hash
    JOIN nc_customers c ON c.id=a.customer_id AND c.origin='native' AND c.erased_at IS NULL
    JOIN nc_invoices i ON i.id=a.invoice_id AND i.customer_id=c.id AND i.status='issued' AND i.issued_at IS NOT NULL
    JOIN nc_payments p ON p.id=a.payment_id AND p.customer_id=c.id AND p.amount_cents=i.total_cents AND p.currency=i.currency
    JOIN nc_allocations al ON al.payment_id=p.id AND al.invoice_id=i.id AND al.amount_cents=p.amount_cents
    WHERE a.status='complete' AND a.order_id IS NOT NULL AND p.method='card_external'
      AND json_extract(a.proof_json,'$.amountCents')=p.amount_cents AND upper(json_extract(a.proof_json,'$.currency'))=p.currency
      AND json_extract(a.proof_json,'$.accountRef')=n.account_ref
      AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=al.id)
  ), refunds AS (${cashRefunds})
  SELECT h.id IS NOT NULL AS reconcile,p.*,EXISTS(
    SELECT 1 FROM nc_processor_objects o WHERE o.kind='refund' AND o.status='succeeded'
      AND o.account_ref=p.account_ref AND o.invoice_id=p.invoice_id AND o.customer_id=p.customer_id
      AND NOT EXISTS(SELECT 1 FROM refunds f WHERE f.account_ref=o.account_ref AND f.refund_ref=o.object_ref
        AND f.payment_id=p.payment_id AND f.amount=o.amount_cents AND f.currency=upper(o.currency))
  ) AS incomplete,r.amount,r.consistent AND r.account_ref=p.account_ref AND r.currency=p.currency
    AND r.customer_id=p.customer_id AND r.invoice_id=p.invoice_id
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN(r.native_id,r.processor_id)) AS valid
  FROM capture a LEFT JOIN held h ON h.id=a.id
  LEFT JOIN purchase p ON p.payment_id=a.payment_id LEFT JOIN refunds r ON r.payment_id=p.payment_id`, link, attempt, actor.id)
  const order = rows[0]
  insist(!order?.reconcile, 'checkout_reconciliation_required', 409)
  insist(order?.order_id != null, 'checkout_order_unavailable', 404)
  insist(!order.incomplete, 'checkout_refund_incomplete', 409)
  let refundedMinor = 0
  for (const row of rows) {
    if (row.amount === null) continue
    insist(row.valid && Number.isSafeInteger(row.amount) && row.amount > 0, 'checkout_refund_conflict', 409)
    refundedMinor += row.amount
  }
  insist(Number.isSafeInteger(order.amount_cents) && order.amount_cents > 0 && refundedMinor <= order.amount_cents,
    'checkout_refund_conflict', 409)
  insist(Number.isSafeInteger(order.captured_at) && order.captured_at > 0 &&
    Number.isSafeInteger(order.allocated_at) && order.allocated_at >= order.captured_at,
    'checkout_time_conflict', 409)
  return {
    orderId: order.order_id, purchasedAt: new Date(order.captured_at).toISOString(),
    currency: order.currency, amountMinor: order.amount_cents, refundedMinor,
    paidStart: order.first_paid ? {
      eventId: await fingerprint({ kind: 'paid_start', allocation: order.allocation_id }),
      occurredAt: new Date(order.allocated_at).toISOString(),
    } : null,
    attribution: attribution(parseJson(order.checkout_attribution_json, null)),
  }
}
