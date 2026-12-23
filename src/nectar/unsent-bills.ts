// Issued bills that are still owed and whose email no mail service took, or gave no clear answer about.
import type { Bindings } from '../auth.server'
import { BALANCE_SQL } from './balance-sql'
import { clockInstant } from './clock'
import { all } from './core'
import { invoiceDeliveryStatus, SUBMITTING } from './invoice-delivery'

export const FAILED_MAIL = ['refused', 'not_sent', 'unknown']

/** Oldest first. A send that is under way right now is not one of them. */
export async function unsentBills(env: Bindings) {
  const rows = await all<{ id: string; number: string; planned: number }>(env, `SELECT i.id,i.number,EXISTS(SELECT 1 FROM nc_planned_bills b WHERE b.invoice_id=i.id) AS planned
    FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id AND c.erased_at IS NULL
    WHERE i.status='issued' AND ${BALANCE_SQL}>0 AND EXISTS(SELECT 1 FROM nc_billing_notices n WHERE n.invoice_id=i.id AND n.kind='invoice_issued'
      AND (n.status NOT IN ('pending','prepared','accepted','suppressed') OR n.status='pending' AND n.claimed_at IS NOT NULL) AND NOT (n.status='sending' AND n.claimed_at>?))
    ORDER BY i.issue_date,i.number`, clockInstant(env) - SUBMITTING)
  const failed = await Promise.all(rows.map(async row => FAILED_MAIL.includes((await invoiceDeliveryStatus(env, row.id)).status)))
  return rows.filter((_, index) => failed[index])
}
