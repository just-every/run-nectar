-- Live Orbit intake authorization belongs to this installation. Archives
-- carry agent credential history but exclude this authority.
CREATE TABLE nc_orbit_key_authority (
  key_id TEXT PRIMARY KEY REFERENCES nc_agent_keys(id)
);

INSERT INTO nc_orbit_key_authority(key_id)
SELECT id FROM nc_agent_keys WHERE scopes='orbit' AND revoked_at IS NULL;
