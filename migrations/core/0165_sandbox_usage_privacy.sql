-- Sandbox event references can be replaced only by the verified privacy path
-- or portability. Include usage in the privacy planner's generation fence.
DROP TRIGGER nc_sandbox_usage_fixed;
CREATE TRIGGER nc_sandbox_usage_fixed BEFORE UPDATE ON nc_sandbox_usage_events
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_sandbox_usage_generation_insert AFTER INSERT ON nc_sandbox_usage_events
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_sandbox_usage_generation_update AFTER UPDATE ON nc_sandbox_usage_events
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_sandbox_usage_generation_delete AFTER DELETE ON nc_sandbox_usage_events
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
