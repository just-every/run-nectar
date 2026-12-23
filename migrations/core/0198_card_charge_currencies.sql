-- Let the owner charge a saved card for a bill in Australian or New Zealand dollars. Only the currency CHECK of the
-- card charges widens. SQLite cannot change a CHECK in place, so the table is rebuilt as in 0083: every row, index and
-- trigger is kept with its definition as of 0197. The views and triggers of other tables that read this one are
-- dropped for the rename and restored word for word.
PRAGMA defer_foreign_keys=ON;
DROP TRIGGER nc_native_collection_claim_source;
DROP TRIGGER nc_native_method_removal_claim;
DROP TRIGGER nc_ach_payment_evidence_source;
DROP TRIGGER nc_native_refund_date;
DROP VIEW nc_cash_refund_evidence;
DROP VIEW nc_original_method_refunds;
CREATE TABLE nc_native_collections_next (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES nc_invoices(id),
  customer_id TEXT NOT NULL REFERENCES nc_customers(id),
  account_ref TEXT NOT NULL,
  stripe_customer_ref TEXT NOT NULL,
  payment_method_ref TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','claimed','uncertain','declined','customer_action_required','collected')),
  basis_json TEXT NOT NULL CHECK(json_valid(basis_json)),
  basis_hash TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK(typeof(amount_cents)='integer' AND amount_cents BETWEEN 50 AND 99999999),
  currency TEXT NOT NULL CHECK(currency IN ('usd','cad','eur','gbp','aud','nzd')),
  prepared_by TEXT NOT NULL,
  prepared_at INTEGER NOT NULL,
  claimed_by TEXT,
  claimed_at INTEGER,
  reconciled_at INTEGER,
  payment_intent_ref TEXT,
  charge_ref TEXT,
  proof_json TEXT CHECK(proof_json IS NULL OR json_valid(proof_json)),
  payment_id TEXT REFERENCES nc_payments(id),
  allocation_id TEXT REFERENCES nc_allocations(id),
  error_code TEXT,
  revision TEXT NOT NULL,
  CHECK(status NOT IN ('declined','customer_action_required') OR (payment_intent_ref IS NOT NULL AND error_code IS NOT NULL AND proof_json IS NOT NULL)),
  CHECK(status<>'collected' OR (payment_intent_ref IS NOT NULL AND charge_ref IS NOT NULL AND proof_json IS NOT NULL AND payment_id IS NOT NULL AND allocation_id IS NOT NULL))
);
INSERT INTO nc_native_collections_next(id,invoice_id,customer_id,account_ref,stripe_customer_ref,payment_method_ref,status,basis_json,basis_hash,amount_cents,currency,prepared_by,prepared_at,claimed_by,claimed_at,reconciled_at,payment_intent_ref,charge_ref,proof_json,payment_id,allocation_id,error_code,revision) SELECT id,invoice_id,customer_id,account_ref,stripe_customer_ref,payment_method_ref,status,basis_json,basis_hash,amount_cents,currency,prepared_by,prepared_at,claimed_by,claimed_at,reconciled_at,payment_intent_ref,charge_ref,proof_json,payment_id,allocation_id,error_code,revision FROM nc_native_collections;
DROP TABLE nc_native_collections;
ALTER TABLE nc_native_collections_next RENAME TO nc_native_collections;
CREATE INDEX nc_native_collections_customer ON nc_native_collections(customer_id,prepared_at,id);
CREATE UNIQUE INDEX nc_native_collections_intent ON nc_native_collections(account_ref,payment_intent_ref) WHERE payment_intent_ref IS NOT NULL AND payment_intent_ref<>'';
CREATE UNIQUE INDEX nc_native_collections_charge ON nc_native_collections(account_ref,charge_ref) WHERE charge_ref IS NOT NULL AND charge_ref<>'';
CREATE TRIGGER nc_native_collection_source BEFORE INSERT ON nc_native_collections
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND (NEW.status<>'pending' OR NOT EXISTS(SELECT 1 FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id
 WHERE i.id=NEW.invoice_id AND i.customer_id=NEW.customer_id AND i.status='issued' AND c.status='active' AND c.erased_at IS NULL
 AND json_extract(NEW.basis_json,'$.sourceFingerprint')=i.source_fingerprint AND json_extract(NEW.basis_json,'$.customerRevision')=c.revision
 AND json_extract(NEW.basis_json,'$.amountCents')=NEW.amount_cents AND json_extract(NEW.basis_json,'$.accountRef')=NEW.account_ref))
BEGIN SELECT RAISE(ABORT,'nectar_guard_native_collection_source_changed'); END;
CREATE TRIGGER nc_native_collection_payment BEFORE UPDATE ON nc_native_collections
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
 AND NEW.status='collected' AND NOT EXISTS(SELECT 1 FROM nc_payments p JOIN nc_allocations a ON a.payment_id=p.id
 WHERE p.id=NEW.payment_id AND a.id=NEW.allocation_id AND p.customer_id=NEW.customer_id AND a.invoice_id=NEW.invoice_id
 AND p.amount_cents=NEW.amount_cents AND a.amount_cents=NEW.amount_cents AND p.method='card_external')
BEGIN SELECT RAISE(ABORT,'nectar_guard_native_collection_payment_mismatch'); END;
CREATE TRIGGER nc_native_collections_keep BEFORE DELETE ON nc_native_collections
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_native_collections_customer_insert BEFORE INSERT ON nc_native_collections
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND (NOT EXISTS(SELECT 1 FROM nc_customers WHERE id=NEW.customer_id AND erased_at IS NULL AND status='active')
 OR EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (NEW.customer_id,NEW.invoice_id)))
BEGIN SELECT RAISE(ABORT,'nectar_guard_customer_erased'); END;
CREATE TRIGGER nc_native_collections_customer_update BEFORE UPDATE ON nc_native_collections
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND (NOT EXISTS(SELECT 1 FROM nc_customers WHERE id=NEW.customer_id AND erased_at IS NULL AND status='active')
 OR EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (NEW.customer_id,NEW.invoice_id)))
BEGIN SELECT RAISE(ABORT,'nectar_guard_customer_erased'); END;
CREATE TRIGGER nc_native_collections_generation_insert AFTER INSERT ON nc_native_collections
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_native_collections_generation_update AFTER UPDATE ON nc_native_collections
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_native_collections_generation_delete AFTER DELETE ON nc_native_collections
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_native_collection_currency_insert BEFORE INSERT ON nc_native_collections
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND (NOT EXISTS(SELECT 1 FROM nc_invoices WHERE id=NEW.invoice_id AND lower(currency)=NEW.currency)
 OR json_extract(NEW.basis_json,'$.currency') IS NOT NEW.currency)
BEGIN SELECT RAISE(ABORT,'nectar_guard_currency_mismatch'); END;
CREATE TRIGGER nc_webhook_payment_method AFTER INSERT ON nc_native_collections BEGIN
INSERT INTO nc_webhook_events(id,type,customer_id,subject,payload_json,created_at)
 SELECT lower(hex(randomblob(16))),'payment_method.observed',NEW.customer_id,NEW.id,json_object('type','payment_method.observed','data',json_object('id',NEW.id,'customer_id',NEW.customer_id,'invoice_id',NEW.invoice_id,'payment_method_ref',NEW.payment_method_ref),'metadata',json_array(json_object('kind','customer','id',NEW.customer_id,'metadata',json(COALESCE((SELECT metadata_json FROM nc_metadata_revisions WHERE kind='customer' AND record_id=NEW.customer_id ORDER BY revision DESC LIMIT 1),'{}'))),json_object('kind','subscription','id',(SELECT subscription_id FROM nc_invoices WHERE id=NEW.invoice_id),'metadata',json(COALESCE((SELECT metadata_json FROM nc_metadata_revisions WHERE kind='subscription' AND record_id=(SELECT subscription_id FROM nc_invoices WHERE id=NEW.invoice_id) ORDER BY revision DESC LIMIT 1),'{}'))),json_object('kind','invoice','id',NEW.invoice_id,'metadata',json(COALESCE((SELECT metadata_json FROM nc_metadata_revisions WHERE kind='invoice' AND record_id=NEW.invoice_id ORDER BY revision DESC LIMIT 1),'{}'))),json_object('kind','payment','id',NULL,'metadata',json(COALESCE((SELECT metadata_json FROM nc_metadata_revisions WHERE kind='payment' AND record_id=NULL ORDER BY revision DESC LIMIT 1),'{}'))),json_object('kind','credit-note','id',NULL,'metadata',json(COALESCE((SELECT metadata_json FROM nc_metadata_revisions WHERE kind='credit-note' AND record_id=NULL ORDER BY revision DESC LIMIT 1),'{}'))),json_object('kind','credit-notes','objects',json(COALESCE((SELECT json_group_array(json(json_object('kind','credit-note','id',cn.id,'metadata',json(COALESCE((SELECT metadata_json FROM nc_metadata_revisions WHERE kind='credit-note' AND record_id=cn.id ORDER BY revision DESC LIMIT 1),'{}'))))) FROM nc_credit_notes cn WHERE cn.invoice_id=NEW.invoice_id),'[]'))),json_object('kind','prices','objects',json(COALESCE((SELECT json_group_array(json(json_object('kind','price','id',p.id,'metadata',json(COALESCE((SELECT metadata_json FROM nc_metadata_revisions WHERE kind='price' AND record_id=p.id ORDER BY revision DESC LIMIT 1),'{}'))))) FROM nc_prices p WHERE p.id IN(SELECT price_id FROM nc_items WHERE subscription_id=(SELECT subscription_id FROM nc_invoices WHERE id=NEW.invoice_id) UNION SELECT price_id FROM nc_invoice_lines WHERE invoice_id=NEW.invoice_id AND price_id IS NOT NULL)),'[]'))))),CAST(unixepoch('subsec')*1000 AS INTEGER)
 WHERE (1) AND EXISTS(SELECT 1 FROM nc_webhook_endpoints WHERE enabled=1) AND NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND NOT EXISTS(SELECT 1 FROM nc_customers WHERE id=NEW.customer_id AND erased_at IS NOT NULL);
END;
CREATE TRIGGER nc_webhook_payment_outcome AFTER UPDATE ON nc_native_collections WHEN OLD.status<>NEW.status AND NEW.status IN ('declined','customer_action_required','uncertain') BEGIN
INSERT INTO nc_webhook_events(id,type,customer_id,subject,payload_json,created_at)
 SELECT lower(hex(randomblob(16))),CASE WHEN NEW.status='uncertain' THEN 'payment.uncertain' ELSE 'payment.failed' END,NEW.customer_id,NEW.id,json_object('type',CASE WHEN NEW.status='uncertain' THEN 'payment.uncertain' ELSE 'payment.failed' END,'data',json_object('id',NEW.id,'customer_id',NEW.customer_id,'invoice_id',NEW.invoice_id,'status',NEW.status,'error_code',NEW.error_code,'amount_cents',NEW.amount_cents),'metadata',json_array(json_object('kind','customer','id',NEW.customer_id,'metadata',json(COALESCE((SELECT metadata_json FROM nc_metadata_revisions WHERE kind='customer' AND record_id=NEW.customer_id ORDER BY revision DESC LIMIT 1),'{}'))),json_object('kind','subscription','id',(SELECT subscription_id FROM nc_invoices WHERE id=NEW.invoice_id),'metadata',json(COALESCE((SELECT metadata_json FROM nc_metadata_revisions WHERE kind='subscription' AND record_id=(SELECT subscription_id FROM nc_invoices WHERE id=NEW.invoice_id) ORDER BY revision DESC LIMIT 1),'{}'))),json_object('kind','invoice','id',NEW.invoice_id,'metadata',json(COALESCE((SELECT metadata_json FROM nc_metadata_revisions WHERE kind='invoice' AND record_id=NEW.invoice_id ORDER BY revision DESC LIMIT 1),'{}'))),json_object('kind','payment','id',NULL,'metadata',json(COALESCE((SELECT metadata_json FROM nc_metadata_revisions WHERE kind='payment' AND record_id=NULL ORDER BY revision DESC LIMIT 1),'{}'))),json_object('kind','credit-note','id',NULL,'metadata',json(COALESCE((SELECT metadata_json FROM nc_metadata_revisions WHERE kind='credit-note' AND record_id=NULL ORDER BY revision DESC LIMIT 1),'{}'))),json_object('kind','credit-notes','objects',json(COALESCE((SELECT json_group_array(json(json_object('kind','credit-note','id',cn.id,'metadata',json(COALESCE((SELECT metadata_json FROM nc_metadata_revisions WHERE kind='credit-note' AND record_id=cn.id ORDER BY revision DESC LIMIT 1),'{}'))))) FROM nc_credit_notes cn WHERE cn.invoice_id=NEW.invoice_id),'[]'))),json_object('kind','prices','objects',json(COALESCE((SELECT json_group_array(json(json_object('kind','price','id',p.id,'metadata',json(COALESCE((SELECT metadata_json FROM nc_metadata_revisions WHERE kind='price' AND record_id=p.id ORDER BY revision DESC LIMIT 1),'{}'))))) FROM nc_prices p WHERE p.id IN(SELECT price_id FROM nc_items WHERE subscription_id=(SELECT subscription_id FROM nc_invoices WHERE id=NEW.invoice_id) UNION SELECT price_id FROM nc_invoice_lines WHERE invoice_id=NEW.invoice_id AND price_id IS NOT NULL)),'[]'))))),CAST(unixepoch('subsec')*1000 AS INTEGER)
 WHERE (1) AND EXISTS(SELECT 1 FROM nc_webhook_endpoints WHERE enabled=1) AND NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND NOT EXISTS(SELECT 1 FROM nc_customers WHERE id=NEW.customer_id AND erased_at IS NOT NULL);
END;
CREATE TRIGGER nc_native_collection_basis BEFORE UPDATE ON nc_native_collections
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND (OLD.id IS NOT NEW.id OR OLD.invoice_id IS NOT NEW.invoice_id OR OLD.customer_id IS NOT NEW.customer_id
 OR OLD.account_ref IS NOT NEW.account_ref OR OLD.stripe_customer_ref IS NOT NEW.stripe_customer_ref OR OLD.payment_method_ref IS NOT NEW.payment_method_ref
 OR OLD.basis_json IS NOT NEW.basis_json OR OLD.basis_hash IS NOT NEW.basis_hash OR OLD.amount_cents IS NOT NEW.amount_cents OR OLD.currency IS NOT NEW.currency
 OR OLD.prepared_by IS NOT NEW.prepared_by OR OLD.prepared_at IS NOT NEW.prepared_at OR (OLD.status IN ('collected','declined','customer_action_required') AND NOT (OLD.status='declined' AND NEW.status='claimed' AND EXISTS(SELECT 1 FROM nc_native_reconfirmations r JOIN nc_native_reconfirmation_authority a ON a.id=r.id WHERE r.collection_id=OLD.id AND r.original_revision=OLD.revision AND r.claimed_at IS NOT NULL AND r.payment_intent_ref=OLD.payment_intent_ref)))
 OR (OLD.payment_intent_ref IS NOT NULL AND OLD.payment_intent_ref IS NOT NEW.payment_intent_ref)
 OR (OLD.charge_ref IS NOT NULL AND OLD.charge_ref IS NOT NEW.charge_ref)
 OR NOT(OLD.status=NEW.status OR (OLD.status='declined' AND NEW.status='claimed' AND EXISTS(SELECT 1 FROM nc_native_reconfirmations r JOIN nc_native_reconfirmation_authority a ON a.id=r.id WHERE r.collection_id=OLD.id AND r.original_revision=OLD.revision AND r.claimed_at IS NOT NULL AND r.payment_intent_ref=OLD.payment_intent_ref)) OR (OLD.status='pending' AND NEW.status='claimed') OR (OLD.status IN ('claimed','uncertain') AND NEW.status IN ('uncertain','declined','customer_action_required','collected')))
 OR (NEW.status<>'pending' AND NOT EXISTS(SELECT 1 FROM nc_native_collection_claims WHERE request_id=NEW.id AND invoice_id=NEW.invoice_id)))
BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_partial_fence_nc_native_collections_insert BEFORE INSERT ON nc_native_collections
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
 AND EXISTS(SELECT 1 FROM nc_invoice_partial_reservations WHERE invoice_id=NEW.invoice_id)
BEGIN SELECT RAISE(ABORT,'nectar_guard_invoice_partial_reserved'); END;
CREATE TRIGGER nc_partial_fence_nc_native_collections_update BEFORE UPDATE ON nc_native_collections
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
 AND EXISTS(SELECT 1 FROM nc_invoice_partial_reservations WHERE invoice_id=NEW.invoice_id)
BEGIN SELECT RAISE(ABORT,'nectar_guard_invoice_partial_reserved'); END;
CREATE TRIGGER nc_native_collection_currency_payment BEFORE UPDATE ON nc_native_collections
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND NEW.status='collected' AND NOT EXISTS(SELECT 1 FROM nc_payments WHERE id=NEW.payment_id AND lower(currency)=NEW.currency)
BEGIN SELECT RAISE(ABORT,'nectar_guard_currency_mismatch'); END;
CREATE INDEX nc_refund_collection_payment ON nc_native_collections(payment_id) WHERE status='collected';
CREATE VIEW nc_original_method_refunds AS
  SELECT r.id AS native_id, NULL AS transaction_id, r.refund_ref, r.customer_id,
    COALESCE(n.account_ref,json_extract(r.proof_json,'$.accountRef')) AS account_ref,
    r.amount_cents AS amount, p.currency, r.completed_at AS at, 2 AS priority,
    r.payment_id,r.invoice_id,NULL AS refunded_on
  FROM nc_invoice_refunds r JOIN nc_payments p ON p.id=r.payment_id
  LEFT JOIN nc_native_collections n ON n.payment_id=r.payment_id AND n.status='collected'
  WHERE r.status='completed' AND r.destination='original'
  UNION ALL
  SELECT r.id,NULL,r.refund_ref,r.customer_id,COALESCE(n.account_ref,json_extract(r.proof_json,'$.accountRef')),
    r.amount_cents,p.currency,c.issued_at,1,r.payment_id,r.purchase_invoice_id,r.refunded_on
  FROM nc_prepaid_refunds r JOIN nc_payments p ON p.id=r.payment_id JOIN nc_credit_notes c ON c.id=r.credit_id
  LEFT JOIN nc_native_collections n ON n.payment_id=r.payment_id AND n.status='collected'
  WHERE r.status='refunded';
CREATE VIEW nc_cash_refund_evidence AS
  SELECT * FROM nc_original_method_refunds
  UNION ALL
  SELECT r.id,NULL,r.refund_ref,r.customer_id,r.account_ref,r.amount_cents,upper(r.currency),r.completed_at,1,NULL,NULL,NULL
  FROM nc_processor_cash_returns r WHERE r.status='succeeded' AND r.refund_ref IS NOT NULL
  UNION ALL
  SELECT NULL,t.id,t.source_ref,t.customer_id,t.account_ref,-t.amount_cents,upper(t.currency),t.occurred_at,3,
    t.payment_id,t.invoice_id,NULL
  FROM nc_processor_refund_debits t;
CREATE TRIGGER nc_native_collection_claim_source BEFORE INSERT ON nc_native_collection_claims
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND NOT EXISTS(SELECT 1 FROM nc_native_collections r JOIN nc_invoices i ON i.id=r.invoice_id JOIN nc_customers c ON c.id=r.customer_id
 WHERE r.id=NEW.request_id AND r.invoice_id=NEW.invoice_id AND r.customer_id=NEW.customer_id AND r.account_ref=NEW.account_ref
 AND json_extract(r.basis_json,'$.key')=NEW.intent_key AND r.status='pending' AND i.status='issued' AND c.erased_at IS NULL AND c.status='active')
BEGIN SELECT RAISE(ABORT,'nectar_guard_native_collection_source_changed'); END;
CREATE TRIGGER nc_native_method_removal_claim BEFORE INSERT ON nc_native_collection_claims
WHEN NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND EXISTS(SELECT 1 FROM nc_native_collections n JOIN nc_portal_method_action_history h
 ON h.account_ref=n.account_ref AND h.customer_ref=n.stripe_customer_ref AND h.method_ref=n.payment_method_ref
 WHERE n.id=NEW.request_id AND h.operation='remove' AND h.status IN ('uncertain','complete'))
BEGIN SELECT RAISE(ABORT,'nectar_guard_payment_method_removal_claimed'); END;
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
CREATE TRIGGER nc_native_refund_date AFTER INSERT ON nc_audit
WHEN NEW.action IN ('invoice.refund.complete','prepaid.refund.complete')
  AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
BEGIN
  INSERT INTO nc_processor_refund_dates(account_ref,refund_ref,customer_id,effective_at,source)
    SELECT account_ref,refund_ref,customer_id,at,'native' FROM nc_original_method_refunds
    WHERE native_id=NEW.subject AND account_ref<>'' AND refund_ref<>'' AND at IS NOT NULL
    ON CONFLICT(account_ref,refund_ref) DO NOTHING;
END;
-- The rename satisfies every reference to the dropped table, which the deferred counter cannot see. Prove it on the
-- rebuilt table and the two tables that refer to it, then let the counter go.
INSERT INTO nc_guard(code,ok) SELECT 'card_charge_currency_foreign_keys',CASE WHEN EXISTS(SELECT 1 FROM pragma_foreign_key_check('nc_native_collections'))
 OR EXISTS(SELECT 1 FROM pragma_foreign_key_check('nc_native_collection_claims')) OR EXISTS(SELECT 1 FROM pragma_foreign_key_check('nc_native_reconfirmations')) THEN 0 ELSE 1 END;
DELETE FROM nc_guard;
PRAGMA defer_foreign_keys=OFF;
