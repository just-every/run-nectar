import type { Bindings } from '../../auth.server'
import { all, canonical, readsTogether } from '../core'
import { zonedStart, type Days } from '../dates'
import { activeSegments } from '../lifecycle-math'
import { lifecycleHistory, lifecycleIntervals } from '../lifecycle-records'
import { metricEvents } from '../meter-definitions'
import { aggregateMetric } from '../metric-aggregate'
import type { MetricPlan } from '../metric-plan'
import { serviceEndSql } from '../renewal-sql'

type TimedItem = {
  subscription: string; customer: string; price: string; source: string
  start: string; end: string; plan: string; dimensions: string
}

// A billed snapshot can still measure service on the next bill. Subtract
// only issued service periods for this price, leaving gaps between bills.
// A draft, another price on the same invoice or a credit purchase closes none.
async function openTime(env: Bindings, item: TimedItem, currency: string, boundary: number, timezone: string, pending: boolean) {
  const [history, issued] = await Promise.all([
    lifecycleHistory(env, item.subscription),
    all<Days>(env, `SELECT DISTINCT l.period_start AS "from", l.period_end AS "to"
      FROM nc_invoices i JOIN nc_invoice_lines l ON l.invoice_id=i.id
      WHERE i.subscription_id=? AND i.currency=? AND i.status='issued' AND i.invoice_kind='recurring'
        AND l.kind='metric_usage' AND l.price_id=? AND l.period_start<? AND l.period_end>?
        AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (i.id,l.id))`,
    item.subscription, currency, item.price, item.end, item.start),
  ])
  const pauses = lifecycleIntervals(history)
  const service = (covered: Days[]) => activeSegments(item.start, item.end, [...pauses, ...covered])
    .map(([a, b]) => ({ from: zonedStart(a, timezone), to: zonedStart(b, timezone) }))
  const gaps = service(issued)
  if (!gaps.length && !pending) return
  const start = zonedStart(item.start, timezone), end = zonedStart(item.end, timezone)
  const events = await metricEvents(env, item.customer, item.source, end)
  const plan: MetricPlan = JSON.parse(item.plan), dimensions = canonical(JSON.parse(item.dimensions))
  const posted = events.filter(event => event.invoiceId !== null)
  const active = posted.length === events.length ? [] : service([])
  function awaiting(from: number, to: number) {
    if (from >= to) return false
    const measure = (readings: typeof events, intervals: typeof gaps) =>
      aggregateMetric(plan, readings, { from, to, active: intervals }).find(row => canonical(row.dimensions) === dimensions)
    const open = gaps.length ? measure(events, gaps) : undefined
    if (open && open.exact.numerator !== '0') return true
    if (!active.length) return false
    // A late reading can replace the opening state of an already issued
    // bill, even by resetting it to zero or moving it out of this price.
    // Compare the engine's quantities and contributing events on active days.
    return canonical(measure(events, active) ?? null) !== canonical(measure(posted, active) ?? null)
  }
  return { current: awaiting(Math.max(start, boundary), end), earlier: awaiting(start, Math.min(end, boundary)) }
}

export async function openMeteredTime(env: Bindings, ledger: string, currency: string, from: string, to: string, timezone: string, pending: boolean) {
  const items = await all<TimedItem>(env, `${ledger}, funded AS (
      SELECT customer_id, MIN(service_date) AS since FROM ledger GROUP BY customer_id
    ), timed AS (
      SELECT s.id AS subscription, s.customer_id AS customer, p.id AS price, m.source_meter_id AS source,
        m.metric_plan_json AS plan, p.dimensions_json AS dimensions,
        MAX(f.since, s.start_date, COALESCE(s.cutover_start,''), COALESCE(s.trial_end,''), t.effective_from) AS start,
        MIN(?2, ${serviceEndSql()}, COALESCE(t.effective_to,?2)) AS end
      FROM funded f JOIN nc_subscriptions s ON s.customer_id=f.customer_id
      JOIN nc_items t ON t.subscription_id=s.id JOIN nc_prices p ON p.id=t.price_id
      JOIN nc_meters m ON m.id=p.meter_id
      WHERE s.billing_mode='live' AND p.currency=?1 AND json_extract(m.metric_plan_json,'$.aggregation')='time_weighted'
        AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (s.id,t.id))
    ) SELECT * FROM timed WHERE start<end`, currency, to)
  const together = readsTogether(env), boundary = zonedStart(from, timezone)
  const usage = await Promise.all(items.map(item => openTime(together, item, currency, boundary, timezone, pending)))
  return { unissuedTime: usage.some(row => row?.current), earlierTime: usage.some(row => row?.earlier) }
}
