CREATE TABLE nc_purse_invoice_submissions (
  invoice_id TEXT PRIMARY KEY REFERENCES nc_invoices(id),
  link_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','received','approved','scheduled','paid')),
  checked_at INTEGER,
  revision INTEGER NOT NULL DEFAULT 0
);

CREATE TRIGGER nc_purse_invoice_submissions_generation_insert AFTER INSERT ON nc_purse_invoice_submissions
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;

CREATE TRIGGER nc_purse_invoice_submissions_generation_update AFTER UPDATE ON nc_purse_invoice_submissions
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;

CREATE TRIGGER nc_purse_invoice_submissions_generation_delete AFTER DELETE ON nc_purse_invoice_submissions
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
