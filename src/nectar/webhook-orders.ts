// Paid orders and refunds for a tool that counts them by source, such as an
// advertising tool. They go only to endpoints registered for orders and name
// no customer, invoice or contact: a payment ID, a day, an amount and a label.
import type { Bindings } from '../auth.server'
import { clockInstant } from './clock'
import { all, one, parseJson, stmt, type Row } from './core'
import { testPayments } from './payment-mode'
import { cashRefunds } from './processor-reports'

/** Payments from this long before now are sent, so a new receiver starts with a month it can use. */
export const ORDER_DAYS = 35
const eventOf = (payment: string) => `('order-paid:'||${payment},'order-paid:'||${payment}||':labelled')`
// The link this payment came through, else the link the customer joined with, else what the owner wrote on the customer.
const label = `COALESCE(
  (SELECT a.join_source_json FROM nc_payment_link_attempts a WHERE a.payment_id=p.id AND a.join_source_json IS NOT NULL LIMIT 1),
  (SELECT a.join_source_json FROM nc_payment_link_attempts a WHERE a.customer_id=c.id AND a.status='complete' AND a.join_source_json IS NOT NULL ORDER BY a.completed_at,a.id LIMIT 1),
  (SELECT json_object('source',json_extract(m.metadata_json,'$.utm_source'),'campaign',json_extract(m.metadata_json,'$.utm_campaign'))
    FROM nc_metadata_revisions m WHERE m.kind='customer' AND m.record_id=c.id ORDER BY m.revision DESC LIMIT 1))`
// One buyer is one customer record, or several with the same billing address, as one-time links make them.
const firstPayment = `(SELECT f.id FROM nc_payments f JOIN nc_customers b ON b.id=f.customer_id
  WHERE (b.id=c.id OR (c.billing_email<>'' AND b.erased_at IS NULL AND b.billing_email=c.billing_email COLLATE NOCASE))
    AND f.id NOT IN (SELECT payment_id FROM tests) ORDER BY f.recorded_at,f.rowid LIMIT 1)`
const paidBefore = `(EXISTS(SELECT 1 FROM nc_incumbent_invoices i WHERE i.customer_id=c.id AND i.paid_cents>0)
  OR EXISTS(SELECT 1 FROM nc_incumbent_history i WHERE i.customer_id=c.id AND i.kind='payment' AND i.amount_cents>0))`

const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim().slice(0, 100) : null
function labelOf(json: unknown) {
  const { source, campaign } = parseJson<Row>(json as string | null, {}) ?? {}
  return text(source) ? { source: text(source), ...(text(campaign) ? { campaign: text(campaign) } : {}) } : null
}

/** Record what is new as events. The event IDs are fixed, so a repeated or concurrent run adds nothing. */
export async function observeWebhookOrders(env: Bindings) {
  if (!await one(env, 'SELECT 1 FROM nc_webhook_endpoints WHERE enabled=1 AND orders=1')) return
  const at = clockInstant(env)
  const add = (id: string, customer: string, payment: string, type: string, data: Row) =>
    stmt(env, `INSERT OR IGNORE INTO nc_webhook_events(id,type,customer_id,subject,payload_json,created_at)
      SELECT ?,?,id,?,?,? FROM nc_customers WHERE id=? AND erased_at IS NULL`, id, type, payment, JSON.stringify({ type, data }), at, customer)

  const payments = await all(env, `WITH tests AS (${testPayments}), recent AS (
      SELECT p.id,p.customer_id,p.received_on,p.currency,p.amount_cents,p.recorded_at,${label} AS label,${firstPayment} AS first,${paidBefore} AS paid_before,
        (SELECT max(json_extract(e.payload_json,'$.data.source') IS NOT NULL) FROM nc_webhook_events e WHERE e.id IN ${eventOf('p.id')}) AS sent
      FROM nc_payments p JOIN nc_customers c ON c.id=p.customer_id
      WHERE p.recorded_at>=? AND c.erased_at IS NULL AND p.id NOT IN (SELECT payment_id FROM tests))
    SELECT * FROM recent WHERE sent IS NULL OR (sent=0 AND trim(COALESCE(json_extract(label,'$.source'),''))<>'') ORDER BY recorded_at,id LIMIT 100`, at - ORDER_DAYS * 86400000)
  const events = payments.map(p => add(`order-paid:${p.id}${p.sent === 0 ? ':labelled' : ''}`, p.customer_id, p.id, 'order.paid', {
    orderId: p.id, paidAt: p.received_on, currency: p.currency, amountMinor: p.amount_cents, ...labelOf(p.label),
    ...(p.first !== p.id ? { firstOrderId: p.first } : p.paid_before ? { firstOrderId: `earlier-than:${p.id}` } : {}),
  }))
  if (events.length) await env.DB.batch(events)

  const refunds = await all(env, `SELECT p.id,p.customer_id,p.currency,min(r.total,p.amount_cents) AS total
    FROM (SELECT payment_id,currency,sum(amount) AS total FROM (${cashRefunds}) WHERE consistent AND payment_id IS NOT NULL GROUP BY payment_id,currency) r
    JOIN nc_payments p ON p.id=r.payment_id AND p.currency=r.currency
    WHERE EXISTS(SELECT 1 FROM nc_webhook_events e WHERE e.id IN ${eventOf('p.id')})
      AND NOT EXISTS(SELECT 1 FROM nc_webhook_events e WHERE e.id='order-refunded:'||p.id||':'||min(r.total,p.amount_cents)) LIMIT 100`)
  if (refunds.length) await env.DB.batch(refunds.map(r => add(`order-refunded:${r.id}:${r.total}`, r.customer_id, r.id, 'order.refunded',
    { orderId: r.id, currency: r.currency, refundedMinor: r.total })))
}
