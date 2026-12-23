// The subscription bills that fell due and that nobody issued. What is due comes from the bill run's own rule.
import type { Bindings } from '../auth.server'
import { dueBillingWindows } from './billing-calendar'
import { unclaimedWindows } from './billing-components'
import { CALENDAR_ITEMS, calendarFrom, dueInMonth } from './billing-plan'
import { requireBusiness } from './business'
import { clockInstant } from './clock'
import { all, type Row } from './core'
import { addDays, addMonths, localDate, periodStartingIn } from './dates'
import { automaticInvoiceHour } from './invoice-automation'

/** `months` are the ones to prepare, oldest first, with the subscriptions each would bill. `inDraft` counts subscriptions whose due bill already waits in a draft run. */
export interface BillsNotIssued { dueThrough: string; subscriptions: number; inDraft: number; months: { month: string; subscriptions: number }[] }

function grouped(rows: Row[]) {
  const groups = new Map<string, Row[]>()
  for (const row of rows) groups.set(row.subscription_id, [...groups.get(row.subscription_id) ?? [], row])
  return groups
}

/** Six reads for the whole book, however many subscriptions it holds. A subscription in shadow is still billed by the previous biller. */
export async function billsNotIssued(env: Bindings): Promise<BillsNotIssued> {
  const zone = (await requireBusiness(env)).timezone, today = localDate(clockInstant(env), zone), yesterday = addDays(today, -1)
  // Where clean bills go out by themselves, today's still can: only what the job left behind is late.
  const dueThrough = await automaticInvoiceHour(env) === null ? today : yesterday
  const recent = addMonths(`${today.slice(0, 7)}-01`, -1), oldest = addMonths(recent, -11)
  const live = `SELECT s.id FROM nc_subscriptions s JOIN nc_customers c ON c.id=s.customer_id WHERE c.erased_at IS NULL AND s.billing_mode='live'
    AND (s.end_date IS NULL OR s.end_date>=? OR EXISTS(SELECT 1 FROM nc_renewal_terms r WHERE r.subscription_id=s.id AND r.status='active' AND r.auto_renew=1))`
  const [subs, items, renewals, claims, invoices, consolidated] = await Promise.all([
    all(env, `SELECT s.*,EXISTS(SELECT 1 FROM nc_trial_collections t WHERE t.subscription_id=s.id AND t.status='active') AS charged_at_trial_end FROM nc_subscriptions s WHERE s.id IN (${live})`, oldest),
    all(env, `${CALENDAR_ITEMS} WHERE i.subscription_id IN (${live}) ORDER BY i.id`, oldest),
    all(env, `SELECT subscription_id,end_date,auto_renew,cancelled_at FROM nc_renewal_terms WHERE status='active' AND subscription_id IN (${live}) ORDER BY created_at DESC`, oldest),
    all(env, 'SELECT subscription_id,component_key FROM nc_billing_components WHERE nominal_end>=?', oldest),
    all(env, "SELECT subscription_id,period_start,billing_key,status FROM nc_invoices WHERE invoice_kind='recurring' AND (status IN ('draft','approved') OR (status='issued' AND period_start>=?))", addMonths(oldest, -1)),
    all(env, 'SELECT subscription_id,period_start FROM nc_hierarchy_consumed WHERE period_start>=?', addMonths(oldest, -1)),
  ])
  const itemsOf = grouped(items), renewalsOf = grouped(renewals), claimsOf = grouped(claims), invoicesOf = grouped(invoices), consolidatedOf = grouped(consolidated)
  const waiting = new Set<string>(), drafted = new Set<string>(), months = new Map<string, Set<string>>()
  for (const sub of subs) {
    // Bills from before the month the bill run still looks back to count only once the subscription was in Nectar.
    const entered = localDate(sub.created_at, zone), since = [oldest, entered < recent ? entered : recent].sort()[1]
    const day = sub.charged_at_trial_end ? yesterday : dueThrough
    if (since > day) continue
    const calendar = calendarFrom(sub, itemsOf.get(sub.id) ?? [], renewalsOf.get(sub.id)?.[0]), own = invoicesOf.get(sub.id) ?? []
    const windows = calendar.enabled ? unclaimedWindows(dueBillingWindows(calendar.basis, since, addDays(day, 1)), new Set(claimsOf.get(sub.id)?.map(row => row.component_key))) : null
    // A plain monthly bill is prepared under the month its period starts in, one before the month it falls due.
    for (let month = addMonths(`${since.slice(0, 7)}-01`, -1).slice(0, 7); month <= day.slice(0, 7); month = addMonths(`${month}-01`, 1).slice(0, 7)) {
      const start = periodStartingIn(sub.anchor_day, month).start, of = (row: Row) => row.period_start === start
      const taken = consolidatedOf.get(sub.id)?.some(of) ? 'already consolidated' : own.some(row => row.status === 'issued' && of(row)) ? 'already invoiced' : undefined
      for (const { period, dueDate, window } of dueInMonth(sub, month, day, windows && windows.filter(row => row.dueDate.startsWith(month)), taken).due) {
        // A plain monthly period that lies inside the trial is free.
        if (dueDate < since || !window && sub.trial_end >= period.end) continue
        if (own.some(row => row.status !== 'issued' && row.period_start === period.start && (!window || row.billing_key === window.key))) { drafted.add(sub.id); continue }
        waiting.add(sub.id); months.set(month, (months.get(month) ?? new Set()).add(sub.id))
      }
    }
  }
  return { dueThrough, subscriptions: waiting.size, inDraft: drafted.size, months: [...months].sort(([a], [b]) => a < b ? -1 : 1).map(([month, ids]) => ({ month, subscriptions: ids.size })) }
}
