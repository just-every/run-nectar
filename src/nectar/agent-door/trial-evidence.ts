import { collectionRefunds } from '../processor-reports'

// Bind the two local date limits and today's business date. trial_end already
// contains the effective extension. Never join the extension or outcome log.
const cohort = `WITH trials AS (
  SELECT s.id AS subscription_id,s.customer_id,s.trial_end,s.trial_outcome,c.currency
  FROM nc_subscriptions s JOIN nc_customers c ON c.id=s.customer_id
  WHERE s.billing_mode='live' AND c.status='active' AND c.erased_at IS NULL
    AND s.trial_end>=?1 AND s.trial_end<?2 AND s.trial_end<=?3 AND s.start_date<s.trial_end
    AND (s.origin='native' OR s.cutover_start<=s.trial_end)
    AND (s.end_date IS NULL OR s.end_date>=s.trial_end)
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (s.id,c.id))
), invoices AS (
  SELECT t.*,i.id AS invoice_id FROM trials t JOIN nc_invoices i
    ON i.subscription_id=t.subscription_id AND i.customer_id=t.customer_id AND i.currency=t.currency
  WHERE i.invoice_kind='recurring' AND i.status='issued' AND i.issued_at IS NOT NULL
    AND i.total_cents>0 AND i.issue_date BETWEEN t.trial_end AND ?3 AND i.period_end>t.trial_end
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=i.id)
    AND EXISTS(SELECT 1 FROM nc_invoice_lines l WHERE l.invoice_id=i.id AND l.amount_cents>0
      AND l.kind IN ('flat','seat','usage','late_usage','overage','metric_usage','commitment_trueup')
      AND l.period_end>t.trial_end
      AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=l.id))
), applications AS (
  SELECT i.subscription_id,i.invoice_id,i.customer_id,i.currency,a.id AS allocation_id,p.id AS payment_id
  FROM invoices i JOIN nc_allocations a ON a.invoice_id=i.invoice_id
  JOIN nc_payments p ON p.id=a.payment_id AND p.customer_id=i.customer_id AND p.currency=i.currency
  WHERE a.amount_cents>0 AND p.amount_cents>=a.amount_cents AND p.received_on<=?3
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (a.id,p.id))
)`

// A later application alone never establishes a retry. Require the collected
// attempt's payment identity or the native reconfirmation and its allocation.
const payments = `retried AS (
  SELECT a.subscription_id FROM applications a JOIN nc_retry_attempts r
    ON r.payment_id=a.payment_id AND r.invoice_id=a.invoice_id AND r.customer_id=a.customer_id
  WHERE r.outcome='collected' AND r.attempt>1
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=r.collection_id)
  UNION
  SELECT a.subscription_id FROM applications a JOIN nc_native_collections n
    ON n.payment_id=a.payment_id AND n.allocation_id=a.allocation_id
      AND n.invoice_id=a.invoice_id AND n.customer_id=a.customer_id
  JOIN nc_native_reconfirmations r ON r.collection_id=n.id AND r.invoice_id=a.invoice_id AND r.customer_id=a.customer_id
  WHERE n.status='collected' AND r.claimed_at IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (n.id,r.id))
), reversed AS (
  SELECT a.subscription_id FROM applications a JOIN nc_processor_reversals r
    ON r.allocation_id=a.allocation_id AND r.invoice_id=a.invoice_id AND r.customer_id=a.customer_id
  WHERE NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=r.id)
), uncertain AS (
  SELECT i.subscription_id FROM invoices i JOIN nc_native_collections n USING(invoice_id,customer_id)
  WHERE n.status IN ('claimed','uncertain') AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=n.id)
  UNION
  SELECT i.subscription_id FROM invoices i JOIN nc_automatic_collections n USING(invoice_id,customer_id)
  WHERE n.status IN ('claimed','uncertain','pending_settlement')
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=n.id)
  UNION
  SELECT i.subscription_id FROM invoices i JOIN nc_allocations a USING(invoice_id)
  WHERE NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (a.id,a.payment_id))
    AND NOT EXISTS(SELECT 1 FROM applications WHERE allocation_id=a.id)
  UNION
  SELECT t.subscription_id FROM trials t JOIN nc_hierarchy_sources h USING(subscription_id,customer_id)
  JOIN nc_invoices i ON i.id=h.invoice_id JOIN nc_customers c ON c.id=i.customer_id
  WHERE i.status='issued' AND i.total_cents>0 AND i.period_end>t.trial_end AND c.erased_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (i.id,c.id,h.source_invoice_id))
)`

// Elect refund identity across both financial sources before matching it to
// a payment and invoice. Never spread one customer's return across siblings.
const adjustments = `refunds AS (${collectionRefunds}), linked AS (
  SELECT i.subscription_id,r.consistent AND r.effective_at IS NOT NULL AND r.currency=i.currency
    AND r.amount>0 AND r.invoice_id=i.invoice_id AND a.payment_id IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM nc_cash_refund_evidence e WHERE e.account_ref=r.account_ref
      AND e.refund_ref=r.refund_ref AND e.invoice_id<>i.invoice_id) AS verified
  FROM invoices i JOIN refunds r ON r.customer_id=i.customer_id
  LEFT JOIN applications a ON a.invoice_id=i.invoice_id AND a.payment_id=r.payment_id
  WHERE (r.invoice_id=i.invoice_id OR (r.invoice_id IS NULL AND a.payment_id IS NOT NULL))
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (r.native_id,r.processor_id))
), incomplete AS (
  SELECT subscription_id FROM linked WHERE verified IS NOT 1
  UNION
  SELECT i.subscription_id FROM invoices i JOIN nc_processor_objects o USING(invoice_id,customer_id)
  WHERE o.kind='refund' AND (o.status IN ('pending','requires_action') OR
    (o.status='succeeded' AND NOT EXISTS(SELECT 1 FROM refunds r
      WHERE r.account_ref=o.account_ref AND r.refund_ref=o.object_ref)))
  UNION
  SELECT i.subscription_id FROM invoices i JOIN nc_invoice_refunds r USING(invoice_id,customer_id)
  WHERE r.destination='original' AND r.status IN ('claimed','uncertain')
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=r.id)
)`

// Membership tests, never counts of joined rows. Two periods, several
// allocations, repeated attempts or both forms of return still count once.
export const trialCounts = `${cohort}, ${payments}, ${adjustments}, outcomes AS (
  SELECT *,subscription_id IN (SELECT subscription_id FROM applications) AS paid FROM trials
)
SELECT count(*) AS due,
  count(*) FILTER (WHERE trial_outcome='converted') AS converted,
  count(*) FILTER (WHERE trial_outcome='ended_unpaid') AS endedUnpaid,
  count(*) FILTER (WHERE trial_outcome IS NULL) AS unresolved,
  count(*) FILTER (WHERE paid) AS withAppliedPayment,
  count(*) FILTER (WHERE trial_outcome='converted' AND paid) AS convertedWithPayment,
  count(*) FILTER (WHERE trial_outcome='converted' AND NOT paid) AS convertedWithoutPayment,
  count(*) FILTER (WHERE trial_outcome='ended_unpaid' AND paid) AS endedUnpaidWithPayment,
  count(*) FILTER (WHERE trial_outcome IS NULL AND paid) AS unresolvedWithPayment,
  count(*) FILTER (WHERE subscription_id IN (SELECT subscription_id FROM retried)) AS paidOnRetry,
  count(*) FILTER (WHERE subscription_id IN (SELECT subscription_id FROM reversed)) AS withReversal,
  count(*) FILTER (WHERE subscription_id IN (SELECT subscription_id FROM linked WHERE verified)) AS withVerifiedRefund,
  count(*) FILTER (WHERE subscription_id IN (
    SELECT subscription_id FROM reversed UNION SELECT subscription_id FROM linked WHERE verified
  )) AS withAnyReturn,
  count(*) FILTER (WHERE subscription_id IN (SELECT subscription_id FROM uncertain)) AS paymentUncertain,
  count(*) FILTER (WHERE subscription_id IN (SELECT subscription_id FROM incomplete)) AS refundUncertain
FROM outcomes`
