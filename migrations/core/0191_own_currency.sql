-- Balances, write-offs, plan changes, usage corrections and parent links work in
-- the customer's own currency. Every column is added empty and no row changes. A
-- record names its currency, so an older version, which does not, is still
-- refused for a customer who is not billed in US dollars instead of measuring
-- that money against a limit written in US dollars.
ALTER TABLE nc_balance_entries ADD COLUMN currency TEXT;
ALTER TABLE nc_balance_requests ADD COLUMN currency TEXT;
ALTER TABLE nc_write_offs ADD COLUMN currency TEXT;
ALTER TABLE nc_plan_changes ADD COLUMN currency TEXT;
ALTER TABLE nc_usage_corrections ADD COLUMN currency TEXT;
-- VAT or GST inside a write-off, and inside the money that later came back.
-- Empty where the invoice has neither, and on records made before this column.
ALTER TABLE nc_write_offs ADD COLUMN tax_cents INTEGER;
ALTER TABLE nc_write_off_recoveries ADD COLUMN tax_cents INTEGER;

DROP TRIGGER nc_balance_entries_usd_instrument;
DROP TRIGGER nc_balance_requests_usd_instrument;
DROP TRIGGER nc_write_offs_usd_instrument;
DROP TRIGGER nc_plan_changes_usd_instrument;
DROP TRIGGER nc_usage_corrections_usd_instrument;
DROP TRIGGER nc_customer_hierarchies_usd_instrument;

CREATE TRIGGER nc_balance_entries_own_currency BEFORE INSERT ON nc_balance_entries WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND EXISTS(SELECT 1 FROM nc_customers WHERE id=NEW.customer_id AND currency<>COALESCE(NEW.currency,'USD')) BEGIN SELECT CASE WHEN NEW.currency IS NULL THEN RAISE(ABORT,'nectar_guard_currency_path_not_supported') ELSE RAISE(ABORT,'nectar_guard_currency_mismatch') END; END;
CREATE TRIGGER nc_balance_requests_own_currency BEFORE INSERT ON nc_balance_requests WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND EXISTS(SELECT 1 FROM nc_customers WHERE id=NEW.customer_id AND currency<>COALESCE(NEW.currency,'USD')) BEGIN SELECT CASE WHEN NEW.currency IS NULL THEN RAISE(ABORT,'nectar_guard_currency_path_not_supported') ELSE RAISE(ABORT,'nectar_guard_currency_mismatch') END; END;
CREATE TRIGGER nc_write_offs_own_currency BEFORE INSERT ON nc_write_offs WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND EXISTS(SELECT 1 FROM nc_customers WHERE id=NEW.customer_id AND currency<>COALESCE(NEW.currency,'USD')) BEGIN SELECT CASE WHEN NEW.currency IS NULL THEN RAISE(ABORT,'nectar_guard_currency_path_not_supported') ELSE RAISE(ABORT,'nectar_guard_currency_mismatch') END; END;
CREATE TRIGGER nc_plan_changes_own_currency BEFORE INSERT ON nc_plan_changes WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND EXISTS(SELECT 1 FROM nc_customers WHERE id=NEW.customer_id AND currency<>COALESCE(NEW.currency,'USD')) BEGIN SELECT CASE WHEN NEW.currency IS NULL THEN RAISE(ABORT,'nectar_guard_currency_path_not_supported') ELSE RAISE(ABORT,'nectar_guard_currency_mismatch') END; END;
CREATE TRIGGER nc_usage_corrections_own_currency BEFORE INSERT ON nc_usage_corrections WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND EXISTS(SELECT 1 FROM nc_customers WHERE id=NEW.customer_id AND currency<>COALESCE(NEW.currency,'USD')) BEGIN SELECT CASE WHEN NEW.currency IS NULL THEN RAISE(ABORT,'nectar_guard_currency_path_not_supported') ELSE RAISE(ABORT,'nectar_guard_currency_mismatch') END; END;

-- A parent and its divisions share invoices and one spending commitment, which are single amounts.
CREATE TRIGGER nc_customer_hierarchies_one_currency BEFORE INSERT ON nc_customer_hierarchies WHEN (SELECT COUNT(DISTINCT currency) FROM nc_customers WHERE id IN (NEW.customer_id,NEW.parent_id))>1 BEGIN SELECT RAISE(ABORT,'nectar_guard_hierarchy_currency_mismatch'); END;
CREATE TRIGGER nc_customers_hierarchy_currency BEFORE UPDATE OF currency ON nc_customers WHEN OLD.currency IS NOT NEW.currency AND NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND EXISTS(SELECT 1 FROM nc_customer_hierarchies h JOIN nc_customers c ON c.id=CASE WHEN h.customer_id=NEW.id THEN h.parent_id ELSE h.customer_id END WHERE NEW.id IN (h.customer_id,h.parent_id) AND c.currency<>NEW.currency) BEGIN SELECT RAISE(ABORT,'nectar_guard_hierarchy_currency_mismatch'); END;

-- A recovery of a write-off that lowered VAT or GST says how much of it comes back.
CREATE TRIGGER nc_write_off_recoveries_tax BEFORE INSERT ON nc_write_off_recoveries WHEN NEW.tax_cents IS NULL AND NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND EXISTS(SELECT 1 FROM nc_write_offs WHERE id=NEW.write_off_id AND tax_cents IS NOT NULL) BEGIN SELECT RAISE(ABORT,'nectar_guard_currency_path_not_supported'); END;

-- The new facts are as fixed as the amounts beside them.
CREATE TRIGGER nc_balance_requests_currency_fixed BEFORE UPDATE ON nc_balance_requests WHEN OLD.currency IS NOT NEW.currency AND NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_write_offs_currency_fixed BEFORE UPDATE ON nc_write_offs WHEN (OLD.currency IS NOT NEW.currency OR OLD.tax_cents IS NOT NEW.tax_cents) AND NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_plan_changes_currency_fixed BEFORE UPDATE ON nc_plan_changes WHEN OLD.currency IS NOT NEW.currency AND NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_usage_corrections_currency_fixed BEFORE UPDATE ON nc_usage_corrections WHEN OLD.currency IS NOT NEW.currency AND NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
