import { BILLING_CURRENCIES } from '../currency-codes'
import { cashRefunds } from '../processor-reports'

// The same receipt and issued-invoice proof as lastCharge. Select payment
// identities before paging, so a second allocation or proof cannot repeat
// a charge. Do not load receipts, card details or provider payloads into JS.
const payments = `WITH applications AS (
  SELECT a.id AS allocation_id,p.id AS payment_id,i.id AS invoice_id,p.amount_cents,p.currency
  FROM nc_payments p JOIN nc_allocations a ON a.payment_id=p.id
  JOIN nc_invoices i ON i.id=a.invoice_id AND i.customer_id=p.customer_id AND i.currency=p.currency
  WHERE p.customer_id=?1 AND i.status='issued' AND a.amount_cents>0 AND p.amount_cents>=a.amount_cents
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (p.id,a.id,i.id))
), proven AS (
  SELECT a.payment_id FROM applications a JOIN nc_processor_transactions t USING(payment_id,invoice_id)
  WHERE t.customer_id=?1 AND t.type IN ('charge','payment') AND t.amount_cents=a.amount_cents
    AND upper(t.currency)=a.currency AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=t.id)
  UNION
  SELECT a.payment_id FROM applications a JOIN nc_native_collections n USING(payment_id,invoice_id,allocation_id)
  WHERE n.customer_id=?1 AND n.status='collected' AND n.amount_cents=a.amount_cents AND upper(n.currency)=a.currency
    AND json_extract(n.proof_json,'$.proof')='succeeded-payment-intent-and-captured-charge'
    AND json_extract(n.proof_json,'$.paymentIntentRef')=n.payment_intent_ref
    AND json_extract(n.proof_json,'$.chargeRef')=n.charge_ref
    AND json_extract(n.proof_json,'$.amountCents')=n.amount_cents
    AND json_extract(n.proof_json,'$.accountRef')=n.account_ref
    AND json_extract(n.proof_json,'$.customerRef')=n.stripe_customer_ref
    AND json_extract(n.proof_json,'$.paymentMethodRef')=n.payment_method_ref
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=n.id)
  UNION
  SELECT a.payment_id FROM applications a JOIN nc_automatic_collections n USING(payment_id,invoice_id,allocation_id)
  WHERE n.customer_id=?1 AND n.status='collected' AND n.amount_cents=a.amount_cents
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=n.id)
  UNION
  SELECT a.payment_id FROM applications a JOIN nc_ach_payment_evidence n USING(payment_id,invoice_id,allocation_id)
  WHERE n.customer_id=?1 AND n.amount_cents=a.amount_cents AND upper(n.currency)=a.currency
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=n.id)
  UNION
  SELECT a.payment_id FROM applications a JOIN nc_payment_link_attributions n USING(payment_id,invoice_id)
  WHERE n.customer_id=?1 AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=n.id)
), charges AS (
  SELECT p.id AS payment_id,p.received_on,r.sequence,p.amount_cents,p.currency
  FROM proven JOIN nc_payment_receipts r USING(payment_id) JOIN nc_payments p ON p.id=r.payment_id
)`

// Elect each cash movement globally, before restricting by account. A
// refund without an exact payment link never falls onto the nearest charge.
// A bank reversal follows its allocation, never a refund or a balance credit.
const returns = `refunds AS (${cashRefunds}), movements AS (
  SELECT 'refund' AS kind,r.amount,r.currency,r.at,r.refunded_on AS day,
    CASE WHEN EXISTS(SELECT 1 FROM applications a WHERE a.payment_id=r.payment_id
      AND a.invoice_id=r.invoice_id AND a.currency=r.currency) THEN r.payment_id END AS payment_id
  FROM refunds r WHERE r.customer_id=?1 AND r.consistent AND r.amount>0
    AND (r.at IS NOT NULL OR r.refunded_on IS NOT NULL)
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (r.native_id,r.processor_id,r.invoice_id,r.payment_id))
    AND NOT EXISTS(SELECT 1 FROM nc_cash_refund_evidence e WHERE e.account_ref=r.account_ref
      AND e.refund_ref=r.refund_ref AND e.invoice_id IS NOT r.invoice_id)
  UNION ALL
  SELECT 'reversal',r.amount_cents,a.currency,r.occurred_at,NULL,a.payment_id
  FROM nc_processor_reversals r JOIN applications a USING(allocation_id,invoice_id)
  WHERE r.customer_id=?1 AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=r.id)
), linked AS (
  SELECT m.kind,m.amount,m.currency,m.at,m.day,c.payment_id
  FROM movements m LEFT JOIN charges c USING(payment_id,currency)
), ledger AS (
  SELECT c.*,count(l.kind) AS adjustments,
    sum(iif(l.kind='refund',l.amount,0)) AS refunded,
    sum(iif(l.kind='reversal',l.amount,0)) AS reversed
  FROM charges c LEFT JOIN linked l USING(payment_id) GROUP BY c.payment_id
)`

export const maxAdjustments = 20

// Bounded details, with counts and money over *all* linked adjustments.
// For exact ties the projected adjustments are identical.
const page = `page AS (
  SELECT * FROM ledger ORDER BY received_on DESC,sequence DESC LIMIT ?2 OFFSET ?3
), details AS (
  SELECT l.*,row_number() OVER (PARTITION BY payment_id ORDER BY at,day,kind,amount) AS position
  FROM linked l JOIN page USING(payment_id)
)`

// These are account totals, repeated unchanged across pages. Keep unlinked
// movements out of the charge net, including returns of unapplied cash.
const totals = `entries AS (
  SELECT currency,1 AS charges,amount_cents AS gross,refunded,reversed,0 AS unlinkedRefunds,0 AS unlinkedReversals,
    adjustments>${maxAdjustments} AS truncated,refunded+reversed>amount_cents AS excess FROM ledger
  UNION ALL
  SELECT currency,0,0,0,0,iif(kind='refund',amount,0),iif(kind='reversal',amount,0),0,0
  FROM linked WHERE payment_id IS NULL
), totals AS (
  SELECT currency,sum(charges) AS chargeCount,sum(gross) AS grossCents,sum(refunded) AS refundedCents,
  sum(reversed) AS reversedCents,sum(unlinkedRefunds) AS unlinkedRefundedCents,
  sum(unlinkedReversals) AS unlinkedReversedCents,max(truncated) AS truncated,max(excess) AS excess
  FROM entries GROUP BY currency ORDER BY currency LIMIT ${BILLING_CURRENCIES.length + 1}
)`

// Unresolved attempts and inconsistent evidence are not zeroes. A mere
// success notice cannot prove cash returned without a matching debit.
// Keep the processor and native checks within D1's compound SELECT limit.
const gaps = `gaps AS (
SELECT EXISTS(
  SELECT 1 FROM nc_native_collections n WHERE n.customer_id=?1 AND
    (n.status IN ('claimed','uncertain') OR (n.status='collected' AND NOT EXISTS(
      SELECT 1 FROM charges WHERE payment_id=n.payment_id)))
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (n.id,n.invoice_id))
  UNION ALL SELECT 1 FROM nc_automatic_collections n WHERE n.customer_id=?1
    AND (n.status IN ('claimed','uncertain','pending_settlement') OR (n.status='collected' AND NOT EXISTS(
      SELECT 1 FROM charges WHERE payment_id=n.payment_id)))
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (n.id,n.invoice_id))
  UNION ALL SELECT 1 FROM nc_processor_transactions t WHERE t.customer_id=?1
    AND t.type IN ('charge','payment') AND t.amount_cents>0
    AND NOT EXISTS(SELECT 1 FROM charges c WHERE c.payment_id=t.payment_id
      AND c.amount_cents=t.amount_cents AND c.currency=upper(t.currency))
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (t.id,t.payment_id,t.invoice_id))
  UNION ALL SELECT 1 FROM nc_processor_objects o WHERE o.customer_id=?1 AND o.kind='charge' AND o.status='succeeded'
    AND NOT EXISTS(SELECT 1 FROM nc_processor_transactions t JOIN charges c USING(payment_id)
      WHERE t.account_ref=o.account_ref AND t.source_ref=o.object_ref AND t.type IN ('charge','payment'))
) AS unknownCharge, EXISTS(
  SELECT 1 FROM nc_processor_objects o WHERE o.customer_id=?1 AND o.kind='refund'
    AND (o.status IN ('pending','requires_action') OR (o.status='succeeded' AND NOT EXISTS(
      SELECT 1 FROM refunds r WHERE r.account_ref=o.account_ref AND r.refund_ref=o.object_ref)))
  UNION ALL SELECT 1 FROM nc_processor_transactions t WHERE t.customer_id=?1 AND t.type='refund'
    AND t.amount_cents<0 AND NOT EXISTS(SELECT 1 FROM nc_processor_refund_debits d WHERE d.id=t.id)
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (t.id,t.payment_id,t.invoice_id))
  UNION ALL SELECT 1 FROM nc_processor_reversals r WHERE r.customer_id=?1
    AND NOT EXISTS(SELECT 1 FROM applications a WHERE a.allocation_id=r.allocation_id AND a.invoice_id=r.invoice_id)
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (r.id,r.allocation_id,r.invoice_id))
) OR EXISTS(
  SELECT 1 FROM nc_invoice_refunds r WHERE r.customer_id=?1 AND r.destination='original'
    AND r.status IN ('claimed','uncertain') AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=r.id)
  UNION ALL SELECT 1 FROM nc_prepaid_refunds r WHERE r.customer_id=?1 AND r.status IN ('claimed','uncertain')
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=r.id)
  UNION ALL SELECT 1 FROM nc_processor_cash_returns r WHERE r.customer_id=?1
    AND r.status IN ('claimed','uncertain','requires_action','pending')
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=r.id)
  UNION ALL SELECT 1 FROM nc_cash_refund_evidence e LEFT JOIN refunds r USING(account_ref,refund_ref)
    WHERE e.customer_id=?1 AND (r.consistent IS NOT 1 OR r.amount<=0 OR e.invoice_id IS NOT r.invoice_id
      OR (r.at IS NULL AND r.refunded_on IS NULL))
) AS unknownReturn
)`

// Read detail, totals and uncertainty from one SQLite snapshot. Preserve the
// coverage row even for an empty account or a currency with only returns.
export const chargeHistorySql = `${payments}, ${returns}, ${page}, ${totals}, ${gaps}
SELECT g.*,t.*,p.sequence,p.received_on,p.amount_cents,p.adjustments,p.refunded,p.reversed,
  d.kind,d.amount,d.at,d.day
FROM gaps g LEFT JOIN totals t ON true LEFT JOIN page p ON p.currency=t.currency
LEFT JOIN details d ON d.payment_id=p.payment_id AND d.position<=${maxAdjustments}
ORDER BY p.received_on DESC,p.sequence DESC,d.position`
