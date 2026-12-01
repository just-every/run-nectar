-- A publication change has its own revision so it cannot interrupt checkout.
ALTER TABLE nc_payment_link_activations ADD COLUMN pricing_revision TEXT;
