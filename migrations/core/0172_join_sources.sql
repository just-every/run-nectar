-- The source a join link carried (utm_source, utm_medium, utm_campaign), read back when the visitor starts the
-- payment link. A coarse label shared by every visitor from that source, never a visitor identifier.
ALTER TABLE nc_payment_link_attempts ADD COLUMN join_source_json TEXT CHECK(join_source_json IS NULL OR json_valid(join_source_json));
