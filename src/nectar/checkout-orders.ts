// A checkout receiver holds the dedicated application credential. Only it can
// attest to a verified, consented handoff, and only on the initial claim.
import type { Bindings } from '../auth.server'
import { can, type Actor } from './actor'
import { all, canonical, commit, fingerprint, guard, insist, parseJson, stmt, type Row } from './core'
import type { Input } from './input'
import { checkoutPurchase, checkoutRefunds, refundedCents } from './checkout-cash'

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
  const rows = await all(env, `WITH purchase AS (
    SELECT a.order_id,a.checkout_attribution_json,a.customer_id,a.invoice_id,a.payment_id,n.account_ref,
      p.amount_cents,p.currency,json_extract(a.proof_json,'$.capturedAt') AS captured_at,
      al.id AS allocation_id,al.allocated_at,al.payment_id=(
        SELECT f.payment_id FROM nc_allocations f JOIN nc_invoices i ON i.id=f.invoice_id
        WHERE i.customer_id=a.customer_id AND i.issued_at IS NOT NULL AND i.total_cents>0
        ORDER BY f.allocated_at,f.payment_id LIMIT 1) AS first_paid
    ${checkoutPurchase} AND ${authority}
  ), ${checkoutRefunds}`, link, attempt, actor.id)
  const order = rows[0]
  insist(order, 'checkout_order_unavailable', 404)
  const refundedMinor = refundedCents(rows)
  insist(refundedMinor !== null, order.incomplete ? 'checkout_refund_incomplete' : 'checkout_refund_conflict', 409)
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
