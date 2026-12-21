// Independent reconstruction on the small synthetic books. Read raw
// tables separately, then follow the saved IDs in JavaScript.
import { createHash } from 'node:crypto'

export async function factsHash(db, scheduleCount, creditCount) {
  const [invoices, lines, schedules, entries, notes, credits] = await Promise.all([
    'invoices', 'invoice_lines', 'revenue_schedules', 'revenue_entries', 'credit_notes', 'revenue_credits',
  ].map(async name => (await db.prepare('SELECT * FROM nc_' + name + ' ORDER BY rowid').all()).results))
  const parents = new Set(), facts = []
  for (const s of schedules.slice(0, scheduleCount)) {
    parents.add(s.invoice_id)
    const l = lines.find(row => row.id === s.line_id)
    facts.push(['schedule', s.id, s.invoice_id, s.line_id, s.customer_id, s.kind,
      s.service_start, s.service_end, s.amount_cents, l.id, l.invoice_id, l.kind, l.amount_cents])
    for (const e of entries.filter(row => row.schedule_id === s.id)) {
      facts.push(['entry', e.id, e.schedule_id, e.line_id, e.invoice_id, e.customer_id,
        e.recognition_date, e.amount_cents, Number(JSON.parse(e.basis_json).recognitionKind != null)])
    }
  }
  for (const c of credits.slice(0, creditCount)) {
    parents.add(c.invoice_id)
    const n = notes.find(row => row.id === c.credit_id)
    facts.push(['credit', c.id, c.credit_id, c.invoice_id, c.customer_id, c.recognition_date,
      c.amount_cents, Number(JSON.parse(c.basis_json).custody != null),
      n.id, n.invoice_id, n.customer_id, n.billing_entity_id, n.issued_at, n.currency,
      n.amount_cents, n.subtotal_cents, n.tax_cents])
  }
  for (const i of invoices.filter(row => parents.has(row.id))) {
    facts.push(['invoice', i.id, i.customer_id, i.billing_entity_id, i.issue_date,
      i.currency, i.subtotal_cents, i.tax_cents, i.total_cents, i.status])
  }
  const encoded = facts.map(row => JSON.stringify(row)).sort()
  return createHash('sha256').update(JSON.stringify(encoded)).digest('hex')
}
