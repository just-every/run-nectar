-- Publication belongs to the live activation and is withdrawn with it.
ALTER TABLE nc_payment_link_activations
  ADD COLUMN pricing_published INTEGER NOT NULL DEFAULT 0 CHECK(pricing_published IN (0,1));
