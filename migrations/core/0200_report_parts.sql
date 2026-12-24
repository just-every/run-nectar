-- A monthly report of a busy company is longer than one D1 row may be. Such a
-- report is frozen in numbered parts here, and its own row holds two empty lists.
-- Every part is a whole JSON list or whole CSV lines, so an erasure reads each by
-- itself. `place` says which list of the report a part goes on with. Reports
-- saved so far, and those that fit, stay in their row. No existing row changes.
CREATE TABLE nc_report_parts (
  delivery_id TEXT NOT NULL REFERENCES nc_report_deliveries(id),
  part INTEGER NOT NULL CHECK(part>=0),
  place TEXT NOT NULL,
  reports_json TEXT,
  sources_json TEXT,
  csv TEXT,
  PRIMARY KEY(delivery_id,part),
  CHECK((reports_json IS NOT NULL)+(sources_json IS NOT NULL)+(csv IS NOT NULL)=1)
);

-- Parts are written with the freeze, before their report leaves 'preparing', and never after it.
CREATE TRIGGER nc_report_parts_frozen BEFORE INSERT ON nc_report_parts
WHEN NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
 AND NOT EXISTS(SELECT 1 FROM nc_report_deliveries WHERE id=NEW.delivery_id AND status='preparing' AND reports_json IS NULL)
BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_report_parts_immutable BEFORE UPDATE ON nc_report_parts
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_report_parts_keep BEFORE DELETE ON nc_report_parts
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;

CREATE TRIGGER nc_privacy_generation_nc_report_parts_insert AFTER INSERT ON nc_report_parts
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_privacy_generation_nc_report_parts_update AFTER UPDATE ON nc_report_parts
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_privacy_generation_nc_report_parts_delete AFTER DELETE ON nc_report_parts
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
