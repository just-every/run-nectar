// What each received payment paid for, and what has gone back: the facts
// another tool needs to match a payment to a sale. Read-only.
import type { Bindings } from '../auth.server'
import { REFUND_REVERSAL_SQL } from './balance-sql'
import { requireBusiness } from './business'
import { all, type Row } from './core'
import { localDate } from './dates'
import { statedDay } from './money-back'
import { cashRefunds } from './processor-reports'

/** `part` of a whole, rounded half up in whole cents. */
export const shareCents = (value: number, part: number, whole: number) =>
  whole > 0 ? Number((2n * BigInt(value) * BigInt(part) + BigInt(whole)) / (2n * BigInt(whole))) : 0

/** The tax inside money going back on an invoice, given its earlier credits. It
 * follows the invoice's own ratio, never exceeds the tax still charged, and
 * leaves no more than the invoice's own amount before tax to reverse. */
export function reversingTax(invoice: { total: number; tax: number }, credited: { amount: number; tax: number }, amount: number) {
  const share = shareCents(invoice.tax, credited.amount + amount, invoice.total) - shareCents(invoice.tax, credited.amount, invoice.total)
  const subtotalLeft = invoice.total - invoice.tax - (credited.amount - credited.tax)
  return Math.max(0, Math.min(Math.max(share, amount - subtotalLeft), invoice.tax - credited.tax, amount - 1))
}

export interface PaymentFacts {
  allocations: { invoice: string; invoice_number: string; amount_cents: number; before_tax_cents: number; tax_cents: number }[]
  refunds: { kind: 'refund' | 'reversal' | 'return'; invoice: string | null; reference: string | null; date: string; amount_cents: number }[]
}

/** Tax follows each invoice's own ratio. Payments share it in the order they
 * were applied, so together they carry exactly the invoice's tax. */
export async function paymentFacts(env: Bindings, payments: string[]) {
  const facts = new Map<string, PaymentFacts>(payments.map(id => [id, { allocations: [], refunds: [] }]))
  if (!payments.length) return facts
  const ids = JSON.stringify(payments), { timezone } = await requireBusiness(env)
  const erased = (columns: string) => `NOT EXISTS(SELECT 1 FROM nc_erased_records e WHERE e.record_id IN (${columns}))`
  const [allocations, refunds, reversals, returns] = await Promise.all([
    all(env, `SELECT * FROM (SELECT a.payment_id,a.invoice_id,i.number,a.amount_cents,i.tax_cents,i.total_cents,a.rowid AS place,
        SUM(a.amount_cents) OVER (PARTITION BY a.invoice_id ORDER BY a.allocated_at,a.rowid ROWS UNBOUNDED PRECEDING) AS through
        FROM nc_allocations a JOIN nc_invoices i ON i.id=a.invoice_id
        WHERE a.invoice_id IN (SELECT invoice_id FROM nc_allocations WHERE payment_id IN (SELECT value FROM json_each(?1))))
      WHERE payment_id IN (SELECT value FROM json_each(?1)) ORDER BY place`, ids),
    all(env, `SELECT r.payment_id,r.invoice_id,r.refund_ref,r.amount,r.at,r.refunded_on FROM (${cashRefunds}) r
      WHERE r.consistent AND r.payment_id IN (SELECT value FROM json_each(?)) AND ${erased('r.native_id,r.processor_id,r.invoice_id')} ORDER BY r.at,r.id`, ids),
    all(env, `SELECT a.payment_id,r.invoice_id,r.amount_cents,r.occurred_at FROM nc_processor_reversals r JOIN nc_allocations a ON a.id=r.allocation_id AND a.invoice_id=r.invoice_id
      WHERE a.payment_id IN (SELECT value FROM json_each(?)) AND NOT ${REFUND_REVERSAL_SQL} AND ${erased('r.id,r.invoice_id')} ORDER BY r.occurred_at,r.id`, ids),
    all(env, `SELECT e.payment_id,e.amount_cents,e.created_at,q.reference,${statedDay('q')} AS returned_on FROM nc_balance_entries e JOIN nc_balance_requests q ON q.id=e.request_id
      WHERE e.kind='return' AND e.payment_id IN (SELECT value FROM json_each(?)) ORDER BY e.created_at,e.id`, ids),
  ])
  for (const row of allocations) {
    const before = row.through - row.amount_cents
    const tax = shareCents(row.tax_cents, row.through, row.total_cents) - shareCents(row.tax_cents, before, row.total_cents)
    facts.get(row.payment_id)!.allocations.push({ invoice: row.invoice_id, invoice_number: row.number, amount_cents: row.amount_cents, before_tax_cents: row.amount_cents - tax, tax_cents: tax })
  }
  const back = (row: Row, kind: 'refund' | 'reversal' | 'return', reference: string | null, date: string, amount_cents: number) =>
    facts.get(row.payment_id)!.refunds.push({ kind, invoice: row.invoice_id ?? null, reference, date, amount_cents })
  for (const row of refunds) back(row, 'refund', row.refund_ref, row.refunded_on ?? localDate(row.at, timezone), row.amount)
  for (const row of reversals) back(row, 'reversal', null, localDate(row.occurred_at, timezone), row.amount_cents)
  for (const row of returns) back(row, 'return', row.reference, row.returned_on ?? localDate(row.created_at, timezone), row.amount_cents)
  return facts
}

/** The sums a reader matches first; before tax and tax cover the allocated part. */
export const paymentTotals = (facts: PaymentFacts) => ({
  before_tax_cents: facts.allocations.reduce((sum, row) => sum + row.before_tax_cents, 0),
  tax_cents: facts.allocations.reduce((sum, row) => sum + row.tax_cents, 0),
  refunded_cents: facts.refunds.reduce((sum, row) => sum + row.amount_cents, 0),
})
