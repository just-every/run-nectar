-- An imported price can be undone until something depends on it; its cadence
-- goes with it. Cadence of every other price stays immutable.
DROP TRIGGER nc_price_intervals_keep;
CREATE TRIGGER nc_price_intervals_keep BEFORE DELETE ON nc_price_intervals
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM nc_prices WHERE id=OLD.price_id AND origin='import')
BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
