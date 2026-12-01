import type { Bindings } from '../auth.server'
import { all } from './core'

export const disputeHref = (invoice: string, dispute: string) => `/app/invoices/${invoice}#dispute-${dispute}`

export function invoiceDisputeRecords(env: Bindings, scope: 'invoice' | 'customer', id: string) {
  const column = scope === 'invoice' ? 'invoice_id' : 'customer_id'
  return all(env, `SELECT p.id,p.invoice_id,p.line_id,i.number AS invoice_number,i.currency,l.description,
    p.amount_cents,p.reason,p.recorded_at,d.resolved_at,d.outcome,
    CASE WHEN d.resolved_at IS NOT NULL THEN 'resolved' WHEN d.id IS NOT NULL THEN 'held' ELSE 'pending' END AS status
    FROM nc_portal_invoice_disputes p JOIN nc_invoices i ON i.id=p.invoice_id AND i.customer_id=p.customer_id
    JOIN nc_customers c ON c.id=p.customer_id JOIN nc_invoice_lines l ON l.id=p.line_id AND l.invoice_id=i.id
    LEFT JOIN nc_cadence_disputes d ON d.id=p.id AND d.invoice_id=i.id AND d.line_id=l.id
    WHERE p.${column}=? AND c.erased_at IS NULL ORDER BY p.recorded_at,p.id`, id)
}
