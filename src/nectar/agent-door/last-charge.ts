import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { all } from '../core'
import { customerProcessorFacts } from '../customer-billing-record'
import { localDate } from '../dates'
import { readPaymentReceipts } from '../payment-receipts'

// A recorded receipt alone can be a check, transfer or manual entry. Require
// verified collection provenance and the matching issued invoice allocation.
export async function lastCharge(env: Bindings, actor: Actor, customer: string, timezone: string) {
  const [receipts, collections, allocations] = await Promise.all([
    readPaymentReceipts(env, actor, customer),
    customerProcessorFacts(env, customer),
    all(env, `SELECT a.payment_id,a.invoice_id,EXISTS(
      SELECT 1 FROM nc_processor_transactions t WHERE t.customer_id=p.customer_id AND t.payment_id=p.id
        AND t.invoice_id=i.id AND t.type IN ('charge','payment') AND t.amount_cents=p.amount_cents
        AND upper(t.currency)=p.currency AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=t.id)
      ) AS verified
      FROM nc_allocations a JOIN nc_payments p ON p.id=a.payment_id
      JOIN nc_invoices i ON i.id=a.invoice_id AND i.customer_id=p.customer_id AND i.currency=p.currency
      WHERE p.customer_id=? AND i.status='issued' AND p.amount_cents>0
      AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (a.id,i.id,p.id))`, customer),
  ])
  const captured = new Map(collections.filter(fact => fact.status === 'collected' && fact.captured)
    .map(fact => [fact.id, fact]))
  const issued = new Set(allocations.map(a => a.payment_id + ':' + a.invoice_id))
  const verified = new Set(allocations.filter(a => a.verified).map(a => a.payment_id))
  const receipt = receipts.sort((a, b) => b.receivedOn.localeCompare(a.receivedOn) || b.sequence - a.sequence)
    .find(r => {
      if (r.erased) return false
      if (verified.has(r.payment)) return true
      return r.provenance.some(source => {
        if (!issued.has(r.payment + ':' + source.invoice)) return false
        if (source.kind !== 'native_card_collection') {
          return ['automatic_invoice_collection', 'payment_link_checkout', 'verified_external_ach'].includes(source.kind)
        }
        const fact = captured.get(source.id)
        return fact && fact.payment === r.payment && fact.invoice === source.invoice &&
          fact.amountCents === r.amountCents && fact.currency.toUpperCase() === r.currency
      })
    })
  if (!receipt) return null

  // An event may confirm a refund already completed in Nectar. Count that
  // cash movement once. A balance credit does not return money.
  const rows = await all(env, `WITH refunds AS (
      SELECT id,invoice_id,refund_ref,amount_cents,completed_at AS at,NULL AS day FROM nc_invoice_refunds
      WHERE customer_id=?1 AND payment_id=?2 AND status='completed' AND destination='original'
      UNION ALL
      SELECT id,purchase_invoice_id,refund_ref,amount_cents,NULL,refunded_on FROM nc_prepaid_refunds
      WHERE customer_id=?1 AND payment_id=?2 AND status='refunded'
    )
    SELECT 'refund' AS kind,amount_cents,at,day FROM refunds r
      WHERE NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (r.id,r.invoice_id))
    UNION ALL
    SELECT 'refund',-t.amount_cents,t.occurred_at,NULL FROM nc_processor_transactions t
      JOIN nc_processor_objects o ON o.account_ref=t.account_ref AND o.object_ref=t.source_ref
      WHERE t.customer_id=?1 AND t.payment_id=?2 AND t.amount_cents<0 AND upper(t.currency)=?3
      AND o.customer_id=t.customer_id AND o.kind='refund' AND o.status='succeeded'
      AND NOT EXISTS(SELECT 1 FROM refunds WHERE refund_ref=t.source_ref)
      AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (t.id,t.invoice_id))
    UNION ALL
    SELECT 'reversal',r.amount_cents,r.occurred_at,NULL FROM nc_processor_reversals r
      JOIN nc_allocations a ON a.id=r.allocation_id AND a.invoice_id=r.invoice_id
      WHERE r.customer_id=?1 AND a.payment_id=?2
      AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (a.id,r.id,r.invoice_id))
    ORDER BY 3,2`, customer, receipt.payment, receipt.currency)
  return { date: receipt.receivedOn, amountCents: receipt.amountCents, currency: receipt.currency,
    adjustments: rows.map(row => ({ kind: row.kind, date: row.day ?? localDate(row.at, timezone), amountCents: row.amount_cents })) }
}
