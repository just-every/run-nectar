// What customers owe in one currency at the end of a day, less the money and
// credit Nectar holds for them. It reads Nectar's own balance rules over the
// records dated by then. It never adds up sales-ledger entries, so an entry
// that is missing or wrong shows as a difference.
import type { Bindings } from '../../auth.server'
import { BALANCE_SQL } from '../balance-sql'
import { GRANT_REMAINING_SQL } from '../balance'
import { requireBusiness } from '../business'
import { one } from '../core'
import { addDays, zonedStart } from '../dates'
import { UNALLOCATED_SQL } from '../receivables'
import { CARRIED_AVAILABLE_SQL, CARRIED_CREDIT_SQL } from '../usage-correction-records'

export async function customersOwe(env: Bindings, currency: string, to: string): Promise<number> {
  const before = zonedStart(addDays(to, 1), (await requireBusiness(env)).timezone)
  // Each name below stands in for its table, cut at the day. A record counts
  // from the day the records it refers to count.
  const billed = 'invoice_id IN (SELECT id FROM nc_invoices)', received = 'payment_id IN (SELECT id FROM nc_payments)'
  const row = await one<{ owed: number }>(env, `WITH
    nc_invoices AS (SELECT * FROM main.nc_invoices WHERE status='issued' AND issue_date<?1),
    nc_payments AS (SELECT * FROM main.nc_payments WHERE received_on<?1),
    nc_credit_notes AS (SELECT * FROM main.nc_credit_notes WHERE issued_at<?2 AND ${billed}),
    nc_allocations AS (SELECT * FROM main.nc_allocations WHERE allocated_at<?2 AND ${billed} AND ${received}),
    nc_usage_credit_applications AS (SELECT * FROM main.nc_usage_credit_applications WHERE applied_at<?2 AND ${billed}),
    nc_write_offs AS (SELECT * FROM main.nc_write_offs WHERE approved_at<?2),
    nc_write_off_recoveries AS (SELECT * FROM main.nc_write_off_recoveries WHERE recorded_at<?2 AND ${received}),
    nc_processor_reversals AS (SELECT * FROM main.nc_processor_reversals WHERE occurred_at<?2),
    nc_balance_entries AS (SELECT * FROM main.nc_balance_entries WHERE created_at<?2)
    SELECT COALESCE((SELECT SUM(${BALANCE_SQL}) FROM nc_invoices i WHERE i.currency=?3),0)
      - COALESCE((SELECT SUM(${UNALLOCATED_SQL}) FROM nc_payments p WHERE p.currency=?3),0)
      - COALESCE((SELECT SUM(${GRANT_REMAINING_SQL}) FROM nc_balance_entries g JOIN nc_customers c ON c.id=g.customer_id WHERE g.kind='goodwill' AND c.currency=?3),0)
      - COALESCE((SELECT SUM(${CARRIED_AVAILABLE_SQL}) FROM nc_credit_notes n WHERE ${CARRIED_CREDIT_SQL} AND n.currency=?3),0) AS owed`,
  addDays(to, 1), before, currency)
  return row!.owed
}
