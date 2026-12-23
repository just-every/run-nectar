-- A person who said stop, said yes to another tool and then said stop again must reach that tool with the later time. So a
-- stop may take a later time, and only together with a higher id, so that every mark given out before lists it once more.
-- Everything else 0197 keeps stays kept: no stop is removed, moved back in time or given another address, and what an
-- erasure left, a one-way mark without an address, never changes again.
DROP TRIGGER nc_mail_stops_said;
CREATE TRIGGER nc_mail_stops_said BEFORE UPDATE ON nc_mail_stops
  WHEN NEW.address_key IS NOT OLD.address_key OR NEW.email IS NOT OLD.email AND NEW.email IS NOT NULL
    OR (NEW.said_at IS NOT OLD.said_at OR NEW.id IS NOT OLD.id)
      AND (OLD.email IS NULL OR NEW.email IS NULL OR NEW.said_at<=OLD.said_at OR NEW.id<=OLD.id)
  BEGIN SELECT RAISE(ABORT, 'nectar_immutable'); END;
