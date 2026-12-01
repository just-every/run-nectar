CREATE TRIGGER nc_guard_orbit_draft_already_approved BEFORE INSERT ON nc_guard
WHEN NEW.ok IS NOT 1 AND NEW.code = 'orbit_draft_already_approved'
BEGIN SELECT RAISE(ABORT, 'nectar_guard_orbit_draft_already_approved'); END;

CREATE TRIGGER nc_guard_orbit_review_stale BEFORE INSERT ON nc_guard
WHEN NEW.ok IS NOT 1 AND NEW.code = 'orbit_review_stale'
BEGIN SELECT RAISE(ABORT, 'nectar_guard_orbit_review_stale'); END;
