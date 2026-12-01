-- A customer request becomes a collection hold only when finance opens it in cadences.
CREATE TABLE nc_portal_invoice_disputes (
 id TEXT PRIMARY KEY,
 invoice_id TEXT NOT NULL REFERENCES nc_invoices(id),
 line_id TEXT NOT NULL REFERENCES nc_invoice_lines(id),
 customer_id TEXT NOT NULL REFERENCES nc_customers(id),
 amount_cents INTEGER NOT NULL CHECK(amount_cents>0),
 reason TEXT NOT NULL,
 recorded_at INTEGER NOT NULL
);
CREATE INDEX nc_portal_invoice_disputes_invoice ON nc_portal_invoice_disputes(invoice_id,line_id);
CREATE TRIGGER nc_portal_invoice_disputes_content BEFORE UPDATE ON nc_portal_invoice_disputes
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_portal_invoice_disputes_keep BEFORE DELETE ON nc_portal_invoice_disputes
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_portal_invoice_disputes_generation_insert AFTER INSERT ON nc_portal_invoice_disputes BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_portal_invoice_disputes_generation_update AFTER UPDATE ON nc_portal_invoice_disputes BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_portal_invoice_disputes_generation_delete AFTER DELETE ON nc_portal_invoice_disputes BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
