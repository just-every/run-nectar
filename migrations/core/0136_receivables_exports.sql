CREATE TABLE nc_receivables_export_schedule (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  day INTEGER NOT NULL CHECK(day BETWEEN 1 AND 28),
  revision TEXT NOT NULL
);

CREATE TABLE nc_receivables_export_runs (
  period TEXT PRIMARY KEY NOT NULL,
  id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK(status IN ('running','published','failed','paused')),
  attempts INTEGER NOT NULL CHECK(attempts>0),
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  destination_id TEXT,
  object_key TEXT,
  as_of TEXT,
  error_code TEXT
);
