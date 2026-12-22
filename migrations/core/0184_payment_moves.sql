-- NEC-11: a payment on the wrong bill can be moved. The old place is copied
-- here first and kept for good; only then may its allocation leave the live
-- table. Balances keep reading live allocations alone, so nothing is counted
-- twice. Nothing in this file changes an existing row.
CREATE TABLE nc_payment_moves (
  id TEXT PRIMARY KEY,
  payment_id TEXT NOT NULL REFERENCES nc_payments(id),
  allocation_id TEXT UNIQUE,
  invoice_id TEXT REFERENCES nc_invoices(id),
  customer_id TEXT NOT NULL REFERENCES nc_customers(id),
  new_customer_id TEXT NOT NULL REFERENCES nc_customers(id),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  allocated_at INTEGER,
  moved_by TEXT NOT NULL,
  moved_at INTEGER NOT NULL,
  CHECK ((allocation_id IS NULL) = (invoice_id IS NULL))
);
CREATE INDEX nc_payment_moves_payment ON nc_payment_moves(payment_id);
CREATE INDEX nc_payment_moves_invoice ON nc_payment_moves(invoice_id);
CREATE TRIGGER nc_payment_moves_immutable BEFORE UPDATE ON nc_payment_moves
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) BEGIN SELECT RAISE(ABORT, 'nectar_immutable'); END;
CREATE TRIGGER nc_payment_moves_keep BEFORE DELETE ON nc_payment_moves
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) BEGIN SELECT RAISE(ABORT, 'nectar_immutable'); END;
CREATE TRIGGER nc_privacy_generation_nc_payment_moves_insert AFTER INSERT ON nc_payment_moves
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_privacy_owned_nc_payment_moves_insert BEFORE INSERT ON nc_payment_moves
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
 AND EXISTS(SELECT 1 FROM nc_customers WHERE id IN (NEW.customer_id, NEW.new_customer_id) AND erased_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'nectar_guard_customer_erased'); END;

-- An allocation leaves only when this exact one was copied above.
DROP TRIGGER nc_allocations_keep;
CREATE TRIGGER nc_allocations_keep BEFORE DELETE ON nc_allocations
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context)
 AND NOT EXISTS(SELECT 1 FROM nc_payment_moves m WHERE m.allocation_id=OLD.id AND m.payment_id=OLD.payment_id
  AND m.invoice_id=OLD.invoice_id AND m.amount_cents=OLD.amount_cents AND m.allocated_at=OLD.allocated_at)
BEGIN SELECT RAISE(ABORT, 'nectar_immutable'); END;

-- A payment changes owner only through a recorded move, with nothing still
-- allocated for the old customer. Every other fact on it stays fixed.
DROP TRIGGER nc_payments_immutable;
CREATE TRIGGER nc_payments_immutable BEFORE UPDATE ON nc_payments
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT (
  NEW.id IS OLD.id AND NEW.amount_cents IS OLD.amount_cents AND NEW.currency IS OLD.currency AND NEW.received_on IS OLD.received_on
  AND NEW.method IS OLD.method AND NEW.reference IS OLD.reference AND NEW.evidence IS OLD.evidence
  AND NEW.recorded_by IS OLD.recorded_by AND NEW.recorded_at IS OLD.recorded_at
  AND EXISTS(SELECT 1 FROM nc_payment_moves m WHERE m.payment_id=OLD.id AND m.customer_id=OLD.customer_id AND m.new_customer_id=NEW.customer_id)
  AND EXISTS(SELECT 1 FROM nc_customers c WHERE c.id=NEW.customer_id AND c.currency=OLD.currency)
  AND NOT EXISTS(SELECT 1 FROM nc_allocations WHERE payment_id=OLD.id))
BEGIN SELECT RAISE(ABORT, 'nectar_immutable'); END;
