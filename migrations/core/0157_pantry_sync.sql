-- One Pantry book for invoices issued by the installation business.
CREATE TABLE nc_pantry_mapping (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  origin TEXT NOT NULL,
  income_account_id TEXT NOT NULL,
  bank_account_id TEXT NOT NULL
);
