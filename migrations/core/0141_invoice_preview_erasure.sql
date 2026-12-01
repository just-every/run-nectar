-- Preserve existing estimates and give erasure a stable key for every entry.
CREATE TABLE nc_invoice_automation_preview_entries_keyed (
  preview_id TEXT NOT NULL REFERENCES nc_invoice_automation_previews(id) ON DELETE CASCADE,
  entry_no INTEGER NOT NULL,
  customer_id TEXT NOT NULL REFERENCES nc_customers(id) ON DELETE CASCADE,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  total_cents INTEGER NOT NULL,
  currency TEXT NOT NULL,
  exceptions_json TEXT NOT NULL,
  PRIMARY KEY (preview_id, entry_no)
);

INSERT INTO nc_invoice_automation_preview_entries_keyed
  (preview_id, entry_no, customer_id, period_start, period_end, total_cents, currency, exceptions_json)
SELECT e.preview_id, ROW_NUMBER() OVER (PARTITION BY e.preview_id ORDER BY e.rowid), e.customer_id,
  e.period_start, e.period_end, e.total_cents, e.currency, e.exceptions_json
FROM nc_invoice_automation_preview_entries e
JOIN nc_customers c ON c.id = e.customer_id AND c.erased_at IS NULL;

DROP TABLE nc_invoice_automation_preview_entries;
ALTER TABLE nc_invoice_automation_preview_entries_keyed RENAME TO nc_invoice_automation_preview_entries;
CREATE INDEX nc_invoice_automation_preview_entries_customer ON nc_invoice_automation_preview_entries(customer_id);

CREATE TRIGGER nc_privacy_owned_nc_invoice_automation_preview_entries_insert
BEFORE INSERT ON nc_invoice_automation_preview_entries
WHEN EXISTS(SELECT 1 FROM nc_customers WHERE id=NEW.customer_id AND erased_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'nectar_guard_customer_erased'); END;

CREATE TRIGGER nc_privacy_generation_nc_invoice_automation_preview_entries_insert
AFTER INSERT ON nc_invoice_automation_preview_entries
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;

CREATE TRIGGER nc_privacy_generation_nc_invoice_automation_preview_entries_delete
AFTER DELETE ON nc_invoice_automation_preview_entries
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
