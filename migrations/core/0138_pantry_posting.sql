CREATE TABLE nc_pantry_contacts (
  customer_id TEXT PRIMARY KEY REFERENCES nc_customers(id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL
);

-- Pantry retains successful idempotency keys per credential. Save the exact
-- body and credential fingerprint before crossing the network.
CREATE TABLE nc_pantry_postings (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES nc_invoices(id),
  kind TEXT NOT NULL CHECK (kind IN ('invoice', 'payment')),
  body_json TEXT NOT NULL CHECK (json_valid(body_json)),
  credential_hash TEXT NOT NULL,
  remote_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  error_code TEXT
);
CREATE INDEX nc_pantry_postings_invoice ON nc_pantry_postings(invoice_id, kind);

CREATE TABLE nc_pantry_balances (
  invoice_id TEXT PRIMARY KEY REFERENCES nc_invoices(id),
  open_cents INTEGER,
  checked_at INTEGER NOT NULL,
  error_code TEXT
);

CREATE TRIGGER nc_privacy_generation_nc_pantry_contacts_insert AFTER INSERT ON nc_pantry_contacts
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_privacy_generation_nc_pantry_contacts_update AFTER UPDATE ON nc_pantry_contacts
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_privacy_generation_nc_pantry_postings_insert AFTER INSERT ON nc_pantry_postings
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_privacy_generation_nc_pantry_postings_update AFTER UPDATE ON nc_pantry_postings
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_privacy_generation_nc_pantry_balances_insert AFTER INSERT ON nc_pantry_balances
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_privacy_generation_nc_pantry_balances_update AFTER UPDATE ON nc_pantry_balances
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
