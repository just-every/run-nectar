-- Synthetic events reference only a sandbox customer and a copied meter.
CREATE TABLE nc_sandbox_usage_events (
 customer_id TEXT NOT NULL REFERENCES nc_sandbox_customers(id),
 event_id TEXT NOT NULL, meter_id TEXT NOT NULL,
 quantity TEXT NOT NULL, occurred_at INTEGER NOT NULL,
 PRIMARY KEY(customer_id,event_id)
);
CREATE INDEX nc_sandbox_usage_time ON nc_sandbox_usage_events(customer_id,occurred_at,event_id);
CREATE TRIGGER nc_sandbox_usage_fixed BEFORE UPDATE ON nc_sandbox_usage_events
WHEN NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
