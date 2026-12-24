-- A numbering capture belongs to the series. Keep its provenance when the
-- source document expires, using the opaque ID already recorded at erasure.
-- Replace just the non-null column in place so series and captures keep
-- their IDs and the invoice FK remains in force throughout the backfill.
ALTER TABLE nc_numbering_sources RENAME COLUMN source_invoice_id TO original_invoice_id;
ALTER TABLE nc_numbering_sources ADD COLUMN source_invoice_id TEXT REFERENCES nc_incumbent_invoices(id);
DROP TRIGGER nc_numbering_source_immutable;
UPDATE nc_numbering_sources SET source_invoice_id=original_invoice_id;
CREATE TRIGGER nc_numbering_source_immutable BEFORE UPDATE ON nc_numbering_sources
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
ALTER TABLE nc_numbering_sources DROP COLUMN original_invoice_id;
ALTER TABLE nc_numbering_sources ADD COLUMN removed_invoice_id TEXT REFERENCES nc_erased_records(record_id)
  CHECK ((source_invoice_id IS NULL) <> (removed_invoice_id IS NULL));
CREATE INDEX nc_numbering_sources_invoice ON nc_numbering_sources(source_invoice_id);

-- New observations always require a real document. Restore can also bring
-- back a capture whose document has already expired.
CREATE TRIGGER nc_numbering_source_document BEFORE INSERT ON nc_numbering_sources
WHEN NEW.source_invoice_id IS NULL AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
BEGIN SELECT RAISE(ABORT,'nectar_guard_source_changed'); END;

-- Only the approved request holding this exact invoice can retire the
-- reference. The opaque ID cannot change or be switched back to a document.
CREATE TRIGGER nc_numbering_source_expiry BEFORE UPDATE OF source_invoice_id,removed_invoice_id ON nc_numbering_sources
WHEN NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
 AND NOT EXISTS(
   SELECT 1 FROM nc_privacy_context p
   JOIN nc_erasure_requests r ON r.id=p.request_id
   JOIN nc_erasure_financial f ON f.request_id=r.id AND f.kind='incumbent-invoice'
   JOIN nc_erased_records e ON e.record_id=f.record_id AND e.request_id=r.id
   JOIN nc_incumbent_invoices i ON i.id=f.record_id AND i.customer_id=r.customer_id
   WHERE OLD.source_invoice_id=i.id AND NEW.removed_invoice_id=i.id AND NEW.source_invoice_id IS NULL
     AND (OLD.customer_id IS NULL OR OLD.customer_id=i.customer_id) AND OLD.kind=i.document_kind
 )
BEGIN SELECT RAISE(ABORT,'nectar_guard_source_changed'); END;
