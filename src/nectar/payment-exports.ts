// What a company needs beside its invoices to go on elsewhere: every payment
// with the bills it paid, and the bills an earlier biller issued.
import type { Bindings } from '../auth.server'
import { requireCapability, requireRead, type Actor } from './actor'
import { all, parseJson, type Row } from './core'
import { csv, file } from './csv-file'
import { plainMoney } from './decimal'
import { publicHistoricalLine } from './movein/history-reports'
import { paymentFacts, paymentTotals } from './payment-matching'
import { UNALLOCATED_SQL } from './receivables'

export async function paymentsCsv(env: Bindings, actor: Actor) {
  requireCapability(actor, 'export')
  requireRead(actor, 'payments')
  requireRead(actor, 'invoices')
  const rows = await all(env, `SELECT p.id,c.external_id,c.name,p.received_on,p.amount_cents,p.currency,p.method,CASE WHEN c.erased_at IS NULL THEN p.reference ELSE '' END AS reference,c.erased_at,p.recorded_by,${UNALLOCATED_SQL} AS unallocated
    FROM nc_payments p JOIN nc_customers c ON c.id=p.customer_id ORDER BY p.received_on,p.id`)
  const ids = rows.map(row => row.id as string), facts: Awaited<ReturnType<typeof paymentFacts>> = new Map()
  for (let from = 0; from < ids.length; from += 1000) for (const [id, fact] of await paymentFacts(env, ids.slice(from, from + 1000))) facts.set(id, fact)
  return file(csv(['payment_id', 'customer_external_id', 'customer', 'received_on', 'amount', 'currency', 'method', 'reference', 'invoices', 'invoices_json', 'unallocated', 'refunded', 'refunds_json', 'recorded_by'], rows.map(row => {
    const { allocations, refunds } = facts.get(row.id)!
    return [row.id, row.external_id, row.name, row.received_on, plainMoney(row.amount_cents), row.currency, row.method, row.reference, allocations.map(part => part.invoice_number).join(' '),
      JSON.stringify(allocations.map(part => ({ number: part.invoice_number, amount: plainMoney(part.amount_cents) }))), plainMoney(row.unallocated), plainMoney(paymentTotals({ allocations, refunds }).refunded_cents),
      JSON.stringify(refunds.map(part => ({ kind: part.kind, date: part.date, amount: plainMoney(part.amount_cents), reference: row.erased_at ? '' : part.reference }))), row.recorded_by]
  })), 'nectar-payments.csv', 'text/csv; charset=utf-8')
}

export async function earlierInvoicesCsv(env: Bindings, actor: Actor) {
  requireCapability(actor, 'export')
  requireRead(actor, 'invoices')
  const rows = await all(env, `SELECT i.*,c.external_id,c.name FROM nc_incumbent_invoices i JOIN nc_customers c ON c.id=i.customer_id WHERE c.erased_at IS NULL ORDER BY COALESCE(i.issue_date,i.period_start),i.number,i.id`)
  return file(csv(['number', 'biller', 'kind', 'status', 'customer_external_id', 'customer', 'issue_date', 'due_date', 'period_start', 'period_end', 'total', 'tax', 'paid', 'unpaid', 'currency', 'biller_reference', 'lines_json'], rows.map(row => [
    row.number, row.provider, row.document_kind, row.status, row.external_id, row.name, row.issue_date, row.due_date, row.period_start, row.period_end, plainMoney(row.total_cents), plainMoney(row.tax_cents), plainMoney(row.paid_cents), plainMoney(row.remaining_cents), row.currency?.toUpperCase(), row.provider_ref,
    JSON.stringify(parseJson<Row[]>(row.lines_json, []).map(publicHistoricalLine)),
  ])), 'nectar-earlier-invoices.csv', 'text/csv; charset=utf-8')
}
