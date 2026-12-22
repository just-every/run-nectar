-- PAY-006: the owner's own switch for payment links that charge real cards.
-- One row means on, for one Stripe account and one key. Both archive policies
-- leave this table out, so a restored store starts with live links off.
CREATE TABLE IF NOT EXISTS nc_live_payment_links (
  singleton INTEGER PRIMARY KEY CHECK (singleton=1),
  id TEXT NOT NULL UNIQUE,
  account_ref TEXT NOT NULL,
  key_ref TEXT NOT NULL,
  created_by TEXT NOT NULL,
  factor_ref TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
