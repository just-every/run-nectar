-- A trial notice belongs to a subscription event before any invoice exists.
CREATE TABLE nc_billing_notices_next(
 id TEXT PRIMARY KEY,kind TEXT NOT NULL,invoice_id TEXT REFERENCES nc_invoices(id),
 subscription_id TEXT REFERENCES nc_subscriptions(id),
 customer_id TEXT NOT NULL REFERENCES nc_customers(id),event_key TEXT NOT NULL,
 recipient TEXT NOT NULL,language TEXT NOT NULL,amount_cents INTEGER,
 basis_hash TEXT NOT NULL,status TEXT NOT NULL,prepared_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,
 claimed_at INTEGER,finished_at INTEGER,provider_ref TEXT,UNIQUE(kind,event_key),
 CHECK ((kind='trial_ending' AND subscription_id IS NOT NULL AND invoice_id IS NULL AND amount_cents IS NULL)
     OR (kind<>'trial_ending' AND invoice_id IS NOT NULL AND subscription_id IS NULL AND amount_cents IS NOT NULL))
);
INSERT INTO nc_billing_notices_next(id,kind,invoice_id,customer_id,event_key,recipient,language,amount_cents,basis_hash,status,prepared_at,expires_at,claimed_at,finished_at,provider_ref)
 SELECT id,kind,invoice_id,customer_id,event_key,recipient,language,amount_cents,basis_hash,status,prepared_at,expires_at,claimed_at,finished_at,provider_ref FROM nc_billing_notices;
CREATE TABLE nc_billing_notice_authority_next(
 id TEXT PRIMARY KEY REFERENCES nc_billing_notices_next(id),customer_id TEXT NOT NULL REFERENCES nc_customers(id),
 owner_session_id TEXT NOT NULL,basis_json TEXT NOT NULL,subject TEXT NOT NULL,body TEXT NOT NULL
);
INSERT INTO nc_billing_notice_authority_next SELECT id,customer_id,owner_session_id,basis_json,subject,body FROM nc_billing_notice_authority;
DROP TABLE nc_billing_notice_authority;
DROP TABLE nc_billing_notices;
ALTER TABLE nc_billing_notices_next RENAME TO nc_billing_notices;
ALTER TABLE nc_billing_notice_authority_next RENAME TO nc_billing_notice_authority;

CREATE TRIGGER nc_billing_notices_generation_insert AFTER INSERT ON nc_billing_notices BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_billing_notices_generation_update AFTER UPDATE ON nc_billing_notices BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_billing_notices_generation_delete AFTER DELETE ON nc_billing_notices BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_billing_notice_authority_generation_insert AFTER INSERT ON nc_billing_notice_authority BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_billing_notice_authority_generation_update AFTER UPDATE ON nc_billing_notice_authority BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_billing_notice_authority_generation_delete AFTER DELETE ON nc_billing_notice_authority BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;

-- Erasure removes local copies and fences a capture racing with the erasure.
CREATE TRIGGER nc_trial_notice_outbox_claim BEFORE INSERT ON rer_mail_development_outbox
 WHEN json_extract(NEW.message,'$.deliveryId') GLOB 'trial-ending-notice-*'
 AND NOT EXISTS(SELECT 1 FROM nc_billing_notices WHERE id=substr(json_extract(NEW.message,'$.deliveryId'),length('trial-ending-notice-')+1)
   AND kind='trial_ending' AND status='sending')
 BEGIN SELECT RAISE(ABORT,'trial_notice_claim_required'); END;
CREATE TRIGGER nc_trial_notice_outbox_delete AFTER DELETE ON nc_billing_notices WHEN OLD.kind='trial_ending'
 BEGIN DELETE FROM rer_mail_development_outbox WHERE json_extract(message,'$.deliveryId')='trial-ending-notice-'||OLD.id; END;
