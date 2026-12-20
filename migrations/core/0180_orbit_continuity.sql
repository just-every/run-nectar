-- The original credential ID is the preparer identity. A successor records
-- that identity without rewriting any draft's actual submitting credential.
-- This is historical attribution only. Live permission stays installation-local.
ALTER TABLE nc_agent_keys ADD COLUMN orbit_preparer_id TEXT;

-- Keep expires_at untouched for original timed grants. Leave it NULL for
-- every new kind of grant so the 0179 Worker refuses both reads and intake.
ALTER TABLE nc_orbit_key_authority ADD COLUMN renewed_until INTEGER;
ALTER TABLE nc_orbit_key_authority ADD COLUMN until_revoked INTEGER NOT NULL DEFAULT 0
  CHECK (until_revoked IN (0, 1) AND (until_revoked = 0 OR (expires_at IS NULL AND renewed_until IS NULL)));
