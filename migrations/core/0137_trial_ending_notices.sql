-- A trial notice belongs to a subscription event before any invoice exists.
-- Keep the invoice notice schema intact so existing archives can restore.
CREATE TABLE nc_trial_ending_notices(
 id TEXT PRIMARY KEY,subscription_id TEXT NOT NULL REFERENCES nc_subscriptions(id),
 customer_id TEXT NOT NULL REFERENCES nc_customers(id),event_key TEXT NOT NULL,
 recipient TEXT NOT NULL,language TEXT NOT NULL,
 basis_hash TEXT NOT NULL,status TEXT NOT NULL,prepared_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,
 claimed_at INTEGER,finished_at INTEGER,provider_ref TEXT,
 CHECK (status<>'superseded' OR claimed_at IS NULL)
);
CREATE UNIQUE INDEX nc_trial_ending_notice_event ON nc_trial_ending_notices(event_key) WHERE status<>'superseded';
CREATE TABLE nc_trial_ending_notice_authority(
 id TEXT PRIMARY KEY REFERENCES nc_trial_ending_notices(id),customer_id TEXT NOT NULL REFERENCES nc_customers(id),
 owner_session_id TEXT NOT NULL,basis_json TEXT NOT NULL,subject TEXT NOT NULL,body TEXT NOT NULL
);

CREATE TRIGGER nc_trial_ending_notices_generation_insert AFTER INSERT ON nc_trial_ending_notices BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_trial_ending_notices_generation_update AFTER UPDATE ON nc_trial_ending_notices BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_trial_ending_notices_generation_delete AFTER DELETE ON nc_trial_ending_notices BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_trial_ending_notice_authority_generation_insert AFTER INSERT ON nc_trial_ending_notice_authority BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_trial_ending_notice_authority_generation_update AFTER UPDATE ON nc_trial_ending_notice_authority BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_trial_ending_notice_authority_generation_delete AFTER DELETE ON nc_trial_ending_notice_authority BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;

-- Erasure removes local copies and fences a capture racing with the erasure.
CREATE TRIGGER nc_trial_notice_outbox_claim BEFORE INSERT ON rer_mail_development_outbox
 WHEN json_extract(NEW.message,'$.deliveryId') GLOB 'trial-ending-notice-*'
 AND NOT EXISTS(SELECT 1 FROM nc_trial_ending_notices WHERE id=substr(json_extract(NEW.message,'$.deliveryId'),length('trial-ending-notice-')+1)
   AND status='sending')
 BEGIN SELECT RAISE(ABORT,'trial_notice_claim_required'); END;
CREATE TRIGGER nc_trial_notice_outbox_delete AFTER DELETE ON nc_trial_ending_notices
 BEGIN DELETE FROM rer_mail_development_outbox WHERE json_extract(message,'$.deliveryId')='trial-ending-notice-'||OLD.id; END;
