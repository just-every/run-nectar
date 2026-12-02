-- Open the currency checks to any three-letter code (the app holds the supported list, now with NZD) and the
-- billing country to any ISO 3166-1 alpha-2 code, with 0136's in-place column swap: the triggers and indexes the swap
-- touches are suspended only for the value-preserving copy and restored with their definitions as of 0168.
-- Generated against the schema after 0168; every other trigger, index and view is untouched.
DROP TRIGGER nc_prices_immutable;
DROP TRIGGER nc_price_models_immutable;
DROP TRIGGER nc_charge_content;
DROP TRIGGER nc_imported_collection_source;
DROP TRIGGER nc_processor_cash_source;
DROP TRIGGER nc_processor_cash_imported_claim;
DROP TRIGGER nc_processor_cash_imported_application_basis;
DROP TRIGGER nc_credit_notes_immutable;
DROP TRIGGER nc_payments_immutable;
DROP TRIGGER nc_charge_consumed;
DROP TRIGGER nc_price_dimensions_immutable;
DROP TRIGGER nc_privacy_generation_nc_charges_update;
DROP TRIGGER nc_privacy_generation_nc_credit_notes_update;
DROP TRIGGER nc_privacy_generation_nc_customers_update;
DROP TRIGGER nc_privacy_generation_nc_payments_update;
DROP TRIGGER nc_privacy_generation_nc_prices_update;
DROP TRIGGER nc_privacy_owned_nc_charges_update;
DROP TRIGGER nc_privacy_owned_nc_credit_notes_update;
DROP TRIGGER nc_privacy_owned_nc_customers_update;
DROP TRIGGER nc_privacy_owned_nc_payments_update;
DROP TRIGGER nc_webhook_customer_updated;
DROP TRIGGER nc_prices_currency_fixed;
DROP TRIGGER nc_customers_currency_fixed;
DROP TRIGGER nc_items_currency_insert;
DROP TRIGGER nc_items_currency_update;
DROP TRIGGER nc_invoices_currency_insert;
DROP TRIGGER nc_invoice_lines_currency_insert;
DROP TRIGGER nc_payments_currency_insert;
DROP TRIGGER nc_payments_currency_fixed;
DROP TRIGGER nc_credit_notes_currency_insert;
DROP TRIGGER nc_credit_notes_currency_fixed;
DROP TRIGGER nc_allocations_currency_insert;
DROP TRIGGER nc_allocations_currency_update;
DROP TRIGGER nc_charges_currency_insert;
DROP TRIGGER nc_charges_currency_fixed;
DROP TRIGGER nc_native_collection_currency_payment;
DROP TRIGGER nc_balance_entries_usd_instrument;
DROP TRIGGER nc_balance_requests_usd_instrument;
DROP TRIGGER nc_write_offs_usd_instrument;
DROP TRIGGER nc_plan_changes_usd_instrument;
DROP TRIGGER nc_usage_corrections_usd_instrument;
DROP TRIGGER nc_customer_hierarchies_usd_instrument;
DROP TRIGGER nc_ach_payment_evidence_source;
DROP TRIGGER nc_processor_cash_update;
DROP TRIGGER nc_partial_fence_nc_credit_notes_update;
DROP TRIGGER nc_privacy_generation_nc_business_update;
DROP INDEX nc_prices_currency_book;

ALTER TABLE nc_business RENAME COLUMN currency TO currency_before_world;
ALTER TABLE nc_business ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD' CHECK (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]');
UPDATE nc_business SET currency = currency_before_world WHERE currency_before_world <> currency;
ALTER TABLE nc_business DROP COLUMN currency_before_world;

ALTER TABLE nc_customers RENAME COLUMN currency TO currency_before_world;
ALTER TABLE nc_customers ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD' CHECK (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]');
UPDATE nc_customers SET currency = currency_before_world WHERE currency_before_world <> currency;
ALTER TABLE nc_customers DROP COLUMN currency_before_world;

ALTER TABLE nc_prices RENAME COLUMN currency TO currency_before_world;
ALTER TABLE nc_prices ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD' CHECK (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]');
UPDATE nc_prices SET currency = currency_before_world WHERE currency_before_world <> currency;
ALTER TABLE nc_prices DROP COLUMN currency_before_world;

ALTER TABLE nc_payments RENAME COLUMN currency TO currency_before_world;
ALTER TABLE nc_payments ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD' CHECK (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]');
UPDATE nc_payments SET currency = currency_before_world WHERE currency_before_world <> currency;
ALTER TABLE nc_payments DROP COLUMN currency_before_world;

ALTER TABLE nc_credit_notes RENAME COLUMN currency TO currency_before_world;
ALTER TABLE nc_credit_notes ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD' CHECK (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]');
UPDATE nc_credit_notes SET currency = currency_before_world WHERE currency_before_world <> currency;
ALTER TABLE nc_credit_notes DROP COLUMN currency_before_world;

ALTER TABLE nc_charges RENAME COLUMN currency TO currency_before_world;
ALTER TABLE nc_charges ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD' CHECK (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]');
UPDATE nc_charges SET currency = currency_before_world WHERE currency_before_world <> currency;
ALTER TABLE nc_charges DROP COLUMN currency_before_world;

-- Any ISO 3166-1 alpha-2 country; the app holds the list.
ALTER TABLE nc_business RENAME COLUMN address_country TO address_country_before_world;
ALTER TABLE nc_business ADD COLUMN address_country TEXT NOT NULL DEFAULT '' CHECK (address_country = '' OR (length(address_country) = 2 AND address_country GLOB '[A-Z][A-Z]'));
UPDATE nc_business SET address_country = address_country_before_world WHERE address_country_before_world <> address_country;
ALTER TABLE nc_business DROP COLUMN address_country_before_world;

-- The declared tax policy names its country, its label on invoices, the business's own registration number and
-- whether EU reverse charge applies to business customers in another member state with a VAT number. Existing
-- declarations were Australian GST or a US state's flat rate.
ALTER TABLE nc_business ADD COLUMN tax_country TEXT NOT NULL DEFAULT '' CHECK (tax_country = '' OR (length(tax_country) = 2 AND tax_country GLOB '[A-Z][A-Z]'));
ALTER TABLE nc_business ADD COLUMN tax_label TEXT NOT NULL DEFAULT '' CHECK (tax_label IN ('', 'VAT', 'GST', 'Sales tax'));
ALTER TABLE nc_business ADD COLUMN tax_registration TEXT NOT NULL DEFAULT '' CHECK (length(tax_registration) <= 40);
ALTER TABLE nc_business ADD COLUMN tax_reverse_charge INTEGER NOT NULL DEFAULT 0 CHECK (tax_reverse_charge IN (0, 1));
UPDATE nc_business SET tax_country = CASE WHEN tax_jurisdiction = 'AU' THEN 'AU' ELSE 'US' END
  WHERE tax_jurisdiction <> '';
UPDATE nc_business SET tax_label = CASE WHEN tax_mode <> 'flat_rate' THEN '' WHEN tax_jurisdiction = 'AU' THEN 'GST' ELSE 'Sales tax' END
  WHERE tax_jurisdiction <> '';

-- A customer's tax country and VAT or tax number decide reverse charge; both are the owner's record, never looked up.
ALTER TABLE nc_customers ADD COLUMN tax_country TEXT NOT NULL DEFAULT '' CHECK (tax_country = '' OR (length(tax_country) = 2 AND tax_country GLOB '[A-Z][A-Z]'));
ALTER TABLE nc_customers ADD COLUMN tax_number TEXT NOT NULL DEFAULT '' CHECK (length(tax_number) <= 40);

-- Restore the suspended guards with their definitions as of 0168.
CREATE TRIGGER nc_prices_immutable BEFORE UPDATE OF id, product_id, version, kind, unit_amount, meter_id, billing_interval, taxable, origin, created_by, created_at ON nc_prices  WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) BEGIN SELECT RAISE(ABORT, 'nectar_immutable'); END;
CREATE TRIGGER nc_price_models_immutable BEFORE UPDATE OF pricing_model, tiers_json, package_size ON nc_prices
 WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) BEGIN SELECT RAISE(ABORT, 'nectar_immutable'); END;
CREATE TRIGGER nc_charge_content BEFORE UPDATE OF customer_id,subscription_id,price_id,description,quantity,unit_amount,amount_cents,taxable,effective_date,pricing_evidence_json,created_by,created_at ON nc_charges  WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_imported_collection_source BEFORE INSERT ON nc_imported_collections
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
  AND (NEW.status<>'pending' OR NOT EXISTS(SELECT 1 FROM nc_incumbent_invoices i JOIN nc_customers c ON c.id=i.customer_id
    WHERE i.id=NEW.invoice_id AND i.customer_id=NEW.customer_id AND i.provider='stripe' AND i.document_kind='invoice' AND i.status='open'
      AND i.provider_ref=NEW.invoice_ref AND i.number=NEW.number AND i.currency=NEW.currency AND i.remaining_cents=NEW.amount_cents
      AND c.erased_at IS NULL AND c.status='active'))
BEGIN SELECT RAISE(ABORT,'nectar_guard_collection_source_changed'); END;
CREATE TRIGGER nc_processor_cash_source BEFORE INSERT ON nc_processor_cash_applications
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
 AND (NEW.status<>'uncertain' OR NEW.payment_intent_ref IS NOT NULL OR NEW.payment_id IS NOT NULL
 OR NOT EXISTS(SELECT 1 FROM nc_stripe_customer_bindings b JOIN nc_customers c ON c.id=b.customer_id JOIN nc_invoices i ON i.customer_id=c.id
   WHERE b.customer_id=NEW.customer_id AND b.account_ref=NEW.account_ref AND b.stripe_customer_ref=NEW.stripe_customer_ref
   AND i.id=NEW.invoice_id AND i.status='issued' AND lower(i.currency)=NEW.currency AND c.status='active' AND c.erased_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN(b.id,c.id,i.id)))
 OR EXISTS(SELECT 1 FROM nc_native_collection_claims WHERE invoice_id=NEW.invoice_id)
 OR EXISTS(SELECT 1 FROM nc_automatic_collections WHERE invoice_id=NEW.invoice_id AND status NOT IN('revoked','invalidated'))
 OR EXISTS(SELECT 1 FROM nc_prepaid_topup_claims WHERE invoice_id=NEW.invoice_id)
 OR EXISTS(SELECT 1 FROM nc_payment_link_attempts WHERE invoice_id=NEW.invoice_id))
BEGIN SELECT RAISE(ABORT,'nectar_guard_processor_cash_invoice_managed'); END;
CREATE TRIGGER nc_processor_cash_imported_claim BEFORE INSERT ON nc_processor_cash_imported_applications
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
 AND (NEW.status<>'uncertain' OR NEW.payment_intent_ref IS NOT NULL OR NEW.charge_ref IS NOT NULL
 OR EXISTS(SELECT 1 FROM nc_processor_cash_applications WHERE account_ref=NEW.account_ref AND stripe_customer_ref=NEW.stripe_customer_ref AND status='uncertain')
 OR NOT EXISTS(SELECT 1 FROM nc_processor_cash_imported_takeovers t JOIN nc_incumbent_invoices i ON i.id=t.invoice_id JOIN nc_customers c ON c.id=i.customer_id
 WHERE t.id=NEW.takeover_id AND t.status='active' AND t.invoice_id=NEW.invoice_id AND t.account_ref=NEW.account_ref AND t.stripe_customer_ref=NEW.stripe_customer_ref
 AND t.customer_id=NEW.customer_id AND c.status='active' AND c.erased_at IS NULL AND lower(i.currency)=NEW.currency
 AND i.remaining_cents-COALESCE((SELECT SUM(a.amount_cents) FROM nc_processor_cash_imported_applications a WHERE a.invoice_id=i.id AND a.status='collected'),0)>=NEW.amount_cents
 AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN(t.id,i.id,c.id))))
BEGIN SELECT RAISE(ABORT,'nectar_guard_processor_cash_imported_source_changed'); END;
CREATE TRIGGER nc_processor_cash_imported_application_basis BEFORE UPDATE ON nc_processor_cash_imported_applications
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
 AND (OLD.id IS NOT NEW.id OR OLD.customer_id IS NOT NEW.customer_id OR OLD.invoice_id IS NOT NEW.invoice_id OR OLD.takeover_id IS NOT NEW.takeover_id
 OR OLD.account_ref IS NOT NEW.account_ref OR OLD.stripe_customer_ref IS NOT NEW.stripe_customer_ref OR OLD.transfer_ref IS NOT NEW.transfer_ref
 OR OLD.amount_cents IS NOT NEW.amount_cents OR OLD.currency IS NOT NEW.currency OR OLD.source_hash IS NOT NEW.source_hash OR OLD.claimed_at IS NOT NEW.claimed_at
 OR OLD.status='collected' OR (OLD.payment_intent_ref IS NOT NULL AND OLD.payment_intent_ref IS NOT NEW.payment_intent_ref)
 OR NOT EXISTS(SELECT 1 FROM nc_customers c WHERE c.id=NEW.customer_id AND c.status='active' AND c.erased_at IS NULL)
 OR EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN(NEW.id,NEW.customer_id,NEW.invoice_id)))
BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_credit_notes_immutable BEFORE UPDATE ON nc_credit_notes  WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) BEGIN SELECT RAISE(ABORT, 'nectar_immutable'); END;
CREATE TRIGGER nc_payments_immutable BEFORE UPDATE ON nc_payments  WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) BEGIN SELECT RAISE(ABORT, 'nectar_immutable'); END;
CREATE TRIGGER nc_charge_consumed BEFORE UPDATE ON nc_charges WHEN (OLD.invoice_id IS NOT NULL) AND NOT EXISTS(SELECT 1 FROM nc_privacy_context) BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_price_dimensions_immutable BEFORE UPDATE ON nc_prices WHEN (NEW.dimensions_json<>OLD.dimensions_json) AND NOT EXISTS(SELECT 1 FROM nc_privacy_context) BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_privacy_generation_nc_charges_update AFTER UPDATE ON nc_charges
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_privacy_generation_nc_credit_notes_update AFTER UPDATE ON nc_credit_notes
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_privacy_generation_nc_customers_update AFTER UPDATE ON nc_customers
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_privacy_generation_nc_payments_update AFTER UPDATE ON nc_payments
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_privacy_generation_nc_prices_update AFTER UPDATE ON nc_prices
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_privacy_owned_nc_charges_update BEFORE UPDATE ON nc_charges
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND (
  EXISTS(SELECT 1 FROM nc_customers p0 WHERE p0.id=NEW.customer_id AND p0.erased_at IS NOT NULL)
  OR EXISTS(SELECT 1 FROM nc_invoices p0 JOIN nc_customers p1 ON p1.id=p0.customer_id WHERE p0.id=NEW.invoice_id AND p1.erased_at IS NOT NULL)
  OR EXISTS(SELECT 1 FROM nc_subscriptions p0 JOIN nc_customers p1 ON p1.id=p0.customer_id WHERE p0.id=NEW.subscription_id AND p1.erased_at IS NOT NULL)
  OR EXISTS(SELECT 1 FROM nc_customers p0 WHERE p0.id=OLD.customer_id AND p0.erased_at IS NOT NULL)
  OR EXISTS(SELECT 1 FROM nc_invoices p0 JOIN nc_customers p1 ON p1.id=p0.customer_id WHERE p0.id=OLD.invoice_id AND p1.erased_at IS NOT NULL)
  OR EXISTS(SELECT 1 FROM nc_subscriptions p0 JOIN nc_customers p1 ON p1.id=p0.customer_id WHERE p0.id=OLD.subscription_id AND p1.erased_at IS NOT NULL)
) BEGIN SELECT RAISE(ABORT,'nectar_guard_customer_erased'); END;
CREATE TRIGGER nc_privacy_owned_nc_credit_notes_update BEFORE UPDATE ON nc_credit_notes
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND (
  EXISTS(SELECT 1 FROM nc_customers p0 WHERE p0.id=NEW.customer_id AND p0.erased_at IS NOT NULL)
  OR EXISTS(SELECT 1 FROM nc_invoices p0 JOIN nc_customers p1 ON p1.id=p0.customer_id WHERE p0.id=NEW.invoice_id AND p1.erased_at IS NOT NULL)
  OR EXISTS(SELECT 1 FROM nc_customers p0 WHERE p0.id=OLD.customer_id AND p0.erased_at IS NOT NULL)
  OR EXISTS(SELECT 1 FROM nc_invoices p0 JOIN nc_customers p1 ON p1.id=p0.customer_id WHERE p0.id=OLD.invoice_id AND p1.erased_at IS NOT NULL)
) BEGIN SELECT RAISE(ABORT,'nectar_guard_customer_erased'); END;
CREATE TRIGGER nc_privacy_owned_nc_customers_update BEFORE UPDATE ON nc_customers
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND (
  OLD.erased_at IS NOT NULL
) BEGIN SELECT RAISE(ABORT,'nectar_guard_customer_erased'); END;
CREATE TRIGGER nc_privacy_owned_nc_payments_update BEFORE UPDATE ON nc_payments
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND (
  EXISTS(SELECT 1 FROM nc_customers p0 WHERE p0.id=NEW.customer_id AND p0.erased_at IS NOT NULL)
  OR EXISTS(SELECT 1 FROM nc_customers p0 WHERE p0.id=OLD.customer_id AND p0.erased_at IS NOT NULL)
) BEGIN SELECT RAISE(ABORT,'nectar_guard_customer_erased'); END;
CREATE TRIGGER nc_webhook_customer_updated AFTER UPDATE ON nc_customers
 WHEN (OLD.revision<>NEW.revision) AND NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND EXISTS(SELECT 1 FROM nc_webhook_endpoints WHERE enabled=1) AND NOT EXISTS(SELECT 1 FROM nc_customers WHERE id=NEW.id AND erased_at IS NOT NULL)
 BEGIN
 INSERT INTO nc_webhook_events(id,type,customer_id,subject,payload_json,created_at)
 VALUES(lower(hex(randomblob(16))),'customer.updated',NEW.id,NEW.id,json_object('type','customer.updated','data',json_object('id',NEW.id,'customer_id',NEW.id,'subscription_id',NULL,'invoice_id',NULL,'payment_id',NULL,'credit_note_id',NULL,'status',NULL), 'metadata',json_array(json_object('kind','customer','id',NEW.id,'metadata',json(COALESCE((SELECT metadata_json FROM nc_metadata_revisions WHERE kind='customer' AND record_id=NEW.id ORDER BY revision DESC LIMIT 1),'{}'))),json_object('kind','subscription','id',NULL,'metadata',json(COALESCE((SELECT metadata_json FROM nc_metadata_revisions WHERE kind='subscription' AND record_id=NULL ORDER BY revision DESC LIMIT 1),'{}'))),json_object('kind','invoice','id',NULL,'metadata',json(COALESCE((SELECT metadata_json FROM nc_metadata_revisions WHERE kind='invoice' AND record_id=NULL ORDER BY revision DESC LIMIT 1),'{}'))),json_object('kind','payment','id',NULL,'metadata',json(COALESCE((SELECT metadata_json FROM nc_metadata_revisions WHERE kind='payment' AND record_id=NULL ORDER BY revision DESC LIMIT 1),'{}'))),json_object('kind','credit-note','id',NULL,'metadata',json(COALESCE((SELECT metadata_json FROM nc_metadata_revisions WHERE kind='credit-note' AND record_id=NULL ORDER BY revision DESC LIMIT 1),'{}'))),json_object('kind','credit-notes','objects',json(COALESCE((SELECT json_group_array(json(json_object('kind','credit-note','id',c.id,'metadata',json(COALESCE((SELECT metadata_json FROM nc_metadata_revisions WHERE kind='credit-note' AND record_id=c.id ORDER BY revision DESC LIMIT 1),'{}'))))) FROM nc_credit_notes c WHERE c.invoice_id=NULL),'[]'))),json_object('kind','prices','objects',json(COALESCE((SELECT json_group_array(json(json_object('kind','price','id',p.id,'metadata',json(COALESCE((SELECT metadata_json FROM nc_metadata_revisions WHERE kind='price' AND record_id=p.id ORDER BY revision DESC LIMIT 1),'{}'))))) FROM nc_prices p WHERE p.id IN (SELECT price_id FROM nc_items WHERE subscription_id=NULL UNION SELECT price_id FROM nc_invoice_lines WHERE invoice_id=NULL AND price_id IS NOT NULL)),'[]'))))),CAST(unixepoch('subsec')*1000 AS INTEGER));
 END;
CREATE TRIGGER nc_prices_currency_fixed BEFORE UPDATE OF currency ON nc_prices
WHEN NEW.currency IS NOT OLD.currency
BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_customers_currency_fixed BEFORE UPDATE OF currency ON nc_customers
WHEN NEW.currency IS NOT OLD.currency AND (
 EXISTS(SELECT 1 FROM nc_subscriptions WHERE customer_id=OLD.id) OR
 EXISTS(SELECT 1 FROM nc_invoices WHERE customer_id=OLD.id) OR
 EXISTS(SELECT 1 FROM nc_payments WHERE customer_id=OLD.id) OR
 EXISTS(SELECT 1 FROM nc_charges WHERE customer_id=OLD.id) OR
 EXISTS(SELECT 1 FROM nc_balance_requests WHERE customer_id=OLD.id) OR
 EXISTS(SELECT 1 FROM nc_balance_entries WHERE customer_id=OLD.id))
BEGIN SELECT RAISE(ABORT,'nectar_guard_customer_currency_fixed'); END;
CREATE TRIGGER nc_items_currency_insert BEFORE INSERT ON nc_items
WHEN NOT EXISTS(SELECT 1 FROM nc_subscriptions s JOIN nc_customers c ON c.id=s.customer_id JOIN nc_prices p ON p.id=NEW.price_id WHERE s.id=NEW.subscription_id AND c.currency=p.currency)
BEGIN SELECT RAISE(ABORT,'nectar_guard_currency_mismatch'); END;
CREATE TRIGGER nc_items_currency_update BEFORE UPDATE OF price_id,subscription_id ON nc_items
WHEN NOT EXISTS(SELECT 1 FROM nc_subscriptions s JOIN nc_customers c ON c.id=s.customer_id JOIN nc_prices p ON p.id=NEW.price_id WHERE s.id=NEW.subscription_id AND c.currency=p.currency)
BEGIN SELECT RAISE(ABORT,'nectar_guard_currency_mismatch'); END;
CREATE TRIGGER nc_invoices_currency_insert BEFORE INSERT ON nc_invoices
WHEN NOT EXISTS(SELECT 1 FROM nc_customers c WHERE c.id=NEW.customer_id AND c.currency=NEW.currency)
BEGIN SELECT RAISE(ABORT,'nectar_guard_currency_mismatch'); END;
CREATE TRIGGER nc_invoice_lines_currency_insert BEFORE INSERT ON nc_invoice_lines
WHEN NEW.price_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM nc_prices p JOIN nc_invoices i ON i.id=NEW.invoice_id WHERE p.id=NEW.price_id AND p.currency=i.currency)
BEGIN SELECT RAISE(ABORT,'nectar_guard_currency_mismatch'); END;
CREATE TRIGGER nc_payments_currency_insert BEFORE INSERT ON nc_payments
WHEN NOT EXISTS(SELECT 1 FROM nc_customers c WHERE c.id=NEW.customer_id AND c.currency=NEW.currency)
BEGIN SELECT RAISE(ABORT,'nectar_guard_currency_mismatch'); END;
CREATE TRIGGER nc_payments_currency_fixed BEFORE UPDATE OF currency ON nc_payments
WHEN NEW.currency IS NOT OLD.currency
BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_credit_notes_currency_insert BEFORE INSERT ON nc_credit_notes
WHEN NOT EXISTS(SELECT 1 FROM nc_invoices i WHERE i.id=NEW.invoice_id AND i.customer_id=NEW.customer_id AND i.currency=NEW.currency)
BEGIN SELECT RAISE(ABORT,'nectar_guard_currency_mismatch'); END;
CREATE TRIGGER nc_credit_notes_currency_fixed BEFORE UPDATE OF currency ON nc_credit_notes
WHEN NEW.currency IS NOT OLD.currency
BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_allocations_currency_insert BEFORE INSERT ON nc_allocations
WHEN NOT EXISTS(SELECT 1 FROM nc_payments p JOIN nc_invoices i ON i.id=NEW.invoice_id WHERE p.id=NEW.payment_id AND p.currency=i.currency)
BEGIN SELECT RAISE(ABORT,'nectar_guard_currency_mismatch'); END;
CREATE TRIGGER nc_allocations_currency_update BEFORE UPDATE OF invoice_id,payment_id ON nc_allocations
WHEN NOT EXISTS(SELECT 1 FROM nc_payments p JOIN nc_invoices i ON i.id=NEW.invoice_id WHERE p.id=NEW.payment_id AND p.currency=i.currency)
BEGIN SELECT RAISE(ABORT,'nectar_guard_currency_mismatch'); END;
CREATE TRIGGER nc_charges_currency_insert BEFORE INSERT ON nc_charges
WHEN NOT EXISTS(SELECT 1 FROM nc_customers c WHERE c.id=NEW.customer_id AND c.currency=NEW.currency)
 OR (NEW.price_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM nc_prices p WHERE p.id=NEW.price_id AND p.currency=NEW.currency))
BEGIN SELECT RAISE(ABORT,'nectar_guard_currency_mismatch'); END;
CREATE TRIGGER nc_charges_currency_fixed BEFORE UPDATE OF currency ON nc_charges
WHEN NEW.currency IS NOT OLD.currency
BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_native_collection_currency_payment BEFORE UPDATE ON nc_native_collections
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND NEW.status='collected' AND NOT EXISTS(SELECT 1 FROM nc_payments WHERE id=NEW.payment_id AND lower(currency)=NEW.currency)
BEGIN SELECT RAISE(ABORT,'nectar_guard_currency_mismatch'); END;
CREATE TRIGGER nc_balance_entries_usd_instrument BEFORE INSERT ON nc_balance_entries WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND EXISTS(SELECT 1 FROM nc_customers WHERE id=NEW.customer_id AND currency<>'USD') BEGIN SELECT RAISE(ABORT,'nectar_guard_currency_path_not_supported'); END;
CREATE TRIGGER nc_balance_requests_usd_instrument BEFORE INSERT ON nc_balance_requests WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND EXISTS(SELECT 1 FROM nc_customers WHERE id=NEW.customer_id AND currency<>'USD') BEGIN SELECT RAISE(ABORT,'nectar_guard_currency_path_not_supported'); END;
CREATE TRIGGER nc_write_offs_usd_instrument BEFORE INSERT ON nc_write_offs WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND EXISTS(SELECT 1 FROM nc_customers WHERE id=NEW.customer_id AND currency<>'USD') BEGIN SELECT RAISE(ABORT,'nectar_guard_currency_path_not_supported'); END;
CREATE TRIGGER nc_plan_changes_usd_instrument BEFORE INSERT ON nc_plan_changes WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND EXISTS(SELECT 1 FROM nc_customers WHERE id=NEW.customer_id AND currency<>'USD') BEGIN SELECT RAISE(ABORT,'nectar_guard_currency_path_not_supported'); END;
CREATE TRIGGER nc_usage_corrections_usd_instrument BEFORE INSERT ON nc_usage_corrections WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND EXISTS(SELECT 1 FROM nc_customers WHERE id=NEW.customer_id AND currency<>'USD') BEGIN SELECT RAISE(ABORT,'nectar_guard_currency_path_not_supported'); END;
CREATE TRIGGER nc_customer_hierarchies_usd_instrument BEFORE INSERT ON nc_customer_hierarchies WHEN EXISTS(SELECT 1 FROM nc_customers WHERE id IN (NEW.customer_id,NEW.parent_id) AND currency<>'USD') BEGIN SELECT RAISE(ABORT,'nectar_guard_currency_path_not_supported'); END;
CREATE TRIGGER nc_ach_payment_evidence_source BEFORE INSERT ON nc_ach_payment_evidence
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
 AND (NEW.payment_intent_ref='' OR NEW.charge_ref='' OR NEW.settlement_ref='' OR NEW.last4=''
 OR NOT EXISTS(SELECT 1 FROM nc_payments p JOIN nc_allocations a ON a.payment_id=p.id JOIN nc_invoices i ON i.id=a.invoice_id
 JOIN nc_customers c ON c.id=i.customer_id
 WHERE p.id=NEW.payment_id AND a.id=NEW.allocation_id AND i.id=NEW.invoice_id AND c.id=NEW.customer_id
 AND p.customer_id=c.id AND p.amount_cents=NEW.amount_cents AND a.amount_cents=NEW.amount_cents
 AND lower(p.currency)=NEW.currency AND lower(i.currency)=NEW.currency AND p.method='bank_transfer'
 AND c.erased_at IS NULL AND c.status='active' AND i.status='issued'
 AND p.reference='stripe:'||NEW.account_ref||':'||NEW.payment_intent_ref)
 OR EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN(NEW.customer_id,NEW.invoice_id))
 OR EXISTS(SELECT 1 FROM nc_native_collection_claims WHERE invoice_id=NEW.invoice_id)
 OR EXISTS(SELECT 1 FROM nc_native_collections WHERE account_ref=NEW.account_ref AND (payment_intent_ref=NEW.payment_intent_ref OR charge_ref=NEW.charge_ref)))
BEGIN SELECT RAISE(ABORT,'nectar_guard_ach_payment_evidence_invalid'); END;
CREATE TRIGGER nc_processor_cash_update BEFORE UPDATE ON nc_processor_cash_applications
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
 AND (OLD.id IS NOT NEW.id OR OLD.invoice_id IS NOT NEW.invoice_id OR OLD.customer_id IS NOT NEW.customer_id
 OR OLD.account_ref IS NOT NEW.account_ref OR OLD.stripe_customer_ref IS NOT NEW.stripe_customer_ref OR OLD.transfer_ref IS NOT NEW.transfer_ref
 OR OLD.amount_cents IS NOT NEW.amount_cents OR OLD.currency IS NOT NEW.currency OR OLD.source_hash IS NOT NEW.source_hash OR OLD.claimed_at IS NOT NEW.claimed_at
 OR OLD.status='collected' OR (OLD.payment_intent_ref IS NOT NULL AND OLD.payment_intent_ref IS NOT NEW.payment_intent_ref)
 OR NOT EXISTS(SELECT 1 FROM nc_customers c WHERE c.id=NEW.customer_id AND c.status='active' AND c.erased_at IS NULL)
 OR EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN(NEW.id,NEW.customer_id,NEW.invoice_id))
 OR (NEW.status='collected' AND NOT EXISTS(SELECT 1 FROM nc_payments p JOIN nc_allocations a ON a.payment_id=p.id
   WHERE p.id=NEW.payment_id AND a.id=NEW.allocation_id AND a.invoice_id=NEW.invoice_id AND p.customer_id=NEW.customer_id
   AND p.amount_cents=NEW.amount_cents AND a.amount_cents=NEW.amount_cents AND lower(p.currency)=NEW.currency AND p.method='bank_transfer'
   AND p.reference='stripe:'||NEW.account_ref||':'||NEW.payment_intent_ref)))
BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_partial_fence_nc_credit_notes_update BEFORE UPDATE ON nc_credit_notes
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
 AND EXISTS(SELECT 1 FROM nc_invoice_partial_reservations WHERE invoice_id=NEW.invoice_id)
BEGIN SELECT RAISE(ABORT,'nectar_guard_invoice_partial_reserved'); END;
CREATE TRIGGER nc_privacy_generation_nc_business_update AFTER UPDATE ON nc_business
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE INDEX nc_prices_currency_book ON nc_prices(product_id,currency,version);

-- Daily exchange rates have no incoming foreign keys.
DROP TRIGGER nc_currency_rates_fixed;
DROP TRIGGER nc_currency_rates_keep;
CREATE TABLE nc_currency_rates_next (
 id TEXT PRIMARY KEY,
 currency TEXT NOT NULL CHECK(currency <> 'USD' AND length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]'),
 rate_date TEXT NOT NULL CHECK(length(rate_date)=10 AND date(rate_date)=rate_date),
 usd_per_unit TEXT NOT NULL CHECK(typeof(usd_per_unit)='text' AND CAST(usd_per_unit AS REAL)>0),
 source TEXT NOT NULL CHECK(length(trim(source)) BETWEEN 1 AND 300),
 recorded_by TEXT NOT NULL, recorded_at INTEGER NOT NULL,
 UNIQUE(currency,rate_date)
);
INSERT INTO nc_currency_rates_next(id,currency,rate_date,usd_per_unit,source,recorded_by,recorded_at)
  SELECT id,currency,rate_date,usd_per_unit,source,recorded_by,recorded_at FROM nc_currency_rates;
DROP TABLE nc_currency_rates;
ALTER TABLE nc_currency_rates_next RENAME TO nc_currency_rates;
CREATE TRIGGER nc_currency_rates_fixed BEFORE UPDATE ON nc_currency_rates
BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_currency_rates_keep BEFORE DELETE ON nc_currency_rates
WHEN NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
