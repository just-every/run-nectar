-- NEC-14: one approval can cover the later bills of a signed sale. The approved
-- proposal stays fixed; this table holds only what may still change about each
-- bill: its day, and whether it is planned, held, issued or cancelled. It holds
-- no money, so nothing here is owed, overdue or revenue. No existing row changes.
CREATE TABLE nc_planned_bills (
  proposal_id TEXT PRIMARY KEY REFERENCES nc_proposals(id),
  plan_id TEXT NOT NULL REFERENCES nc_proposals(id),
  customer_id TEXT NOT NULL REFERENCES nc_customers(id),
  invoice_id TEXT NOT NULL UNIQUE,
  issue_on TEXT NOT NULL,
  due_on TEXT NOT NULL CHECK (due_on >= issue_on),
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'held', 'issued', 'cancelled')),
  reason TEXT,
  detail_json TEXT,
  changed_by TEXT NOT NULL,
  changed_at INTEGER NOT NULL,
  CHECK (status <> 'held' OR reason IS NOT NULL)
);
CREATE INDEX nc_planned_bills_due ON nc_planned_bills(status, issue_on);
CREATE INDEX nc_planned_bills_plan ON nc_planned_bills(plan_id);
CREATE INDEX nc_planned_bills_customer ON nc_planned_bills(customer_id);

-- An issued or cancelled bill is final, so a late run can never issue it again.
CREATE TRIGGER nc_planned_bills_final BEFORE UPDATE ON nc_planned_bills
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND (OLD.status IN ('issued', 'cancelled')
  OR NEW.proposal_id IS NOT OLD.proposal_id OR NEW.plan_id IS NOT OLD.plan_id OR NEW.customer_id IS NOT OLD.customer_id OR NEW.invoice_id IS NOT OLD.invoice_id)
BEGIN SELECT RAISE(ABORT, 'nectar_immutable'); END;
CREATE TRIGGER nc_planned_bills_keep BEFORE DELETE ON nc_planned_bills
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) BEGIN SELECT RAISE(ABORT, 'nectar_immutable'); END;

CREATE TRIGGER nc_privacy_generation_nc_planned_bills_insert AFTER INSERT ON nc_planned_bills
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_privacy_generation_nc_planned_bills_update AFTER UPDATE ON nc_planned_bills
BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_privacy_owned_nc_planned_bills_insert BEFORE INSERT ON nc_planned_bills
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
 AND EXISTS(SELECT 1 FROM nc_customers WHERE id=NEW.customer_id AND erased_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'nectar_guard_customer_erased'); END;
CREATE TRIGGER nc_privacy_owned_nc_planned_bills_update BEFORE UPDATE ON nc_planned_bills
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
 AND EXISTS(SELECT 1 FROM nc_customers WHERE id=NEW.customer_id AND erased_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'nectar_guard_customer_erased'); END;
