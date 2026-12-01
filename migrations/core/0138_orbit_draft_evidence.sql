-- Existing drafts keep their source evidence in the intake audit, and existing
-- approvals have no recorded fingerprint. Preserve both on upgrade.
ALTER TABLE nc_orbit_drafts ADD COLUMN product_code TEXT;
ALTER TABLE nc_orbit_drafts ADD COLUMN customer_external_id TEXT;
ALTER TABLE nc_orbit_drafts ADD COLUMN approved_fingerprint TEXT;
