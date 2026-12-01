ALTER TABLE nc_billing_notices ADD COLUMN next_attempt_at INTEGER;
DROP INDEX nc_invoice_delivery_queue;
CREATE INDEX nc_invoice_delivery_queue ON nc_billing_notices(status,COALESCE(next_attempt_at,0),prepared_at,id)
  WHERE kind='invoice_issued';
