// Money a person kept apart from a bill stays off that bill until somebody with approval reads the decision and changes it.
// The decision is a finished task whose ID is `keptApartId`: the bill, the source and the amount that was unused then.
import type { Bindings } from '../auth.server'
import { all, guard } from './core'

/** Every decision about a bill, or about one source beside it. The amount is left open: what remains of a deposit that was
 * partly returned is still the deposit somebody kept apart. */
const range = (...of: string[]) => [`held-apart:${of.join(':')}:`, `held-apart:${of.join(':')};`]
const DECIDED = 'SELECT id,invoice_id FROM nc_tasks WHERE id>? AND id<?'
type Decision = { id: string; invoice_id: string }
const sourceOf = (row: Decision) => row.id.slice(range(row.invoice_id)[0].length, row.id.lastIndexOf(':'))
const centsOf = (row: Decision) => Number(row.id.slice(row.id.lastIndexOf(':') + 1))

/** The payments and goodwill a person ever kept apart from this bill, with the most that was kept apart of each. */
export async function keptApart(env: Bindings, invoice: string) {
  const most = new Map<string, number>()
  for (const row of await all<Decision>(env, DECIDED, ...range(invoice))) most.set(sourceOf(row), Math.max(centsOf(row), most.get(sourceOf(row)) ?? 0))
  return most
}

/** In the batch of a caller that has not read such a decision: one that lands first stops it. A caller that reviewed the
 * exact unused amount passes it, and only a decision about that amount is news to it. */
export const notKeptApart = (env: Bindings, invoice: string, source: string, cents?: number) => cents === undefined
  ? guard(env, 'held_money_kept_apart', `NOT EXISTS(${DECIDED})`, ...range(invoice, source))
  : guard(env, 'held_money_kept_apart', 'NOT EXISTS(SELECT 1 FROM nc_tasks WHERE id=?)', `held-apart:${invoice}:${source}:${cents}`)

/** For each of these payments and goodwill, the numbers of the bills a person kept it apart from. It is asked by source: the
 * decision is filed under the bill's customer, and the money can belong to whoever pays that bill or to a branch on it. */
export async function keptApartFrom(env: Bindings, sources: string[]) {
  const rows = await all<Decision & { number: string }>(env, `SELECT d.id,d.invoice_id,i.number FROM nc_tasks d JOIN nc_invoices i ON i.id=d.invoice_id
    WHERE d.id>'held-apart:' AND d.id<'held-apart;' AND substr(rtrim(d.id,'0123456789'),length('held-apart:'||d.invoice_id||':')+1) IN (SELECT value||':' FROM json_each(?)) ORDER BY i.number`, JSON.stringify(sources))
  const bills = new Map<string, string[]>()
  for (const row of rows) bills.set(sourceOf(row), [...new Set([...bills.get(sourceOf(row)) ?? [], row.number])])
  return bills
}
