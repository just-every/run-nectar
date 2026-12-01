-- Keep invoice message evidence portable. A link key and an unclaimed send's
-- exact authorization stay in the installation-local authority table.
ALTER TABLE nc_billing_notices ADD COLUMN invoice_message_json TEXT;
ALTER TABLE nc_billing_notice_authority ADD COLUMN delivery_key_hash TEXT;

UPDATE nc_billing_notices AS n SET invoice_message_json=(
  SELECT json_object('to',json_extract(a.basis_json,p.path||'.to'),
    'cc',json_extract(a.basis_json,p.path||'.cc'),'bcc',json_extract(a.basis_json,p.path||'.bcc'),
    'subject',a.subject,'body',a.body)
  FROM nc_billing_notice_authority a,
    (SELECT CASE n.kind WHEN 'invoice_issued' THEN '$' ELSE '$.message' END AS path) p
  WHERE a.id=n.id
) WHERE n.kind IN ('invoice_issued','invoice_resend');
UPDATE nc_billing_notice_authority AS a SET delivery_key_hash=(
  SELECT n.delivery_key_hash FROM nc_billing_notices n WHERE n.id=a.id
);
ALTER TABLE nc_billing_notices DROP COLUMN delivery_key_hash;

CREATE TABLE nc_policy_changes_next (
 id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('credit','certificate','tax','lifecycle','feature','usage','portal_change','invoice_delivery')),
 payload_json TEXT NOT NULL, base_revision INTEGER NOT NULL,
 prepared_by_id TEXT NOT NULL REFERENCES nc_members(id), prepared_by TEXT NOT NULL, prepared_at INTEGER NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('pending','applied','rejected')) DEFAULT 'pending',
 decided_by_id TEXT REFERENCES nc_members(id), decided_by TEXT, decided_at INTEGER,
 approval_mode TEXT CHECK(approval_mode IN ('two-person','single-approver'))
);
INSERT INTO nc_policy_changes_next SELECT * FROM nc_policy_changes;
DROP TABLE nc_policy_changes;
ALTER TABLE nc_policy_changes_next RENAME TO nc_policy_changes;
CREATE TRIGGER nc_policy_change_content BEFORE UPDATE OF kind,payload_json,base_revision,prepared_by_id,prepared_by,prepared_at ON nc_policy_changes  WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) BEGIN SELECT RAISE(ABORT, 'nectar_immutable'); END;
CREATE TRIGGER nc_policy_change_decided BEFORE UPDATE ON nc_policy_changes WHEN (OLD.status<>'pending') AND NOT EXISTS(SELECT 1 FROM nc_privacy_context) BEGIN SELECT RAISE(ABORT, 'nectar_immutable'); END;
CREATE TRIGGER nc_policy_change_keep BEFORE DELETE ON nc_policy_changes  WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) BEGIN SELECT RAISE(ABORT, 'nectar_immutable'); END;
CREATE TRIGGER nc_privacy_generation_nc_policy_changes_insert AFTER INSERT ON nc_policy_changes
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_privacy_generation_nc_policy_changes_update AFTER UPDATE ON nc_policy_changes
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_privacy_generation_nc_policy_changes_delete AFTER DELETE ON nc_policy_changes
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
