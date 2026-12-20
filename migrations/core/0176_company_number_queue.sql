-- Keep the installation-local 0173 namespace. A pending row at the final
-- source blocks an older Worker from regenerating an undated copy.
ALTER TABLE nc_company_number_reports ADD COLUMN pending_body TEXT;
CREATE INDEX nc_company_number_pending ON nc_company_number_reports(reported_at)
  WHERE http_status=0 AND pending_body IS NOT NULL;

-- The wire start belongs to an account, but 0173 looks up the first
-- payment ID. A second allocation at the same millisecond can win that
-- tie after the first payment has already been queued or acknowledged.
CREATE VIEW nc_company_paid_starts AS
SELECT account,payment,at,prior_status,prior_at,frozen FROM (
  SELECT i.customer_id AS account,al.payment_id AS payment,al.allocated_at AS at,
    row_number() OVER (customer ORDER BY al.allocated_at,al.payment_id) AS position,
    max(r.http_status) OVER customer AS prior_status,
    min(r.reported_at) OVER customer AS prior_at,
    max(r.pending_body IS NOT NULL) OVER customer AS frozen
  FROM nc_allocations al JOIN nc_invoices i ON i.id=al.invoice_id AND i.issued_at IS NOT NULL
    AND i.total_cents>0 JOIN nc_customers c ON c.id=i.customer_id
  LEFT JOIN nc_company_number_reports r ON r.source='start:'||al.payment_id
  WHERE c.origin<>'import' WINDOW customer AS (PARTITION BY i.customer_id)
) WHERE position=1;

-- 0173 wrote no reservation for a start, payment or native refund. Its
-- INSERT OR IGNORE runs before every managed tick, even after a rollback.
-- Flag those installations for an undated backlog snapshot on upgrade.
ALTER TABLE nc_company_number_start ADD COLUMN legacy_pending INTEGER NOT NULL DEFAULT 1;
CREATE TRIGGER nc_company_number_legacy BEFORE INSERT ON nc_company_number_start
WHEN NEW.legacy_pending=1
BEGIN
  UPDATE nc_company_number_start SET legacy_pending=1 WHERE id=1;
  -- Cover a changed tie winner for the old reader. Keep any frozen
  -- body solely on its original row.
  INSERT OR IGNORE INTO nc_company_number_reports(source,http_status,reported_at)
    SELECT 'start:'||payment,prior_status,prior_at FROM nc_company_paid_starts
    WHERE prior_status IS NOT NULL;
END;
