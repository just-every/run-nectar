-- The owner's lasting yes to one kind of mail, and an agent's second try at a reminder that was refused.
-- Both parts only depend on tables that exist since 0039, so this file can take any later number.

-- The owner's lasting yes to one kind of customer send. Only adds: one table, one index, one trigger. Safe to run
-- again and to renumber. A row changes once, when it is taken back.
CREATE TABLE IF NOT EXISTS agent_door_standing_approvals (
  id TEXT PRIMARY KEY NOT NULL,
  business TEXT NOT NULL,
  installation TEXT NOT NULL,
  owner TEXT NOT NULL,
  native_owner TEXT NOT NULL,
  surface TEXT NOT NULL,
  rule TEXT NOT NULL,
  classes TEXT NOT NULL CHECK(json_valid(classes)),
  granted_at TEXT NOT NULL,
  granted_by_approval TEXT NOT NULL,
  revoked_at TEXT,
  revoked_by TEXT
) WITHOUT ROWID;
CREATE UNIQUE INDEX IF NOT EXISTS agent_door_standing_active
  ON agent_door_standing_approvals(business, installation, surface) WHERE revoked_at IS NULL;
CREATE TRIGGER IF NOT EXISTS agent_door_standing_revoke_only
  BEFORE UPDATE ON agent_door_standing_approvals
  WHEN OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_by IS NULL
    OR NEW.id IS NOT OLD.id OR NEW.business IS NOT OLD.business OR NEW.installation IS NOT OLD.installation
    OR NEW.owner IS NOT OLD.owner OR NEW.native_owner IS NOT OLD.native_owner OR NEW.surface IS NOT OLD.surface
    OR NEW.rule IS NOT OLD.rule OR NEW.classes IS NOT OLD.classes OR NEW.granted_at IS NOT OLD.granted_at
    OR NEW.granted_by_approval IS NOT OLD.granted_by_approval
  BEGIN SELECT RAISE(ABORT,'standing_approval_immutable'); END;

-- A reminder the mail service refused never went out. An agent may try the same stage again, in the same record; the
-- audit keeps both tries. Every other finished reminder stays as it was.
DROP TRIGGER nc_cadence_delivery_content;
CREATE TRIGGER nc_cadence_delivery_content BEFORE UPDATE OF invoice_id,stage,basis_json,basis_key,policy_revision,recipient,subject,body,collectible_cents,approved_by,approved_at,approval_mode,reserved_at ON nc_cadence_deliveries
  WHEN OLD.claimed_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM nc_privacy_context)
    AND NOT (OLD.status IN ('rejected','rate_limited','failed') AND NEW.status='sending' AND NEW.approval_mode='agent'
      AND NEW.invoice_id=OLD.invoice_id AND NEW.stage=OLD.stage AND NEW.reserved_at=OLD.reserved_at)
  BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
DROP TRIGGER nc_cadence_delivery_terminal;
CREATE TRIGGER nc_cadence_delivery_terminal BEFORE UPDATE ON nc_cadence_deliveries
  WHEN OLD.status IN ('accepted','suppressed','rejected','rate_limited','uncertain','failed','superseded') AND NOT EXISTS(SELECT 1 FROM nc_privacy_context)
    AND NOT (OLD.status IN ('rejected','rate_limited','failed') AND NEW.status='sending' AND NEW.approval_mode='agent')
  BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
