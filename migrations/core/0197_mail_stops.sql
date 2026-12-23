-- The people who said not to write to them: to Nectar, to another tool of the company, or to its mail relay. No other table
-- depends on this one, so this file can take any later number. The key is a one-way mark of the address. It outlives an
-- erasure, which removes the address and the words beside it. A stop is only ever added.
CREATE TABLE nc_mail_stops (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  address_key TEXT NOT NULL UNIQUE,
  email TEXT,
  said_at TEXT NOT NULL,
  said_to TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('taken','relay')),
  recorded_by TEXT NOT NULL,
  recorded_at INTEGER NOT NULL,
  told_at INTEGER
);
CREATE INDEX nc_mail_stops_untold ON nc_mail_stops(id) WHERE told_at IS NULL AND source<>'relay' AND email IS NOT NULL;
CREATE TRIGGER nc_mail_stops_keep BEFORE DELETE ON nc_mail_stops BEGIN SELECT RAISE(ABORT, 'nectar_immutable'); END;
CREATE TRIGGER nc_mail_stops_said BEFORE UPDATE ON nc_mail_stops
  WHEN NEW.address_key IS NOT OLD.address_key OR NEW.said_at IS NOT OLD.said_at OR NEW.id IS NOT OLD.id
    OR NEW.email IS NOT OLD.email AND NEW.email IS NOT NULL
  BEGIN SELECT RAISE(ABORT, 'nectar_immutable'); END;
-- A company that goes back to 0.1.43 for a while erases people with a version that does not know this table.
CREATE TRIGGER nc_mail_stops_erased AFTER UPDATE OF erased_at ON nc_customers WHEN NEW.erased_at IS NOT NULL AND OLD.erased_at IS NULL
  BEGIN UPDATE nc_mail_stops SET email=NULL,said_to='' WHERE email=lower(trim(OLD.billing_email)); END;
CREATE TRIGGER nc_mail_stops_erased_contact AFTER UPDATE OF email ON nc_contacts WHEN NEW.email='erased-'||OLD.id
  BEGIN UPDATE nc_mail_stops SET email=NULL,said_to='' WHERE email=lower(trim(OLD.email)); END;
