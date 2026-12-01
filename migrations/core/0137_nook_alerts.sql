CREATE TABLE nc_nook_alert_destination (
  singleton INTEGER PRIMARY KEY CHECK (singleton=1),
  revision TEXT NOT NULL,
  origin TEXT NOT NULL,
  channel TEXT NOT NULL,
  token_sealed TEXT NOT NULL
);

CREATE TABLE nc_nook_alerts (
  id TEXT PRIMARY KEY,
  event TEXT NOT NULL CHECK (event IN ('payment_failed','billrun_exceptions')),
  subject TEXT NOT NULL,
  attempt INTEGER NOT NULL CHECK (attempt>=0),
  invoice_id TEXT,
  destination_revision TEXT NOT NULL,
  review_origin TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','accepted','rejected','uncertain','stopped')),
  delivery_attempts INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (event,subject,attempt)
);

CREATE INDEX nc_nook_alerts_due ON nc_nook_alerts(status,next_at);

CREATE TRIGGER nc_nook_alerts_generation_insert AFTER INSERT ON nc_nook_alerts
  BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_nook_alerts_generation_update AFTER UPDATE ON nc_nook_alerts
  BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_nook_alerts_generation_delete AFTER DELETE ON nc_nook_alerts
  BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
