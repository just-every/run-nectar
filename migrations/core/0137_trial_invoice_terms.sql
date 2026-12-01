ALTER TABLE nc_subscriptions ADD COLUMN trial_invoice_on_terms INTEGER NOT NULL DEFAULT 0
  CHECK(trial_invoice_on_terms IN (0,1)
    AND (trial_invoice_on_terms=0 OR (trial_payment IS 'none' AND trial_end IS NOT NULL)));
