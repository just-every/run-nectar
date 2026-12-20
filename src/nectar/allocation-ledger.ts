// ?1 inclusive effective cutoff, ?2 optional invoice, ?3 local issue day limit.
// Reread the currently visible ledger. The document date and the timestamp at
// which it was issued are separate facts. Neither dates a payment application.
// Validate all uses of each receipt before limiting applications to one
// invoice. Sibling applications affect first use and the unapplied balance.
export const ledger = `WITH accounts AS (
  SELECT id,currency FROM nc_customers c WHERE status='active' AND erased_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=c.id)
), issued AS (
  SELECT i.id,i.customer_id,i.currency,i.issue_date,i.due_date,i.issued_at,i.total_cents
  FROM nc_invoices i JOIN accounts c ON c.id=i.customer_id AND c.currency=i.currency
  WHERE i.status='issued' AND i.issued_at IS NOT NULL AND i.issue_date<=?3
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=i.id)
), invoices AS (
  SELECT * FROM issued WHERE ?2 IS NULL OR id=?2
), receipts AS (
  SELECT p.id,p.customer_id,p.currency,p.amount_cents,p.received_on,p.recorded_at
  FROM nc_payments p JOIN accounts c ON c.id=p.customer_id AND c.currency=p.currency
  WHERE p.recorded_at<=?1 AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=p.id)
    AND (?2 IS NULL OR p.id IN (SELECT payment_id FROM nc_allocations WHERE invoice_id=?2 AND allocated_at<=?1))
), linked AS (
  SELECT a.id,a.invoice_id,a.payment_id,a.allocated_at,a.amount_cents,p.currency,p.customer_id,p.recorded_at,p.received_on
  FROM issued i JOIN nc_allocations a ON a.invoice_id=i.id
  JOIN receipts p ON p.id=a.payment_id AND p.customer_id=i.customer_id AND p.currency=i.currency
  WHERE a.allocated_at BETWEEN p.recorded_at AND ?1 AND a.amount_cents BETWEEN 1 AND p.amount_cents
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=a.id)
), applications AS (
  SELECT * FROM linked WHERE ?2 IS NULL OR invoice_id=?2
), reversals AS (
  SELECT r.*,a.currency,a.allocated_at FROM nc_processor_reversals r JOIN applications a
    ON a.id=r.allocation_id AND a.invoice_id=r.invoice_id AND a.customer_id=r.customer_id
  WHERE r.occurred_at BETWEEN a.allocated_at AND ?1 AND r.amount_cents BETWEEN 1 AND a.amount_cents
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=r.id)
), reversed AS (
  SELECT allocation_id,sum(amount_cents) AS cents FROM reversals GROUP BY allocation_id
), applied AS (
  SELECT a.*,coalesce(r.cents,0) AS reversed FROM applications a LEFT JOIN reversed r ON r.allocation_id=a.id
), returned AS (
  SELECT b.id,b.payment_id,b.amount_cents,b.created_at,p.currency FROM nc_balance_entries b
  JOIN receipts p ON p.id=b.payment_id AND p.customer_id=b.customer_id
  WHERE b.kind='return' AND b.created_at BETWEEN p.recorded_at AND ?1
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=b.id)
), cash AS (
  SELECT p.*,a.first_at,coalesce(a.cents,0) AS applied,coalesce(r.cents,0) AS returned
  FROM receipts p LEFT JOIN (
    SELECT payment_id,min(allocated_at) AS first_at,sum(amount_cents) AS cents
    FROM linked GROUP BY payment_id
  ) a ON a.payment_id=p.id LEFT JOIN (
    SELECT payment_id,sum(amount_cents) AS cents FROM returned GROUP BY payment_id
  ) r ON r.payment_id=p.id
)`

// Dated counterparts of BALANCE_SQL. Cash balance applications already
// have allocations. A cash refund alone has no entry on the debt side.
export const balances = `${ledger}, offsets AS (
  SELECT invoice_id,coalesce(applied_cents,amount_cents) AS cents FROM nc_credit_notes WHERE issued_at<=?1
  UNION ALL SELECT invoice_id,amount_cents FROM nc_usage_credit_applications WHERE applied_at<=?1
  UNION ALL SELECT invoice_id,amount_cents FROM nc_balance_entries
    WHERE kind='application' AND grant_id IS NOT NULL AND created_at<=?1
  UNION ALL SELECT invoice_id,amount_cents FROM nc_write_offs WHERE status='executed' AND approved_at<=?1
  UNION ALL SELECT invoice_id,-amount_cents FROM nc_write_off_recoveries WHERE recorded_at<=?1
), debt AS (
  SELECT i.*,coalesce(a.gross,0) AS gross,coalesce(a.reversed,0) AS reversed,coalesce(o.cents,0) AS offsets
  FROM invoices i LEFT JOIN (
    SELECT invoice_id,sum(amount_cents) AS gross,sum(reversed) AS reversed FROM applied GROUP BY invoice_id
  ) a ON a.invoice_id=i.id LEFT JOIN (
    SELECT invoice_id,sum(cents) AS cents FROM offsets GROUP BY invoice_id
  ) o ON o.invoice_id=i.id
), balances AS (
  SELECT *,gross-reversed AS allocated,total_cents-offsets-gross+reversed AS due FROM debt
)`

// Check from the raw sides too. An inner join alone would turn a missing
// payment or a reversal attached to the wrong invoice into a convincing zero.
export const integrity = `${balances}
SELECT EXISTS(
  SELECT 1 FROM nc_allocations a
  WHERE a.allocated_at<=?1
    AND (a.invoice_id IN (SELECT id FROM invoices) OR a.payment_id IN (SELECT id FROM receipts))
    AND NOT EXISTS(SELECT 1 FROM linked WHERE id=a.id)
  UNION ALL SELECT 1 FROM nc_balance_entries b WHERE b.kind='return' AND b.created_at<=?1
    AND b.payment_id IN (SELECT id FROM receipts) AND NOT EXISTS(SELECT 1 FROM returned WHERE id=b.id)
  UNION ALL SELECT 1 FROM nc_processor_reversals r WHERE r.occurred_at<=?1
    AND (r.invoice_id IN (SELECT id FROM invoices) OR r.allocation_id IN (SELECT id FROM applications))
    AND NOT EXISTS(SELECT 1 FROM reversals WHERE id=r.id)
) OR EXISTS(SELECT 1 FROM applied WHERE reversed>amount_cents)
  OR EXISTS(SELECT 1 FROM balances WHERE due<0 OR allocated<0 OR offsets<0)
  OR EXISTS(SELECT 1 FROM cash WHERE amount_cents<applied+returned) AS broken`

// Aggregate before crossing record families. Each payment contributes its
// face value at most once, even with tied applications on several invoices.
// ?4 inclusive window start, ?5 exclusive end.
export const activity = `${balances}, currencies AS (
  SELECT currency FROM invoices UNION SELECT currency FROM receipts
), payments AS (
  SELECT currency,sum(amount_cents) AS recorded,sum(returned) AS returned,
    sum(amount_cents-applied-returned) AS unapplied,
    sum(iif(recorded_at>=?4 AND recorded_at<?5,amount_cents,0)) AS newCash,
    sum(iif(first_at>=?4 AND first_at<?5,amount_cents,0)) AS firstCash,
    count(*) FILTER (WHERE first_at>=?4 AND first_at<?5) AS firstPayments
  FROM cash GROUP BY currency
), movements AS (
  SELECT currency,count(*) AS applications,sum(amount_cents) AS applied,
    sum(iif(recorded_at<?4,amount_cents,0)) AS older,sum(reversed) AS laterReversed
  FROM applied WHERE allocated_at>=?4 AND allocated_at<?5 GROUP BY currency
), losses AS (
  SELECT currency,count(*) AS reversals,sum(amount_cents) AS lost,
    sum(iif(allocated_at<?4,amount_cents,0)) AS earlier
  FROM reversals WHERE occurred_at>=?4 AND occurred_at<?5 GROUP BY currency
), positions AS (
  SELECT currency,sum(gross) AS gross,sum(reversed) AS reversed,sum(allocated) AS allocated,
    count(*) FILTER (WHERE allocated>0) AS invoicesAllocated,
    count(DISTINCT customer_id) FILTER (WHERE allocated>0) AS accountsAllocated,
    sum(min(reversed,due)) AS reopened,count(*) FILTER (WHERE reversed>0 AND due>0) AS invoicesReopened
  FROM balances GROUP BY currency
)
SELECT * FROM currencies LEFT JOIN payments USING(currency) LEFT JOIN movements USING(currency)
  LEFT JOIN losses USING(currency) LEFT JOIN positions USING(currency)
  LEFT JOIN (SELECT currency,sum(amount_cents) AS cashBack FROM returned
    WHERE created_at>=?4 AND created_at<?5 GROUP BY currency) USING(currency)
ORDER BY currency`
