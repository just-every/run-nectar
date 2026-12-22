import { collectionRefunds } from '../processor-reports'

// Bindings throughout: ?1 inclusive start, ?2 exclusive end, ?3 inclusive cutoff, ?4 the one currency counted.
// Unclaimed reservations are context only. A late callback can change the
// outcome at its occurrence time, never the cohort or the money clock.
const stages = `WITH stages AS (
  SELECT d.invoice_id,i.customer_id,d.stage,d.claimed_at,d.collectible_cents,
    CASE
      WHEN d.claimed_at IS NULL AND d.status NOT IN ('pending','awaiting_approval','superseded') THEN 'unknown_date'
      WHEN d.claimed_at IS NULL OR d.claimed_at>?3 THEN 'not_attempted'
      WHEN delivered.occurred_at<=?3 AND bounced.occurred_at<=?3 THEN 'delivered_and_bounced'
      WHEN delivered.occurred_at<=?3 THEN 'delivered'
      WHEN bounced.occurred_at<=?3 THEN 'bounced'
      WHEN d.finished_at<=?3 AND d.status IN ('accepted','rejected','rate_limited','suppressed','failed') THEN d.status
      ELSE 'uncertain'
    END AS outcome
  FROM nc_cadence_deliveries d JOIN nc_invoices i ON i.id=d.invoice_id JOIN nc_customers c ON c.id=i.customer_id
  LEFT JOIN nc_cadence_mail_events delivered ON delivered.delivery_id=d.id AND delivered.event='email.delivered'
  LEFT JOIN nc_cadence_mail_events bounced ON bounced.delivery_id=d.id AND bounced.event='email.bounced'
  WHERE i.status='issued' AND i.currency=?4 AND c.status='active' AND c.erased_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (i.id,c.id,d.id,bounced.task_id))
    AND ((d.claimed_at>=?1 AND d.claimed_at<?2) OR
      ((d.claimed_at IS NULL OR d.claimed_at>?3) AND d.reserved_at>=?1 AND d.reserved_at<?2))
)`

export const stageCounts = `${stages}
  SELECT stage,outcome,count(*) AS count FROM stages GROUP BY stage,outcome ORDER BY stage,outcome`

// One anchor per invoice, then one row per allocation. Never sum a payment's
// face value or join raw stages, allocations, refunds and reversals together.
const applications = `${stages}, ranked AS (
  SELECT *,row_number() OVER (PARTITION BY invoice_id ORDER BY claimed_at,stage) AS position,
    count(*) OVER (PARTITION BY invoice_id) AS attempts FROM stages WHERE claimed_at<=?3
), cohort AS (
  SELECT * FROM ranked WHERE position=1
), allocations AS (
  SELECT c.invoice_id,c.customer_id,c.claimed_at,a.id,a.payment_id,a.amount_cents,a.allocated_at,p.recorded_at
  FROM cohort c JOIN nc_allocations a ON a.invoice_id=c.invoice_id
  JOIN nc_payments p ON p.id=a.payment_id AND p.customer_id=c.customer_id AND p.currency=?4
  WHERE a.allocated_at<=?3 AND p.recorded_at<=?3
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (a.id,p.id))
), applied AS (
  SELECT invoice_id,max(recorded_at<=claimed_at) AS prior,max(recorded_at>claimed_at AND allocated_at>claimed_at) AS fresh,
    sum(allocated_at>claimed_at) AS later_count,
    sum(iif(allocated_at<=claimed_at,amount_cents,0)) AS earlier,
    sum(iif(allocated_at>claimed_at,amount_cents,0)) AS later,
    sum(iif(allocated_at>claimed_at AND recorded_at<=claimed_at,amount_cents,0)) AS from_prior
  FROM allocations GROUP BY invoice_id
), reversed AS (
  SELECT a.invoice_id,count(*) AS reversals,sum(r.amount_cents) AS cents,
    sum(iif(a.recorded_at<=a.claimed_at,r.amount_cents,0)) AS from_prior
  FROM allocations a JOIN nc_processor_reversals r
    ON r.allocation_id=a.id AND r.invoice_id=a.invoice_id AND r.customer_id=a.customer_id
  WHERE r.occurred_at>a.claimed_at AND r.occurred_at<=?3
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=r.id)
  GROUP BY a.invoice_id
)`

// Elect the same account/refund identity and effective date as collections.detail
// before narrowing to invoices. A processor success alone has no cash date.
const refunds = `refunds AS (${collectionRefunds}), intake AS (
  SELECT account_ref,object_ref,min(received_at) AS received FROM nc_processor_events
  WHERE status='applied' AND event_type IN ('refund.created','refund.updated') GROUP BY account_ref,object_ref
), receipts AS (
  SELECT DISTINCT invoice_id,payment_id,recorded_at FROM allocations
), conflicts AS (
  SELECT account_ref,refund_ref FROM nc_cash_refund_evidence
  GROUP BY account_ref,refund_ref HAVING min(invoice_id)<>max(invoice_id)
), candidates AS (
  SELECT c.invoice_id,r.amount,p.recorded_at<=c.claimed_at AS prior,
    CASE
      WHEN r.effective_at IS NULL OR (r.legacy_other_at IS NOT NULL AND
        (r.effective_at>c.claimed_at AND r.effective_at<=?3)<>(r.legacy_other_at>c.claimed_at AND r.legacy_other_at<=?3))
        THEN 'unknown_date'
      WHEN r.effective_at<=c.claimed_at OR r.effective_at>?3 THEN NULL
      WHEN NOT r.consistent OR upper(r.currency)<>?4 OR p.payment_id IS NULL OR r.invoice_id IS NULL
        OR ((r.date_source='processor' OR r.legacy_other_at IS NOT NULL) AND i.received>?3)
        OR x.refund_ref IS NOT NULL
        THEN 'unverified'
      ELSE 'verified'
    END AS evidence
  FROM cohort c JOIN refunds r ON r.customer_id=c.customer_id
    AND (r.invoice_id=c.invoice_id OR (r.invoice_id IS NULL AND r.payment_id IS NOT NULL))
  LEFT JOIN receipts p ON p.invoice_id=c.invoice_id AND p.payment_id=r.payment_id
  LEFT JOIN intake i ON i.account_ref=r.account_ref AND i.object_ref=r.refund_ref
  LEFT JOIN conflicts x ON x.account_ref=r.account_ref AND x.refund_ref=r.refund_ref
  WHERE (r.invoice_id IS NOT NULL OR p.payment_id IS NOT NULL)
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (r.native_id,r.processor_id))
    AND (r.effective_at<=?3 OR r.legacy_other_at<=?3 OR r.at<=?3)
), undated AS (
  SELECT DISTINCT o.invoice_id FROM nc_processor_objects o JOIN cohort c ON c.invoice_id=o.invoice_id AND c.customer_id=o.customer_id
  WHERE o.kind='refund' AND o.status='succeeded' AND o.observed_at<=?3
    AND NOT EXISTS(SELECT 1 FROM refunds r WHERE r.account_ref=o.account_ref AND r.refund_ref=o.object_ref)
), unresolved AS (
  SELECT invoice_id FROM nc_invoice_refunds WHERE destination='original' AND status IN ('claimed','uncertain') AND claimed_at<=?3
  UNION SELECT purchase_invoice_id FROM nc_prepaid_refunds WHERE status IN ('claimed','uncertain') AND claimed_at<=?3
), refunded AS (
  SELECT invoice_id,sum(evidence='verified') AS refunds,
    sum(iif(evidence='verified',amount,0)) AS cents,sum(iif(evidence='verified' AND prior,amount,0)) AS from_prior,
    max(evidence='unknown_date') AS unknown_date,max(evidence='unverified') AS unverified
  FROM candidates GROUP BY invoice_id
)`

export const firstOutcomeTotals = `${applications}, ${refunds}
  SELECT c.outcome,count(*) AS invoices,sum(c.attempts) AS attempts,sum(c.attempts>1) AS multipleStages,
    sum(coalesce(a.prior,0)) AS invoicesWithPriorPayments,sum(coalesce(a.fresh,0)) AS invoicesWithNewPayments,
    count(a.invoice_id) FILTER (WHERE a.later>0) AS invoicesWithLaterApplications,
    count(a.invoice_id) FILTER (WHERE a.later>0 AND a.later<c.collectible_cents) AS appliedBelowRequest,
    sum(coalesce(a.earlier,0)) AS appliedBeforeOrAtCents,sum(coalesce(a.later_count,0)) AS laterApplications,
    sum(coalesce(a.later,0)) AS laterAppliedCents,sum(coalesce(a.from_prior,0)) AS appliedFromPriorPaymentsCents,
    sum(coalesce(f.refunds,0)) AS refunds,sum(coalesce(f.cents,0)) AS refundedCents,
    sum(coalesce(f.from_prior,0)) AS refundedFromPriorPaymentsCents,
    sum(coalesce(r.reversals,0)) AS reversals,sum(coalesce(r.cents,0)) AS reversedCents,
    sum(coalesce(r.from_prior,0)) AS reversedFromPriorPaymentsCents,
    max(coalesce(f.unknown_date,0) OR d.invoice_id IS NOT NULL) AS unknownDate,
    max(coalesce(f.unverified,0) OR d.invoice_id IS NOT NULL OR u.invoice_id IS NOT NULL) AS incomplete
  FROM cohort c LEFT JOIN applied a USING(invoice_id) LEFT JOIN reversed r USING(invoice_id)
  LEFT JOIN refunded f USING(invoice_id) LEFT JOIN undated d USING(invoice_id) LEFT JOIN unresolved u USING(invoice_id)
  GROUP BY c.outcome ORDER BY c.outcome`
