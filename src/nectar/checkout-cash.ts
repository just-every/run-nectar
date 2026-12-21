// Both checkout projections require the same native allocation and verified
// payment. Each caller adds its own authority and selects only its fields.
import type { Row } from './core'
import { cashRefunds } from './processor-reports'

export const checkoutPurchase = `
    FROM nc_payment_link_attempts a
    JOIN nc_payment_link_attributions n ON n.id=a.id AND n.link_id=a.link_id AND n.customer_id=a.customer_id
      AND n.invoice_id=a.invoice_id AND n.payment_id=a.payment_id AND n.status='complete'
      AND n.charge_ref=a.charge_ref AND n.payment_intent_ref=a.payment_intent_ref AND n.consent_hash=a.consent_hash
    JOIN nc_customers c ON c.id=a.customer_id AND c.origin='native' AND c.erased_at IS NULL
    JOIN nc_invoices i ON i.id=a.invoice_id AND i.customer_id=c.id AND i.status='issued' AND i.issued_at IS NOT NULL
    JOIN nc_payments p ON p.id=a.payment_id AND p.customer_id=c.id AND p.amount_cents=i.total_cents AND p.currency=i.currency
    JOIN nc_allocations al ON al.payment_id=p.id AND al.invoice_id=i.id AND al.amount_cents=p.amount_cents
    WHERE a.link_id=? AND a.id=? AND a.status='complete' AND a.order_id IS NOT NULL AND a.subscription_id IS NULL
      AND json_extract(a.consent_json,'$.kind')='one_time'
      AND p.method='card_external' AND json_extract(a.proof_json,'$.livemode')=0
      AND json_extract(a.proof_json,'$.proof')='succeeded-payment-intent-and-captured-charge'
      AND json_extract(a.proof_json,'$.amountCents')=p.amount_cents AND upper(json_extract(a.proof_json,'$.currency'))=p.currency
      AND json_extract(a.proof_json,'$.accountRef')=n.account_ref AND json_extract(a.proof_json,'$.chargeRef')=n.charge_ref
      AND json_extract(a.proof_json,'$.paymentIntentRef')=n.payment_intent_ref
      AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN(a.id,c.id,i.id,p.id,al.id))`

export const checkoutRefunds = `refunds AS (${cashRefunds})
  SELECT p.*,EXISTS(
    SELECT 1 FROM nc_processor_objects o WHERE o.kind='refund' AND o.status='succeeded'
      AND o.account_ref=p.account_ref AND o.invoice_id=p.invoice_id AND o.customer_id=p.customer_id
      AND NOT EXISTS(SELECT 1 FROM refunds f WHERE f.account_ref=o.account_ref AND f.refund_ref=o.object_ref
        AND f.payment_id=p.payment_id AND f.amount=o.amount_cents AND f.currency=upper(o.currency))
  ) AS incomplete,r.amount,r.consistent AND r.account_ref=p.account_ref AND r.currency=p.currency
    AND r.customer_id=p.customer_id AND r.invoice_id=p.invoice_id
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN(r.native_id,r.processor_id)) AS valid
  FROM purchase p LEFT JOIN refunds r ON r.payment_id=p.payment_id`

export function refundedCents(rows: Row[]) {
  const order = rows[0]
  if (order.incomplete) return null
  let refundedMinor = 0
  for (const row of rows) {
    if (row.amount === null) continue
    if (!row.valid || !Number.isSafeInteger(row.amount) || row.amount <= 0) return null
    refundedMinor += row.amount
  }
  if (!Number.isSafeInteger(order.amount_cents) || order.amount_cents <= 0 || refundedMinor > order.amount_cents) return null
  return refundedMinor
}
