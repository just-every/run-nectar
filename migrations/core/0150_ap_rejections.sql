-- Missing-PO evidence recorded by finance, separate from issued invoices.
CREATE TABLE nc_ap_rejections (
  id TEXT PRIMARY KEY NOT NULL,
  invoice_id TEXT NOT NULL REFERENCES nc_invoices(id),
  revision INTEGER NOT NULL,
  contact_id TEXT NOT NULL REFERENCES nc_contacts(id),
  reference TEXT NOT NULL,
  recorded_at INTEGER NOT NULL,
  UNIQUE (invoice_id, revision)
);

CREATE TRIGGER nc_privacy_generation_nc_ap_rejections_insert AFTER INSERT ON nc_ap_rejections
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_privacy_generation_nc_ap_rejections_update AFTER UPDATE ON nc_ap_rejections
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_privacy_generation_nc_ap_rejections_delete AFTER DELETE ON nc_ap_rejections
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
