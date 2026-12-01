CREATE TABLE nc_orbit_price_mappings (
  product_code TEXT PRIMARY KEY,
  won_stage TEXT NOT NULL,
  price_id TEXT NOT NULL REFERENCES nc_prices(id)
);

CREATE TABLE nc_orbit_drafts (
  id TEXT PRIMARY KEY,
  deal_key TEXT NOT NULL UNIQUE,
  deal_ref TEXT NOT NULL,
  won_stage TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  customer_id TEXT NOT NULL REFERENCES nc_customers(id),
  price_id TEXT NOT NULL REFERENCES nc_prices(id),
  quantity INTEGER NOT NULL,
  term_months INTEGER NOT NULL,
  start_date TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  subscription_id TEXT UNIQUE REFERENCES nc_subscriptions(id),
  approved_terms_json TEXT,
  approved_by TEXT,
  approved_at INTEGER
);

CREATE INDEX nc_orbit_drafts_customer ON nc_orbit_drafts(customer_id);

CREATE TRIGGER nc_privacy_generation_nc_orbit_drafts_insert AFTER INSERT ON nc_orbit_drafts
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_privacy_generation_nc_orbit_drafts_update AFTER UPDATE ON nc_orbit_drafts
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_privacy_generation_nc_orbit_drafts_delete AFTER DELETE ON nc_orbit_drafts
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
