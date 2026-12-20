import { ledger } from './allocation-ledger'
import { collectionRefunds } from './processor-reports'

// Elect once across native and processor evidence before selecting the
// invoice. A receipt can have several applications on the same invoice.
// Never multiply a refund by joining it to those application rows.
const refunds = `${ledger}, elected AS (${collectionRefunds}), candidates AS (
  SELECT r.*,
    r.consistent AND r.amount>0 AND r.effective_at IS NOT NULL AND r.legacy_other_at IS NULL
    AND EXISTS(SELECT 1 FROM applications a WHERE a.invoice_id=r.invoice_id AND a.payment_id=r.payment_id
      AND a.customer_id=r.customer_id AND a.currency=r.currency)
    AND NOT EXISTS(SELECT 1 FROM nc_cash_refund_evidence e WHERE e.account_ref=r.account_ref AND e.refund_ref=r.refund_ref
      AND (e.invoice_id IS NOT r.invoice_id OR e.payment_id IS NOT r.payment_id)) AS verified
  FROM elected r JOIN accounts c ON c.id=r.customer_id
  WHERE (r.effective_at<=?1 OR r.legacy_other_at<=?1 OR (r.effective_at IS NULL AND r.at<=?1))
    AND (?2 IS NULL OR r.invoice_id=?2 OR (r.invoice_id IS NULL AND r.payment_id IN (SELECT id FROM receipts))
      OR EXISTS(SELECT 1 FROM nc_cash_refund_evidence e WHERE e.account_ref=r.account_ref
        AND e.refund_ref=r.refund_ref AND e.invoice_id=?2))
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (r.native_id,r.processor_id))
), uncertain AS (
  SELECT currency FROM candidates WHERE verified IS NOT 1
  UNION SELECT i.currency FROM nc_processor_objects o JOIN invoices i ON i.id=o.invoice_id AND i.customer_id=o.customer_id
    WHERE o.kind='refund' AND o.observed_at<=?1 AND (o.status IN ('pending','requires_action') OR
      (o.status='succeeded' AND NOT EXISTS(SELECT 1 FROM elected r WHERE r.account_ref=o.account_ref AND r.refund_ref=o.object_ref)))
  UNION SELECT i.currency FROM nc_invoice_refunds r JOIN invoices i ON i.id=r.invoice_id AND i.customer_id=r.customer_id
    WHERE r.destination='original' AND r.status IN ('claimed','uncertain') AND r.claimed_at<=?1
  UNION SELECT i.currency FROM nc_prepaid_refunds r JOIN invoices i ON i.id=r.purchase_invoice_id AND i.customer_id=r.customer_id
    WHERE r.status IN ('claimed','uncertain') AND r.claimed_at<=?1
)`

export const refundTotals = `${refunds}, totals AS (
  SELECT currency,count(*) FILTER (WHERE effective_at>=?4 AND effective_at<?5) AS refunds,
    sum(iif(effective_at>=?4 AND effective_at<?5,amount,0)) AS refunded,sum(amount) AS cumulative
  FROM candidates WHERE verified GROUP BY currency
)
SELECT currency,refunds,refunded,cumulative,currency IN (SELECT currency FROM uncertain) AS incomplete
FROM (SELECT currency FROM totals UNION SELECT currency FROM uncertain) LEFT JOIN totals USING(currency)`

// received_at dates a notice. A success notice may predate the verified
// debit, and no direct notice is required for an attributed payout.
export const invoiceRefundEvidence = `${refunds}
SELECT payment_id,amount,effective_at,date_source,
  (SELECT min(e.received_at) FROM nc_processor_events e
    WHERE e.account_ref=r.account_ref AND e.object_ref=r.refund_ref AND e.status='applied'
      AND e.invoice_id=r.invoice_id AND e.customer_id=r.customer_id
      AND e.event_type IN ('refund.created','refund.updated')) AS notice
FROM candidates r WHERE verified
UNION ALL SELECT NULL,NULL,NULL,NULL,NULL FROM uncertain
ORDER BY effective_at,payment_id,amount LIMIT 101`
