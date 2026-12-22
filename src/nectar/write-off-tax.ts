// VAT and GST that write-offs give back and recoveries owe again, each on the
// day it was recorded. Write-offs without a saved tax amount add nothing.
import type { Bindings } from '../auth.server'
import { creditTaxReporting } from './currency-report-translation'
import { all, one, type Row } from './core'
import type { BillingCurrency } from './currency'
import { localDate } from './dates'
import type { FinancialReportEntry } from './financial-reports'

/** Signed like a credit: a write-off is positive money given up, a recovery is negative. */
const MOVEMENTS = `SELECT w.id,'write_off' AS kind,w.id AS write_off_id,w.invoice_id,w.customer_id,w.amount_cents,w.tax_cents,w.approved_at AS at FROM nc_write_offs w WHERE w.status='executed'
  UNION ALL SELECT r.id,'write_off_recovery',r.write_off_id,r.invoice_id,r.customer_id,-r.amount_cents,-r.tax_cents,r.recorded_at FROM nc_write_off_recoveries r`

export async function writeOffTaxMovements(env: Bindings, from: number, to: number, customer: string | null) {
  return await all(env, `SELECT m.*,i.number,i.currency,CASE WHEN c.erased_at IS NULL THEN c.name ELSE 'Erased customer' END AS customer_name
    FROM (${MOVEMENTS}) m JOIN nc_invoices i ON i.id=m.invoice_id JOIN nc_customers c ON c.id=m.customer_id
    WHERE COALESCE(m.tax_cents,0)<>0 AND m.at>=? AND m.at<? ${customer ? 'AND m.customer_id=?' : ''} ORDER BY m.at,m.id`, from, to, ...(customer ? [customer] : []))
}
export const writeOffTaxLabel = (row: Row) => row.kind === 'write_off' ? `Write-off of ${row.number}` : `Recovery on ${row.number}`

export async function writeOffTaxEntries(env: Bindings, window: { from: number; to: number; customer: string | null; timezone: string; currency: BillingCurrency }, href: (id: string) => string): Promise<FinancialReportEntry[]> {
  return await Promise.all((await writeOffTaxMovements(env, window.from, window.to, window.customer)).map(async row => {
    const date = localDate(row.at, window.timezone)
    return { invoiceId: row.id, number: writeOffTaxLabel(row), customerId: row.customer_id, customerName: row.customer_name,
      ...await creditTaxReporting(env, row, date, window.currency), date, href: href(row.id), sourceKind: row.kind as 'write_off' | 'write_off_recovery' }
  }))
}

/** What one entry came from: the write-off or recovery, and the invoice that charged the tax. */
export async function writeOffTaxSource(env: Bindings, id: string) {
  const row = (await one(env, `SELECT * FROM (${MOVEMENTS}) WHERE id=?`, id))!
  const invoice = (await one(env, 'SELECT * FROM nc_invoices WHERE id=?', row.invoice_id))! as Row
  return { writeOff: { id: row.write_off_id as string, ...(row.kind === 'write_off' ? {} : { recovery: id }), amountCents: Math.abs(row.amount_cents), taxCents: Math.abs(row.tax_cents), recordedAt: row.at as number }, invoice }
}
