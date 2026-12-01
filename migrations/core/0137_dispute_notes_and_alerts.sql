-- Preserve existing notes, mentions and their erasure fences while adding dispute notes.
ALTER TABLE nc_note_mentions RENAME TO nc_note_mentions_old;
ALTER TABLE nc_notes RENAME TO nc_notes_old;
CREATE TABLE nc_notes (
 id TEXT PRIMARY KEY,
 customer_id TEXT NOT NULL REFERENCES nc_customers(id),
 kind TEXT NOT NULL CHECK(kind IN ('customer','invoice','payment','dispute')),
 record_id TEXT NOT NULL,
 record_label TEXT NOT NULL,
 body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 4000),
 author_id TEXT NOT NULL REFERENCES nc_members(id),
 author TEXT NOT NULL,
 created_at INTEGER NOT NULL
);
CREATE TABLE nc_note_mentions (
 note_id TEXT NOT NULL REFERENCES nc_notes(id),
 member_id TEXT NOT NULL REFERENCES nc_members(id),
 email TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('pending','sending','accepted','suppressed','failed','uncertain')),
 provider_ref TEXT,
 updated_at INTEGER NOT NULL,
 PRIMARY KEY(note_id,member_id)
);
INSERT INTO nc_notes SELECT * FROM nc_notes_old;
INSERT INTO nc_note_mentions SELECT * FROM nc_note_mentions_old;
DROP TABLE nc_note_mentions_old;
DROP TABLE nc_notes_old;
CREATE INDEX nc_notes_customer ON nc_notes(customer_id,created_at,id);
CREATE INDEX nc_notes_record ON nc_notes(kind,record_id,created_at,id);
CREATE TRIGGER nc_notes_immutable BEFORE UPDATE ON nc_notes  WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) BEGIN SELECT RAISE(ABORT, 'nectar_immutable'); END;
CREATE TRIGGER nc_notes_keep BEFORE DELETE ON nc_notes  WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) BEGIN SELECT RAISE(ABORT, 'nectar_immutable'); END;
CREATE TRIGGER nc_note_mentions_content BEFORE UPDATE OF note_id,member_id,email ON nc_note_mentions  WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) BEGIN SELECT RAISE(ABORT, 'nectar_immutable'); END;
CREATE TRIGGER nc_note_mentions_keep BEFORE DELETE ON nc_note_mentions  WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) BEGIN SELECT RAISE(ABORT, 'nectar_immutable'); END;
CREATE TRIGGER nc_privacy_generation_nc_notes_insert AFTER INSERT ON nc_notes
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_privacy_generation_nc_notes_update AFTER UPDATE ON nc_notes
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_privacy_generation_nc_notes_delete AFTER DELETE ON nc_notes
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_privacy_generation_nc_note_mentions_insert AFTER INSERT ON nc_note_mentions
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_privacy_generation_nc_note_mentions_update AFTER UPDATE ON nc_note_mentions
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_privacy_generation_nc_note_mentions_delete AFTER DELETE ON nc_note_mentions
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_privacy_owned_nc_notes_insert BEFORE INSERT ON nc_notes
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND (
  EXISTS(SELECT 1 FROM nc_customers p0 WHERE p0.id=NEW.customer_id AND p0.erased_at IS NOT NULL)
) BEGIN SELECT RAISE(ABORT,'nectar_guard_customer_erased'); END;
CREATE TRIGGER nc_privacy_owned_nc_notes_update BEFORE UPDATE ON nc_notes
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND (
  EXISTS(SELECT 1 FROM nc_customers p0 WHERE p0.id=NEW.customer_id AND p0.erased_at IS NOT NULL)
  OR EXISTS(SELECT 1 FROM nc_customers p0 WHERE p0.id=OLD.customer_id AND p0.erased_at IS NOT NULL)
) BEGIN SELECT RAISE(ABORT,'nectar_guard_customer_erased'); END;
CREATE TRIGGER nc_privacy_owned_nc_note_mentions_insert BEFORE INSERT ON nc_note_mentions
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND (
  EXISTS(SELECT 1 FROM nc_notes p0 JOIN nc_customers p1 ON p1.id=p0.customer_id WHERE p0.id=NEW.note_id AND p1.erased_at IS NOT NULL)
) BEGIN SELECT RAISE(ABORT,'nectar_guard_customer_erased'); END;
CREATE TRIGGER nc_privacy_owned_nc_note_mentions_update BEFORE UPDATE ON nc_note_mentions
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND (
  EXISTS(SELECT 1 FROM nc_notes p0 JOIN nc_customers p1 ON p1.id=p0.customer_id WHERE p0.id=NEW.note_id AND p1.erased_at IS NOT NULL)
  OR EXISTS(SELECT 1 FROM nc_notes p0 JOIN nc_customers p1 ON p1.id=p0.customer_id WHERE p0.id=OLD.note_id AND p1.erased_at IS NOT NULL)
) BEGIN SELECT RAISE(ABORT,'nectar_guard_customer_erased'); END;

-- Reuse the team alert outbox, including existing event and delivery history.
ALTER TABLE nc_notification_preferences ADD COLUMN disputes INTEGER NOT NULL DEFAULT 0 CHECK(disputes IN (0,1));
ALTER TABLE nc_notifications RENAME TO nc_notifications_old;
CREATE TABLE nc_notifications(event TEXT NOT NULL CHECK(event IN ('payment_mismatch','billrun_exceptions','proposals','webhook_failure','disputes')),subject TEXT NOT NULL,href TEXT NOT NULL,member_id TEXT NOT NULL REFERENCES nc_members(id),email TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN ('pending','sending','accepted','suppressed','failed','rejected','uncertain')),provider_ref TEXT,updated_at INTEGER NOT NULL,PRIMARY KEY(event,subject,member_id));
INSERT INTO nc_notifications SELECT * FROM nc_notifications_old;
DROP TABLE nc_notifications_old;
CREATE TRIGGER nc_notifications_content BEFORE UPDATE OF event,subject,href,member_id,email ON nc_notifications WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_notifications_keep BEFORE DELETE ON nc_notifications WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_notifications_generation_insert AFTER insert ON nc_notifications BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_notifications_generation_update AFTER update ON nc_notifications BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_notifications_generation_delete AFTER delete ON nc_notifications BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
