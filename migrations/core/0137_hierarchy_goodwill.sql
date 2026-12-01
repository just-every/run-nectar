-- A division's invoice receipt and the parent's grant debit have separate
-- custody. The shared key carries no customer, invoice or grant information.
CREATE TABLE nc_hierarchy_goodwill_receipts(
 id TEXT PRIMARY KEY,
 customer_id TEXT NOT NULL REFERENCES nc_customers(id),
 invoice_id TEXT NOT NULL REFERENCES nc_invoices(id),
 amount_cents INTEGER NOT NULL CHECK(typeof(amount_cents)='integer' AND amount_cents>0),
 prepared_by_id TEXT NOT NULL REFERENCES nc_members(id),
 prepared_at INTEGER NOT NULL,
 parent_id TEXT REFERENCES nc_customers(id),
 source_grant_id TEXT REFERENCES nc_balance_entries(id),
 basis_hash TEXT,
 approved_by_id TEXT REFERENCES nc_members(id),
 approved_at INTEGER,
 CHECK((approved_at IS NULL AND approved_by_id IS NULL AND parent_id IS NOT NULL AND source_grant_id IS NOT NULL AND basis_hash IS NOT NULL)
    OR (approved_at IS NOT NULL AND approved_by_id IS NOT NULL AND parent_id IS NULL AND source_grant_id IS NULL AND basis_hash IS NULL))
);
CREATE INDEX nc_hierarchy_goodwill_receipts_invoice ON nc_hierarchy_goodwill_receipts(invoice_id,approved_at);
CREATE TABLE nc_hierarchy_goodwill_debits(
 id TEXT PRIMARY KEY,
 customer_id TEXT NOT NULL REFERENCES nc_customers(id),
 grant_id TEXT NOT NULL REFERENCES nc_balance_entries(id),
 application_id TEXT NOT NULL UNIQUE,
 amount_cents INTEGER NOT NULL CHECK(typeof(amount_cents)='integer' AND amount_cents>0),
 created_by TEXT NOT NULL,
 created_at INTEGER NOT NULL
);
CREATE INDEX nc_hierarchy_goodwill_debits_grant ON nc_hierarchy_goodwill_debits(grant_id);

CREATE TRIGGER nc_hierarchy_goodwill_receipts_update BEFORE UPDATE ON nc_hierarchy_goodwill_receipts
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
 AND (OLD.approved_at IS NOT NULL OR NEW.approved_at IS NULL OR OLD.id IS NOT NEW.id OR OLD.customer_id IS NOT NEW.customer_id
      OR OLD.invoice_id IS NOT NEW.invoice_id OR OLD.amount_cents IS NOT NEW.amount_cents
      OR OLD.prepared_by_id IS NOT NEW.prepared_by_id OR OLD.prepared_at IS NOT NEW.prepared_at)
BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_hierarchy_goodwill_receipts_delete BEFORE DELETE ON nc_hierarchy_goodwill_receipts
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_hierarchy_goodwill_debits_update BEFORE UPDATE ON nc_hierarchy_goodwill_debits
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_hierarchy_goodwill_debits_delete BEFORE DELETE ON nc_hierarchy_goodwill_debits
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;

-- All goodwill spending paths draw from the same grant remainder.
CREATE VIEW nc_goodwill_grant_balances AS
 SELECT g.id,g.customer_id,g.created_at,g.amount_cents
   - COALESCE((SELECT SUM(a.amount_cents) FROM nc_balance_entries a WHERE a.grant_id=g.id),0)
   - COALESCE((SELECT SUM(d.amount_cents) FROM nc_hierarchy_goodwill_debits d WHERE d.grant_id=g.id),0) AS remaining
 FROM nc_balance_entries g WHERE g.kind='goodwill';
DROP TRIGGER nc_balance_entries_grant_limit;
CREATE TRIGGER nc_balance_entries_grant_limit BEFORE INSERT ON nc_balance_entries
WHEN NEW.kind='application' AND NEW.grant_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
 AND NOT EXISTS(SELECT 1 FROM nc_goodwill_grant_balances g WHERE g.id=NEW.grant_id AND g.customer_id=NEW.customer_id AND g.remaining>=NEW.amount_cents)
BEGIN SELECT RAISE(ABORT,'nectar_guard_balance_grant'); END;
CREATE TRIGGER nc_hierarchy_goodwill_debits_limit BEFORE INSERT ON nc_hierarchy_goodwill_debits
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
 AND NOT EXISTS(SELECT 1 FROM nc_goodwill_grant_balances g WHERE g.id=NEW.grant_id AND g.customer_id=NEW.customer_id AND g.remaining>=NEW.amount_cents)
BEGIN SELECT RAISE(ABORT,'nectar_guard_balance_grant'); END;

-- Ordinary invoice readers and settlement observers use the same receipt view.
CREATE VIEW nc_invoice_goodwill_applications AS
 SELECT id,customer_id,kind,amount_cents,grant_id,invoice_id,payment_id,request_id,mode,created_by,created_at
 FROM nc_balance_entries WHERE kind='application' AND grant_id IS NOT NULL
 UNION ALL
 SELECT id,customer_id,'application',amount_cents,NULL,invoice_id,NULL,NULL,'parent-goodwill',NULL,approved_at
 FROM nc_hierarchy_goodwill_receipts WHERE approved_at IS NOT NULL;
CREATE TRIGGER nc_hierarchy_goodwill_receipts_generation_insert AFTER INSERT ON nc_hierarchy_goodwill_receipts
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_hierarchy_goodwill_receipts_generation_update AFTER UPDATE ON nc_hierarchy_goodwill_receipts
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_hierarchy_goodwill_receipts_generation_delete AFTER DELETE ON nc_hierarchy_goodwill_receipts
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_hierarchy_goodwill_debits_generation_insert AFTER INSERT ON nc_hierarchy_goodwill_debits
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_hierarchy_goodwill_debits_generation_update AFTER UPDATE ON nc_hierarchy_goodwill_debits
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_hierarchy_goodwill_debits_generation_delete AFTER DELETE ON nc_hierarchy_goodwill_debits
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;

-- All sources observe the same settlement and preserve source-specific metadata.
CREATE VIEW nc_webhook_settlement_observations AS
 SELECT NULL AS invoice_id,NULL AS payment_id,NULL AS credit_id WHERE 0;
CREATE TRIGGER nc_webhook_observe_settlement INSTEAD OF INSERT ON nc_webhook_settlement_observations BEGIN
INSERT INTO nc_webhook_events(id,type,customer_id,subject,payload_json,created_at)
 SELECT lower(hex(randomblob(16))),'invoice.paid',i.customer_id,i.id,json_object('type','invoice.paid','data',json_object('id',i.id,'invoice_id',i.id,'customer_id',i.customer_id,'amount_cents',i.total_cents,'cash_allocated_cents',COALESCE((SELECT SUM(amount_cents) FROM nc_allocations WHERE invoice_id=i.id),0),'custody','recorded-ledger-settlement'),'metadata',json_array(json_object('kind','customer','id',i.customer_id,'metadata',json(COALESCE((SELECT metadata_json FROM nc_metadata_revisions WHERE kind='customer' AND record_id=i.customer_id ORDER BY revision DESC LIMIT 1),'{}'))),json_object('kind','subscription','id',i.subscription_id,'metadata',json(COALESCE((SELECT metadata_json FROM nc_metadata_revisions WHERE kind='subscription' AND record_id=i.subscription_id ORDER BY revision DESC LIMIT 1),'{}'))),json_object('kind','invoice','id',i.id,'metadata',json(COALESCE((SELECT metadata_json FROM nc_metadata_revisions WHERE kind='invoice' AND record_id=i.id ORDER BY revision DESC LIMIT 1),'{}'))),json_object('kind','payment','id',NEW.payment_id,'metadata',json(COALESCE((SELECT metadata_json FROM nc_metadata_revisions WHERE kind='payment' AND record_id=NEW.payment_id ORDER BY revision DESC LIMIT 1),'{}'))),json_object('kind','credit-note','id',NEW.credit_id,'metadata',json(COALESCE((SELECT metadata_json FROM nc_metadata_revisions WHERE kind='credit-note' AND record_id=NEW.credit_id ORDER BY revision DESC LIMIT 1),'{}'))),json_object('kind','credit-notes','objects',json(COALESCE((SELECT json_group_array(json(json_object('kind','credit-note','id',cn.id,'metadata',json(COALESCE((SELECT metadata_json FROM nc_metadata_revisions WHERE kind='credit-note' AND record_id=cn.id ORDER BY revision DESC LIMIT 1),'{}'))))) FROM nc_credit_notes cn WHERE cn.invoice_id=i.id),'[]'))),json_object('kind','prices','objects',json(COALESCE((SELECT json_group_array(json(json_object('kind','price','id',p.id,'metadata',json(COALESCE((SELECT metadata_json FROM nc_metadata_revisions WHERE kind='price' AND record_id=p.id ORDER BY revision DESC LIMIT 1),'{}'))))) FROM nc_prices p WHERE p.id IN(SELECT price_id FROM nc_items WHERE subscription_id=i.subscription_id UNION SELECT price_id FROM nc_invoice_lines WHERE invoice_id=i.id AND price_id IS NOT NULL)),'[]'))))),CAST(unixepoch('subsec')*1000 AS INTEGER) FROM nc_invoices i
 WHERE (i.id=NEW.invoice_id AND (i.status='issued' AND i.total_cents-COALESCE((SELECT SUM(COALESCE(applied_cents,amount_cents)) FROM nc_credit_notes WHERE invoice_id=i.id),0)-COALESCE((SELECT SUM(amount_cents) FROM nc_allocations WHERE invoice_id=i.id),0)-COALESCE((SELECT SUM(amount_cents) FROM nc_usage_credit_applications WHERE invoice_id=i.id),0)-COALESCE((SELECT SUM(amount_cents) FROM nc_invoice_goodwill_applications WHERE invoice_id=i.id),0)=0) AND NOT EXISTS(SELECT 1 FROM nc_webhook_invoice_settlements m WHERE m.invoice_id=i.id)) AND EXISTS(SELECT 1 FROM nc_webhook_endpoints WHERE enabled=1) AND NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND NOT EXISTS(SELECT 1 FROM nc_customers WHERE id=i.customer_id AND erased_at IS NOT NULL);
INSERT OR IGNORE INTO nc_webhook_invoice_settlements(invoice_id,customer_id) SELECT i.id,i.customer_id FROM nc_invoices i WHERE i.id=NEW.invoice_id AND (i.status='issued' AND i.total_cents-COALESCE((SELECT SUM(COALESCE(applied_cents,amount_cents)) FROM nc_credit_notes WHERE invoice_id=i.id),0)-COALESCE((SELECT SUM(amount_cents) FROM nc_allocations WHERE invoice_id=i.id),0)-COALESCE((SELECT SUM(amount_cents) FROM nc_usage_credit_applications WHERE invoice_id=i.id),0)-COALESCE((SELECT SUM(amount_cents) FROM nc_invoice_goodwill_applications WHERE invoice_id=i.id),0)=0) AND EXISTS(SELECT 1 FROM nc_webhook_endpoints WHERE enabled=1);
END;

DROP TRIGGER nc_webhook_settled_allocation;
DROP TRIGGER nc_webhook_settled_credit;
DROP TRIGGER nc_webhook_settled_carried;
DROP TRIGGER nc_webhook_settled_goodwill;
DROP TRIGGER nc_webhook_settled_issue;

CREATE TRIGGER nc_webhook_settled_allocation AFTER INSERT ON nc_allocations
BEGIN INSERT INTO nc_webhook_settlement_observations(invoice_id,payment_id) VALUES(NEW.invoice_id,NEW.payment_id); END;
CREATE TRIGGER nc_webhook_settled_credit AFTER INSERT ON nc_credit_notes
BEGIN INSERT INTO nc_webhook_settlement_observations(invoice_id,credit_id) VALUES(NEW.invoice_id,NEW.id); END;
CREATE TRIGGER nc_webhook_settled_carried AFTER INSERT ON nc_usage_credit_applications
BEGIN INSERT INTO nc_webhook_settlement_observations(invoice_id,credit_id) VALUES(NEW.invoice_id,NEW.credit_id); END;
CREATE TRIGGER nc_webhook_settled_goodwill AFTER INSERT ON nc_balance_entries
WHEN NEW.kind='application' AND NEW.grant_id IS NOT NULL
BEGIN INSERT INTO nc_webhook_settlement_observations(invoice_id) VALUES(NEW.invoice_id); END;
CREATE TRIGGER nc_webhook_settled_issue AFTER INSERT ON nc_audit WHEN NEW.action='invoice.issue'
BEGIN INSERT INTO nc_webhook_settlement_observations(invoice_id) VALUES(NEW.subject); END;
CREATE TRIGGER nc_webhook_settled_parent_goodwill AFTER UPDATE OF approved_at ON nc_hierarchy_goodwill_receipts
WHEN OLD.approved_at IS NULL AND NEW.approved_at IS NOT NULL
BEGIN INSERT INTO nc_webhook_settlement_observations(invoice_id) VALUES(NEW.invoice_id); END;
