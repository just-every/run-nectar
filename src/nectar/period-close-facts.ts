// REV-002. The prefix is cumulative across closes. Bind the issue-time
// financial rows, never the current customer, settlement, ledger activity,
// erasable labels, source fingerprints or free-form evidence. Prepaid
// consumption arrives separately and is not an issue-time entry.
import type { Bindings } from '../auth.server'
import { all, fingerprint } from './core'

export async function issueFacts(env: Bindings, schedules: number, credits: number) {
  // Encode each tuple in SQLite so integer cents never pass through a
  // floating-point conversion. Keep duplicates and sort independently of
  // rowid within the prefix. Only the digest goes in the packet.
  const rows = await all<{ fact: string }>(env, `WITH
    schedules AS (SELECT * FROM nc_revenue_schedules ORDER BY rowid LIMIT ?),
    credits AS (SELECT * FROM nc_revenue_credits ORDER BY rowid LIMIT ?),
    parents AS (SELECT invoice_id FROM schedules UNION SELECT invoice_id FROM credits)
    SELECT json_array('invoice',i.id,i.customer_id,i.billing_entity_id,i.issue_date,
      i.currency,i.subtotal_cents,i.tax_cents,i.total_cents,i.status) AS fact
      FROM parents p JOIN nc_invoices i ON i.id=p.invoice_id
    UNION ALL
    SELECT json_array('schedule',s.id,s.invoice_id,s.line_id,s.customer_id,s.kind,
      s.service_start,s.service_end,s.amount_cents,l.id,l.invoice_id,l.kind,l.amount_cents)
      FROM schedules s LEFT JOIN nc_invoice_lines l ON l.id=s.line_id
    UNION ALL
    SELECT json_array('entry',e.id,e.schedule_id,e.line_id,e.invoice_id,e.customer_id,
      e.recognition_date,e.amount_cents,json_extract(e.basis_json,'$.recognitionKind') IS NOT NULL)
      FROM schedules s JOIN nc_revenue_entries e ON e.schedule_id=s.id
    UNION ALL
    SELECT json_array('credit',c.id,c.credit_id,c.invoice_id,c.customer_id,c.recognition_date,
      c.amount_cents,json_extract(c.basis_json,'$.custody') IS NOT NULL,
      n.id,n.invoice_id,n.customer_id,n.billing_entity_id,n.issued_at,n.currency,
      n.amount_cents,n.subtotal_cents,n.tax_cents)
      FROM credits c LEFT JOIN nc_credit_notes n ON n.id=c.credit_id
    ORDER BY fact`, schedules, credits)
  return fingerprint(rows.map(row => row.fact))
}
