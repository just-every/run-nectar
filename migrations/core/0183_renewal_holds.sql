-- One review of one upcoming boundary. Only the two explicit dispositions
-- below close the review. No deadline, provider credential or debit grant.
CREATE TABLE nc_renewal_holds (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES nc_customers(id),
  customer_revision TEXT NOT NULL,
  subscription_id TEXT NOT NULL REFERENCES nc_subscriptions(id),
  subscription_revision TEXT NOT NULL,
  term_id TEXT NOT NULL REFERENCES nc_renewal_terms(id),
  term_revision TEXT NOT NULL,
  cycle INTEGER NOT NULL,
  renewal_date TEXT NOT NULL,
  invoice_id TEXT NOT NULL REFERENCES nc_invoices(id),
  receipt_id TEXT NOT NULL REFERENCES nc_payment_receipts(id),
  instruction TEXT NOT NULL,
  held_by TEXT NOT NULL REFERENCES nc_members(id),
  held_at INTEGER NOT NULL,
  held_subscription_revision TEXT NOT NULL,
  held_term_revision TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('held','nonrenewal','restored')),
  resolved_by TEXT REFERENCES nc_members(id),
  resolved_at INTEGER,
  evidence TEXT,
  CHECK((status='held' AND resolved_at IS NULL AND resolved_by IS NULL AND evidence IS NULL)
    OR (status<>'held' AND resolved_at IS NOT NULL AND resolved_by IS NOT NULL AND evidence IS NOT NULL))
);
CREATE UNIQUE INDEX nc_renewal_stop ON nc_renewal_holds(subscription_id) WHERE status<>'restored';
CREATE INDEX nc_renewal_reviews ON nc_renewal_holds(term_id,cycle);

-- Preserve the paid boundary even for an already prepared replacement term,
-- a win-back or a stale worker. The normal end event remains possible once
-- staff confirm nonrenewal. Customer cancellation can always turn renewal off.
CREATE TRIGGER nc_renewal_hold_service BEFORE UPDATE OF end_date ON nc_subscriptions
WHEN EXISTS(SELECT 1 FROM nc_renewal_holds h WHERE h.subscription_id=OLD.id AND h.status<>'restored'
  AND NEW.end_date IS NOT h.renewal_date)
AND NOT EXISTS(SELECT 1 FROM nc_privacy_context)
BEGIN SELECT RAISE(ABORT,'nectar_guard_renewal_held'); END;

CREATE TRIGGER nc_renewal_hold_term BEFORE UPDATE ON nc_renewal_terms
WHEN EXISTS(SELECT 1 FROM nc_renewal_holds h WHERE h.subscription_id=OLD.subscription_id AND h.status<>'restored'
  AND ((NEW.status='active' AND (NEW.id<>h.term_id OR NEW.auto_renew<>0))
    OR (OLD.id=h.term_id AND (NEW.status='superseded' OR (h.status='held' AND NEW.status<>'active')))))
AND NOT EXISTS(SELECT 1 FROM nc_privacy_context)
BEGIN SELECT RAISE(ABORT,'nectar_guard_renewal_held'); END;

CREATE TRIGGER nc_renewal_hold_new_term BEFORE INSERT ON nc_renewal_terms
WHEN NEW.status='active' AND EXISTS(SELECT 1 FROM nc_renewal_holds h WHERE h.subscription_id=NEW.subscription_id AND h.status<>'restored')
AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
BEGIN SELECT RAISE(ABORT,'nectar_guard_renewal_held'); END;

-- A precomputed draft can race a hold. Collection and retries require an
-- issued invoice. Fence both routes into issued custody in the write itself.
CREATE TRIGGER nc_renewal_hold_invoice BEFORE UPDATE OF status ON nc_invoices
WHEN NEW.invoice_kind='recurring' AND NEW.status IN ('approved','issued')
AND EXISTS(SELECT 1 FROM nc_renewal_holds h WHERE h.subscription_id=NEW.subscription_id AND h.status<>'restored' AND NEW.period_end>h.renewal_date)
BEGIN SELECT RAISE(ABORT,'nectar_guard_renewal_held'); END;
CREATE TRIGGER nc_renewal_hold_issue BEFORE INSERT ON nc_invoices
WHEN NEW.invoice_kind='recurring' AND NEW.status IN ('approved','issued')
AND EXISTS(SELECT 1 FROM nc_renewal_holds h WHERE h.subscription_id=NEW.subscription_id AND h.status<>'restored' AND NEW.period_end>h.renewal_date)
AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
BEGIN SELECT RAISE(ABORT,'nectar_guard_renewal_held'); END;

CREATE TRIGGER nc_renewal_holds_generation_insert AFTER INSERT ON nc_renewal_holds BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_renewal_holds_generation_update AFTER UPDATE ON nc_renewal_holds BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_renewal_holds_generation_delete AFTER DELETE ON nc_renewal_holds BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;

-- A consolidated bill claims a child's draft without issuing the child.
CREATE TRIGGER nc_renewal_hold_consolidation BEFORE INSERT ON nc_hierarchy_consumed
WHEN EXISTS(SELECT 1 FROM nc_renewal_holds h JOIN nc_invoices i ON i.subscription_id=h.subscription_id
  WHERE i.id=NEW.source_invoice_id AND h.status<>'restored' AND i.period_end>h.renewal_date)
AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
BEGIN SELECT RAISE(ABORT,'nectar_guard_renewal_held'); END;

CREATE TRIGGER nc_guard_renewal_review BEFORE INSERT ON nc_guard
WHEN NEW.ok IS NOT 1 AND NEW.code='renewal_review_changed'
BEGIN SELECT RAISE(ABORT,'nectar_guard_renewal_review_changed'); END;

-- Keep the original decision and its evidence immutable outside native
-- privacy removal and archive replay. Resolution appends evidence once.
CREATE TRIGGER nc_renewal_hold_custody BEFORE UPDATE ON nc_renewal_holds
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context)
AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
AND (OLD.status<>'held' OR NEW.status='held' OR OLD.id<>NEW.id
  OR OLD.customer_id<>NEW.customer_id OR OLD.customer_revision<>NEW.customer_revision
  OR OLD.subscription_id<>NEW.subscription_id OR OLD.subscription_revision<>NEW.subscription_revision
  OR OLD.term_id<>NEW.term_id OR OLD.term_revision<>NEW.term_revision
  OR OLD.cycle<>NEW.cycle OR OLD.renewal_date<>NEW.renewal_date
  OR OLD.invoice_id<>NEW.invoice_id OR OLD.receipt_id<>NEW.receipt_id
  OR OLD.instruction<>NEW.instruction OR OLD.held_by<>NEW.held_by OR OLD.held_at<>NEW.held_at
  OR OLD.held_subscription_revision<>NEW.held_subscription_revision OR OLD.held_term_revision<>NEW.held_term_revision)
BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_renewal_hold_keep BEFORE DELETE ON nc_renewal_holds
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context)
AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
