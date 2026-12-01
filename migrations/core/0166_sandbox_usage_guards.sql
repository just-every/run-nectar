-- Keep usage append-only and report the exact reason a sandbox write lost a race.
CREATE TRIGGER nc_sandbox_usage_keep BEFORE DELETE ON nc_sandbox_usage_events
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;

CREATE TRIGGER nc_guard_sandbox BEFORE INSERT ON nc_guard WHEN NEW.ok IS NOT 1
BEGIN
 SELECT CASE NEW.code
  WHEN 'sandbox_catalog_changed' THEN RAISE(ABORT,'nectar_guard_sandbox_catalog_changed')
  WHEN 'sandbox_clock_stale' THEN RAISE(ABORT,'nectar_guard_sandbox_clock_stale')
  WHEN 'sandbox_event_erased' THEN RAISE(ABORT,'nectar_guard_sandbox_event_erased')
  WHEN 'sandbox_preview_changed' THEN RAISE(ABORT,'nectar_guard_sandbox_preview_changed')
  WHEN 'sandbox_source_changed' THEN RAISE(ABORT,'nectar_guard_sandbox_source_changed')
  WHEN 'sandbox_usage_changed' THEN RAISE(ABORT,'nectar_guard_sandbox_usage_changed')
  WHEN 'sandbox_usage_period_closed' THEN RAISE(ABORT,'nectar_guard_sandbox_usage_period_closed')
 END;
END;
