CREATE TABLE nc_tax_nexus_rules (
  id TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK(state GLOB '[A-Z][A-Z]'),
  starts_on TEXT NOT NULL,
  ends_on TEXT NOT NULL CHECK(ends_on >= starts_on),
  sales_threshold_cents INTEGER CHECK(sales_threshold_cents > 0),
  transaction_threshold INTEGER CHECK(transaction_threshold > 0),
  registered INTEGER NOT NULL CHECK(registered IN (0,1)),
  revision TEXT NOT NULL,
  CHECK(sales_threshold_cents IS NOT NULL OR transaction_threshold IS NOT NULL),
  UNIQUE(state,starts_on,ends_on)
);

CREATE TABLE nc_tax_nexus_alerts (
  rule_id TEXT NOT NULL REFERENCES nc_tax_nexus_rules(id),
  milestone INTEGER NOT NULL CHECK(milestone IN (80,100)),
  sales_cents INTEGER NOT NULL,
  transactions INTEGER NOT NULL,
  sales_threshold_cents INTEGER,
  transaction_threshold INTEGER,
  recorded_at INTEGER NOT NULL,
  delivery_status TEXT NOT NULL DEFAULT 'pending' CHECK(delivery_status IN ('pending','sending','accepted','suppressed','failed','rejected','uncertain')),
  PRIMARY KEY(rule_id,milestone)
);

CREATE INDEX nc_tax_nexus_invoice_source ON nc_invoices(tax_destination_state,issue_date)
  WHERE status='issued' AND tax_destination_state IS NOT NULL;

CREATE VIEW nc_tax_nexus_totals AS
SELECT r.*, COALESCE(SUM(i.subtotal_cents) FILTER (WHERE i.currency='USD'),0) AS sales_cents,
  COUNT(i.id) AS transactions, COUNT(*) FILTER (WHERE i.currency<>'USD') AS non_usd_transactions
FROM nc_tax_nexus_rules r LEFT JOIN nc_invoices i
  ON i.tax_destination_state=r.state AND i.status='issued' AND i.issue_date BETWEEN r.starts_on AND r.ends_on
GROUP BY r.id;

-- Evaluate in the issue/configuration transaction, so retries and concurrent issues
-- share a single warning per rule and milestone and retain the figures at crossing.
CREATE TRIGGER nc_tax_nexus_capture AFTER INSERT ON nc_audit
WHEN NEW.action IN ('invoice.issue','tax.nexus.configure')
  AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
BEGIN
  INSERT INTO nc_tax_nexus_alerts(rule_id,milestone,sales_cents,transactions,sales_threshold_cents,transaction_threshold,recorded_at)
  SELECT t.id,m.milestone,t.sales_cents,t.transactions,t.sales_threshold_cents,t.transaction_threshold,NEW.at
  FROM nc_tax_nexus_totals t CROSS JOIN (SELECT 80 AS milestone UNION ALL SELECT 100) m
  WHERE t.registered=0 AND (t.sales_cents >= (t.sales_threshold_cents*m.milestone+99)/100
    OR t.transactions >= (t.transaction_threshold*m.milestone+99)/100)
    AND t.id=IIF(NEW.action='tax.nexus.configure', NEW.subject, (
      SELECT r.id FROM nc_invoices i JOIN nc_tax_nexus_rules r ON r.state=i.tax_destination_state
        AND i.issue_date BETWEEN r.starts_on AND r.ends_on WHERE i.id=NEW.subject AND i.status='issued'
    ))
  ON CONFLICT(rule_id,milestone) DO NOTHING;
END;

CREATE TRIGGER nc_guard_tax_nexus_overlap BEFORE INSERT ON nc_guard
WHEN NEW.ok IS NOT 1 AND NEW.code='tax_nexus_period_overlap'
BEGIN SELECT RAISE(ABORT,'nectar_guard_tax_nexus_period_overlap'); END;
