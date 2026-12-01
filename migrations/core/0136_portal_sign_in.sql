-- Runtime email proofs. Only a digest reaches this table, and no row is portable.
CREATE TABLE nc_portal_sign_in_links (
 token_hash TEXT PRIMARY KEY,
 customer_id TEXT NOT NULL REFERENCES nc_customers(id),
 recipient TEXT NOT NULL COLLATE NOCASE,
 origin TEXT NOT NULL,
 policy_revision TEXT NOT NULL,
 issued_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL,
 sent_at INTEGER,
 redeemed_at INTEGER
);
CREATE INDEX nc_portal_sign_in_expiry ON nc_portal_sign_in_links(expires_at);
CREATE INDEX nc_portal_sign_in_recipient ON nc_portal_sign_in_links(recipient,issued_at);
CREATE INDEX nc_portal_sign_in_customer ON nc_portal_sign_in_links(customer_id);
CREATE INDEX nc_portal_billing_email ON nc_customers(billing_email COLLATE NOCASE) WHERE erased_at IS NULL;
CREATE INDEX nc_portal_contact_email ON nc_contacts(email COLLATE NOCASE) WHERE role='billing';

CREATE TRIGGER nc_portal_sign_in_generation_insert AFTER INSERT ON nc_portal_sign_in_links
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_portal_sign_in_generation_update AFTER UPDATE ON nc_portal_sign_in_links
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_portal_sign_in_generation_delete AFTER DELETE ON nc_portal_sign_in_links
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
