-- The category and regional billing migrations can already be installed in
-- either order. Put the category column after the regional columns in both
-- cases so that backups agree on the nc_business schema.
DROP TRIGGER nc_privacy_generation_nc_business_update;
ALTER TABLE nc_business RENAME COLUMN customer_category_label TO customer_category_before_merge;
ALTER TABLE nc_business ADD COLUMN customer_category_label TEXT NOT NULL DEFAULT '';
UPDATE nc_business SET customer_category_label = customer_category_before_merge
  WHERE customer_category_before_merge <> '';
ALTER TABLE nc_business DROP COLUMN customer_category_before_merge;
CREATE TRIGGER nc_privacy_generation_nc_business_update AFTER UPDATE ON nc_business
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
