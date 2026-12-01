INSERT INTO nc_billing_notice_settings(kind) VALUES ('invoice_issued');
ALTER TABLE nc_billing_notice_settings ADD COLUMN archive_email TEXT NOT NULL DEFAULT '';

ALTER TABLE nc_billing_notices ADD COLUMN delivery_key_hash TEXT;
ALTER TABLE nc_billing_notices ADD COLUMN mail_provider TEXT;
ALTER TABLE nc_billing_notices ADD COLUMN delivered_at INTEGER;
ALTER TABLE nc_billing_notices ADD COLUMN bounced_at INTEGER;
ALTER TABLE nc_billing_notices ADD COLUMN opened_at INTEGER;
CREATE INDEX nc_invoice_delivery_queue ON nc_billing_notices(status,prepared_at,id)
  WHERE kind IN ('invoice_issued','invoice_resend');
CREATE UNIQUE INDEX nc_invoice_delivery_provider ON nc_billing_notices(mail_provider,provider_ref)
  WHERE kind IN ('invoice_issued','invoice_resend') AND provider_ref IS NOT NULL;
