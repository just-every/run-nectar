-- A dispute note belongs to its invoice and identifies the specific dispute.
-- The nullable reference keeps existing notes and legacy imports unchanged.
ALTER TABLE nc_notes ADD COLUMN dispute_id TEXT REFERENCES nc_portal_invoice_disputes(id) CHECK(dispute_id IS NULL OR kind='invoice');
CREATE INDEX nc_notes_dispute ON nc_notes(dispute_id) WHERE dispute_id IS NOT NULL;

-- Reuse the team alert outbox, including existing event and delivery history.
ALTER TABLE nc_notification_preferences ADD COLUMN disputes INTEGER NOT NULL DEFAULT 0 CHECK(disputes IN (0,1));
CREATE TABLE nc_notifications_saved AS SELECT rowid,* FROM nc_notifications;
DROP TABLE nc_notifications;
CREATE TABLE nc_notifications(event TEXT NOT NULL CHECK(event IN ('payment_mismatch','billrun_exceptions','proposals','webhook_failure','disputes')),subject TEXT NOT NULL,href TEXT NOT NULL,member_id TEXT NOT NULL REFERENCES nc_members(id),email TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN ('pending','sending','accepted','suppressed','failed','rejected','uncertain')),provider_ref TEXT,updated_at INTEGER NOT NULL,PRIMARY KEY(event,subject,member_id));
INSERT INTO nc_notifications(rowid,event,subject,href,member_id,email,status,provider_ref,updated_at)
 SELECT rowid,event,subject,href,member_id,email,status,provider_ref,updated_at FROM nc_notifications_saved;
DROP TABLE nc_notifications_saved;
CREATE TRIGGER nc_notifications_content BEFORE UPDATE OF event,subject,href,member_id,email ON nc_notifications WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_notifications_keep BEFORE DELETE ON nc_notifications WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_notifications_generation_insert AFTER insert ON nc_notifications BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_notifications_generation_update AFTER update ON nc_notifications BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_notifications_generation_delete AFTER delete ON nc_notifications BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
