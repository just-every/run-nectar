-- Existing invoice destinations are unknown. Never infer them from the declared tax policy.
ALTER TABLE nc_customers ADD COLUMN tax_destination_state TEXT CHECK(tax_destination_state GLOB '[A-Z][A-Z]');
ALTER TABLE nc_invoices ADD COLUMN tax_destination_state TEXT CHECK(tax_destination_state GLOB '[A-Z][A-Z]');
