-- Older submissions have no provable credential owner. A replay never claims them.
ALTER TABLE nc_orbit_drafts ADD COLUMN submitted_by_key_id TEXT REFERENCES nc_agent_keys(id);

-- Like intake authority, the deadline stays in this installation, outside archives.
-- Only the original intake-only scope can operate without a deadline.
ALTER TABLE nc_orbit_key_authority ADD COLUMN expires_at INTEGER;
