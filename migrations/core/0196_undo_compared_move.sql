-- A subscription imported from Stripe that has not started here is only rated for comparison.
-- Undoing its import takes those comparison bills along. Every other bill stays immutable.
DROP TRIGGER nc_invoices_keep;
CREATE TRIGGER nc_invoices_keep BEFORE DELETE ON nc_invoices
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT (OLD.status IN ('shadow','discarded')
  AND EXISTS(SELECT 1 FROM nc_subscriptions WHERE id=OLD.subscription_id AND created_by='import:stripe' AND billing_mode='shadow'))
BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
DROP TRIGGER nc_lines_keep;
CREATE TRIGGER nc_lines_keep BEFORE DELETE ON nc_invoice_lines
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM nc_invoices i JOIN nc_subscriptions s ON s.id=i.subscription_id
  WHERE i.id=OLD.invoice_id AND i.status IN ('shadow','discarded') AND s.created_by='import:stripe' AND s.billing_mode='shadow')
BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
