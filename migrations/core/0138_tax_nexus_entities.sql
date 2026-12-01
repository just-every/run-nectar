DROP TRIGGER nc_tax_nexus_capture;
DROP VIEW nc_tax_nexus_totals;
DROP INDEX nc_tax_nexus_invoice_source;

ALTER TABLE nc_tax_nexus_rules RENAME TO nc_tax_nexus_rules_previous;
ALTER TABLE nc_tax_nexus_alerts RENAME TO nc_tax_nexus_alerts_previous;

CREATE TABLE nc_tax_nexus_rules (
  id TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK(state GLOB '[A-Z][A-Z]'),
  starts_on TEXT NOT NULL,
  ends_on TEXT NOT NULL CHECK(ends_on >= starts_on),
  sales_threshold_cents INTEGER CHECK(sales_threshold_cents > 0),
  transaction_threshold INTEGER CHECK(transaction_threshold > 0),
  registered INTEGER NOT NULL CHECK(registered IN (0,1)),
  revision TEXT NOT NULL,
  billing_entity_id TEXT REFERENCES nc_billing_entities(id),
  CHECK(sales_threshold_cents IS NOT NULL OR transaction_threshold IS NOT NULL)
);

CREATE UNIQUE INDEX nc_tax_nexus_period ON nc_tax_nexus_rules(COALESCE(billing_entity_id,''),state,starts_on,ends_on);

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

-- Preserve existing rule identities and warning evidence. Rules created before
-- entity selection belong to the installation's default billing business.
INSERT INTO nc_tax_nexus_rules(id,state,starts_on,ends_on,sales_threshold_cents,transaction_threshold,registered,revision)
SELECT id,state,starts_on,ends_on,sales_threshold_cents,transaction_threshold,registered,revision FROM nc_tax_nexus_rules_previous;
INSERT INTO nc_tax_nexus_alerts(rule_id,milestone,sales_cents,transactions,sales_threshold_cents,transaction_threshold,recorded_at,delivery_status)
SELECT rule_id,milestone,sales_cents,transactions,sales_threshold_cents,transaction_threshold,recorded_at,delivery_status FROM nc_tax_nexus_alerts_previous;
DROP TABLE nc_tax_nexus_alerts_previous;
DROP TABLE nc_tax_nexus_rules_previous;

CREATE INDEX nc_tax_nexus_invoice_source ON nc_invoices(billing_entity_id,tax_destination_state,issue_date)
  WHERE status='issued' AND tax_destination_state IS NOT NULL;

CREATE VIEW nc_tax_nexus_totals AS
SELECT r.*, COALESCE(SUM(i.subtotal_cents) FILTER (WHERE i.currency='USD'),0) AS sales_cents,
  COUNT(i.id) AS transactions, COUNT(*) FILTER (WHERE i.currency<>'USD') AS non_usd_transactions
FROM nc_tax_nexus_rules r LEFT JOIN nc_invoices i ON i.billing_entity_id IS r.billing_entity_id
  AND i.tax_destination_state=r.state AND i.status='issued' AND i.issue_date BETWEEN r.starts_on AND r.ends_on
GROUP BY r.id;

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
      SELECT r.id FROM nc_invoices i JOIN nc_tax_nexus_rules r ON r.billing_entity_id IS i.billing_entity_id
        AND r.state=i.tax_destination_state AND i.issue_date BETWEEN r.starts_on AND r.ends_on
      WHERE i.id=NEW.subject AND i.status='issued'
    ))
  ON CONFLICT(rule_id,milestone) DO NOTHING;
END;
