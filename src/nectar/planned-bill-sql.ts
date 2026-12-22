/** A cancelled bill gives its reference back, as a rejected proposal does. */
export const CANCELLED = "EXISTS(SELECT 1 FROM nc_planned_bills b WHERE b.proposal_id=nc_proposals.id AND b.status='cancelled')"
/** A cancelled bill whose issue broke off leaves its amounts on the discarded invoice. Nothing can bill them again. */
export const RETIRED_CHARGE = "EXISTS(SELECT 1 FROM nc_invoices i WHERE i.id=nc_charges.invoice_id AND i.status='discarded')"
/** The bills of one plan are decided together, so people and counts see the plan once, by its first bill. */
export const ONE_PER_PLAN = "COALESCE(json_extract(payload_json,'$.bill_plan'),id)=id"
