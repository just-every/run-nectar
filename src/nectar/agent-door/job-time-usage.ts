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
async function openTime(env: Bindings, item: TimedItem, currency: string, boundary: number, timezone: string) {
  const [history, issued] = await Promise.all([
    lifecycleHistory(env, item.subscription),
    all<Days>(env, `SELECT DISTINCT l.period_start AS "from", l.period_end AS "to"
      FROM nc_invoices i JOIN nc_invoice_lines l ON l.invoice_id=i.id
      WHERE i.subscription_id=? AND i.currency=? AND i.status='issued' AND i.invoice_kind='recurring'
        AND l.kind='metric_usage' AND l.price_id=? AND l.period_start<? AND l.period_end>?
        AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (i.id,l.id))`,
    item.subscription, currency, item.price, item.end, item.start),
  ])
  const gaps = activeSegments(item.start, item.end, [...issued, ...lifecycleIntervals(history)])
  if (!gaps.length) return
  const active = gaps.map(([a, b]) => ({ from: zonedStart(a, timezone), to: zonedStart(b, timezone) }))
  const start = active[0].from, end = active.at(-1)!.to
  const events = await metricEvents(env, item.customer, item.source, end)
  const plan: MetricPlan = JSON.parse(item.plan), dimensions = canonical(JSON.parse(item.dimensions))
  // Use the invoice engine's actual predecessors, resets, entity selection,
  // filters and dimensions. No rate, bill or job count is inferred here.
  const used = (from: number, to: number) => from < to && aggregateMetric(plan, events, { from, to, active })
    .some(row => canonical(row.dimensions) === dimensions && row.exact.numerator !== '0')
  return { current: used(Math.max(start, boundary), end), earlier: used(start, Math.min(end, boundary)) }
}

export async function openMeteredTime(env: Bindings, ledger: string, currency: string, from: string, to: string, timezone: string) {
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
  const usage = await Promise.all(items.map(item => openTime(together, item, currency, boundary, timezone)))
  return { unissuedTime: usage.some(row => row?.current), earlierTime: usage.some(row => row?.earlier) }
}
