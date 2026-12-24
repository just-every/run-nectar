// After the start here: Stripe Billing took money for a period Nectar bills too, because the subscription was
// never stopped in Stripe. Nothing is charged, refunded or sent. One follow-up task names it for the company.
import type { Bindings } from '../../auth.server'
import { requireBusiness } from '../business'
import { clockInstant } from '../clock'
import { commit, fingerprint, one, stmt, type Row } from '../core'
import { formatPeriod, localDate, today } from '../dates'
import { money } from '../decimal'
import { importedBySource } from './sources'

/** A paid Stripe Billing invoice of a subscription that has started here, for a period from that start on. */
export async function noteChargedThere(env: Bindings, subscription: string, invoice: Row) {
  const sub = await one(env, `SELECT s.customer_id, s.cutover_start, s.end_date FROM nc_subscriptions s JOIN nc_customers c ON c.id = s.customer_id
    WHERE s.provider_ref = ? AND s.origin = 'import' AND s.created_by = ? AND s.billing_mode = 'live' AND s.cutover_start IS NOT NULL AND c.erased_at IS NULL`, subscription, importedBySource('stripe'))
  if (!sub) return
  const { timezone } = await requireBusiness(env), day = (seconds: number) => localDate(seconds * 1000, timezone)
  // Stripe's last bill for the time before the start here, also one paid late, is Stripe's alone.
  const twice = ((invoice.lines?.data ?? []) as Row[]).filter(line => line.amount > 0 && line.period?.start && line.period?.end)
    .map(line => ({ from: day(line.period.start), to: day(line.period.end) }))
    .find(period => period.from >= sub.cutover_start && (!sub.end_date || period.from < sub.end_date))
  if (!twice) return
  const id = await fingerprint({ chargedThere: invoice.id })
  if (await one(env, 'SELECT 1 FROM nc_tasks WHERE id = ?', id)) return
  const at = clockInstant(env), sum = money(invoice.amount_paid, String(invoice.currency).toUpperCase())
  await commit(env, [stmt(env, `INSERT INTO nc_tasks (id, customer_id, title, due_date, status, created_by, created_at) VALUES (?, ?, ?, ?, 'open', 'system:processor', ?) ON CONFLICT(id) DO NOTHING`,
    id, sub.customer_id, `Stripe Billing took ${sum} for ${formatPeriod(twice.from, twice.to)}, which Nectar bills too. End ${subscription} in Stripe now, then see that the customer pays this period once`, today(timezone, at), at)],
  { actor: 'system:processor', action: 'movein.charged_there', subject: id, detail: { customer: sub.customer_id, subscription, invoice: invoice.id } })
}
