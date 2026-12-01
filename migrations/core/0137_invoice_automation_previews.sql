CREATE TABLE nc_invoice_automation_previews (
  id TEXT PRIMARY KEY,
  business_day TEXT NOT NULL,
  policy_revision INTEGER NOT NULL,
  timezone TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (business_day, policy_revision, timezone)
);

CREATE TABLE nc_invoice_automation_preview_entries (
  preview_id TEXT NOT NULL REFERENCES nc_invoice_automation_previews(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL REFERENCES nc_customers(id) ON DELETE CASCADE,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  total_cents INTEGER NOT NULL,
  currency TEXT NOT NULL,
  exceptions_json TEXT NOT NULL
);

CREATE INDEX nc_invoice_automation_preview_entries_run ON nc_invoice_automation_preview_entries(preview_id);
