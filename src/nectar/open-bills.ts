// Who owes what, and whose money is held: every customer with an open bill, due
// or not, or with money on no bill. Read from the bills and payments themselves.
import type { Bindings } from '../auth.server'
import { BALANCE_SQL, PROCESSOR_REVERSED_SQL, WRITE_OFF_NET_SQL } from './balance-sql'
import { requireBusiness } from './business'
import { clockInstant } from './clock'
import { all, insist, type Row } from './core'
import { today } from './dates'
import { keptApartFrom } from './kept-apart'
import { MOVABLE_SQL } from './payment-moves'
import { UNALLOCATED_SQL } from './receivables'

export const MAX_CUSTOMERS = 100
/** One customer's own lists stay short enough to read. The counts and sums always cover all of them. */
export const MAX_ROWS = 50
export interface OpenBillsInput { limit?: number; cursor?: string; customer?: string }

const kept = (id: string) => `NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=${id})`
const OPEN = `i.status='issued' AND ${BALANCE_SQL}>0 AND ${kept('i.id')}`
const HELD = `${UNALLOCATED_SQL}>0 AND ${kept('p.id')}`
/** The latest charge of a bill that a bank refused, from a confirmed collection or from the processor's own event. */
const REFUSED = `(SELECT json_object('at',at,'reason',reason) FROM (
  SELECT reconciled_at AS at,COALESCE(json_extract(proof_json,'$.declineCode'),error_code) AS reason FROM nc_native_collections WHERE invoice_id=i.id AND status='declined'
  UNION ALL SELECT attempted_at,decline_code FROM nc_processor_failures WHERE invoice_id=i.id) ORDER BY at DESC LIMIT 1)`

/** Totals are over everyone asked for, each currency by itself, so no page has to be added to another. */
export async function openBills(env: Bindings, { limit = 50, cursor = '', customer }: OpenBillsInput) {
  const { timezone } = await requireBusiness(env), asOf = today(timezone, clockInstant(env))
  const people = await all(env, `SELECT c.id,c.external_id,c.name,m.currency,SUM(m.owed) AS owed,SUM(m.overdue) AS overdue,SUM(m.held) AS held,SUM(m.bills) AS bills,SUM(m.payments) AS payments FROM (
      SELECT i.customer_id,i.currency,${BALANCE_SQL} AS owed,CASE WHEN i.due_date<? THEN ${BALANCE_SQL} ELSE 0 END AS overdue,0 AS held,1 AS bills,0 AS payments FROM nc_invoices i WHERE ${OPEN}
      UNION ALL SELECT p.customer_id,p.currency,0,0,${UNALLOCATED_SQL},0,1 FROM nc_payments p WHERE ${HELD}) m
    JOIN nc_customers c ON c.id=m.customer_id WHERE c.erased_at IS NULL AND ${kept('c.id')} AND (? IS NULL OR c.id=? OR c.external_id=?)
    GROUP BY c.id,m.currency ORDER BY c.id,m.currency`, asOf, customer ?? null, customer ?? null, customer ?? null)
  const key = (row: Row) => `${row.id}.${row.currency}`, left = people.filter(row => key(row) > cursor), page = left.slice(0, limit), ids = JSON.stringify(page.map(row => row.id))
  const IN = 'IN (SELECT value FROM json_each(?))', rank = (order: string, of: string) => `row_number() OVER (PARTITION BY ${of} ORDER BY ${order}) AS place`
  const [bills, held] = await Promise.all([
    all(env, `SELECT * FROM (SELECT i.id,i.number,i.customer_id,i.currency,i.issue_date,i.due_date,i.total_cents,i.tax_cents,${REFUSED} AS refused,
        (SELECT pay_date FROM nc_cadence_promises WHERE invoice_id=i.id ORDER BY rowid DESC LIMIT 1) AS promised,${BALANCE_SQL} AS owed,${WRITE_OFF_NET_SQL} AS written_off,
        COALESCE((SELECT SUM(amount_cents) FROM nc_allocations WHERE invoice_id=i.id),0)-${PROCESSOR_REVERSED_SQL} AS paid,${rank('i.due_date,i.number', 'i.customer_id,i.currency')}
      FROM nc_invoices i WHERE ${OPEN} AND i.customer_id ${IN}) WHERE place<=${MAX_ROWS} ORDER BY place`, ids),
    all(env, `SELECT * FROM (SELECT p.id,p.customer_id,p.currency,p.reference,p.received_on,p.method,${UNALLOCATED_SQL} AS held,${MOVABLE_SQL} AS movable,${rank('p.received_on,p.id', 'p.customer_id,p.currency')}
      FROM nc_payments p WHERE ${HELD} AND p.customer_id ${IN}) WHERE place<=${MAX_ROWS} ORDER BY place`, ids),
  ])
  const apart = await keptApartFrom(env, held.map(row => row.id))
  for (const row of people) insist([row.owed, row.overdue, row.held].every(Number.isSafeInteger), 'invalid_balance')
  const sum = (rows: Row[], field: string) => rows.reduce((total, row) => total + row[field], 0)
  const refusal = (said: string | null) => {
    if (!said) return null
    const { at, reason } = JSON.parse(said) as { at: number; reason: string | null }
    return { on: today(timezone, at), reason: reason ?? 'unknown' }
  }
  return {
    asOf,
    totals: [...new Set(people.map(row => row.currency as string))].sort().map(currency => {
      const rows = people.filter(row => row.currency === currency)
      return { currency, owedCents: sum(rows, 'owed'), overdueCents: sum(rows, 'overdue'), heldCents: sum(rows, 'held'), customersOwing: rows.filter(row => row.owed).length, customersWithHeldMoney: rows.filter(row => row.held).length, bills: sum(rows, 'bills') }
    }),
    customers: page.map(row => {
      const mine = (rows: Row[]) => rows.filter(other => other.customer_id === row.id && other.currency === row.currency), [open, money] = [mine(bills), mine(held)]
      return { customer: row.id, externalId: row.external_id, name: row.name, currency: row.currency, owedCents: row.owed, overdueCents: row.overdue, heldCents: row.held,
        bills: open.map(bill => ({ invoice: bill.id, number: bill.number, issued: bill.issue_date, due: bill.due_date, overdue: bill.due_date < asOf, billedCents: bill.total_cents, taxCents: bill.tax_cents, paidCents: bill.paid,
          creditedCents: bill.total_cents - bill.paid - bill.written_off - bill.owed, writtenOffCents: bill.written_off, owedCents: bill.owed, chargeRefused: refusal(bill.refused), promisedThrough: bill.promised })), billsNotShown: row.bills - open.length,
        held: money.map(payment => ({ payment: payment.id, reference: payment.reference, receivedOn: payment.received_on, method: payment.method, heldCents: payment.held, usedBy: payment.movable ? 'nectar.payment.move' : 'person', keptApartFrom: apart.get(payment.id) ?? [] })), heldNotShown: row.payments - money.length }
    }),
    customersLeft: left.length - page.length, nextCursor: left.length > page.length ? key(page.at(-1)!) : null,
  }
}
