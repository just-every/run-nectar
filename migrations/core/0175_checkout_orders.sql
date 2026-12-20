-- Operational checkout custody shares the attempt's erasure and archive policy.
ALTER TABLE nc_payment_link_attempts ADD COLUMN order_id TEXT;
CREATE UNIQUE INDEX nc_checkout_order ON nc_payment_link_attempts(order_id) WHERE order_id IS NOT NULL;
ALTER TABLE nc_payment_link_attempts ADD COLUMN checkout_attribution_json TEXT
  CHECK(checkout_attribution_json IS NULL OR json_valid(checkout_attribution_json));

-- Resolve processor evidence without scanning historical checkouts.
CREATE INDEX nc_checkout_charge ON nc_payment_link_attributions(account_ref,charge_ref) WHERE payment_id IS NOT NULL;
CREATE INDEX nc_checkout_intent ON nc_payment_link_attributions(account_ref,payment_intent_ref) WHERE payment_id IS NOT NULL;
