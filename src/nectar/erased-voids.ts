// Up to 0.1.47 an erasure gave a usage event and the mark that voided it two unrelated IDs. The mark still says how
// many events its correction voided, not which. This reads from the kept records what still follows, and guesses nothing.
import type { Bindings } from '../auth.server'
import { all, type Row } from './core'
import { isDate, localDate, validTimeZone, zonedStart } from './dates'

export interface ErasedVoid { status: 'voided' | 'unknown'; correction: string | null }

// Erasure clears the saved inputs. The replay still names each issued bill, and issuing the first bill locks the timezone.
// Rating and replay both stop before local midnight on the last bill's end date.
function replayWindow({ first, end, start_date, timezone, removed, all_issued }: Row) {
  if (removed || !all_issued || !isDate(first) || !isDate(end) || first >= end || !validTimeZone(timezone)) return {}
  const until = zonedStart(end, timezone)
  // Approval requires replay from the earliest event's local day, clamped to the subscription start.
  // A replay covering that start can therefore void even an earlier predecessor.
  if (isDate(start_date) && first > start_date) {
    const from = zonedStart(first, timezone)
    // If midnight repeats, a reading earlier on the same local day could still qualify.
    if (localDate(from - 1, timezone) < first) return { from, until }
  }
  return { until }
}

/** By usage record ID: `voided` where the kept facts leave no other event, `unknown` where the mark may belong to it. */
export async function erasedVoids(env: Bindings): Promise<Map<string, ErasedVoid>> {
  const found = new Map<string, ErasedVoid>()
  const marks = await all(env, `WITH lost AS (
      SELECT correction_id,COUNT(*) AS count FROM nc_usage_voids WHERE event_id='erased-'||id GROUP BY correction_id
    )
    SELECT c.id,c.customer_id,lost.count,s.start_date,b.timezone,MIN(i.period_start) AS first,MAX(i.period_end) AS end,
      COUNT(i.id)=COUNT(*) AS all_issued,
      EXISTS(SELECT 1 FROM nc_erasure_requests e WHERE e.customer_id=c.customer_id AND e.purged_at IS NOT NULL) AS removed
    FROM lost JOIN nc_usage_corrections c ON c.id=lost.correction_id
    LEFT JOIN nc_subscriptions s ON s.id=c.subscription_id LEFT JOIN nc_business b ON b.singleton=1
    LEFT JOIN nc_usage_replays r ON r.correction_id=c.id
    LEFT JOIN nc_invoices i ON i.id=r.invoice_id AND i.subscription_id=c.subscription_id AND i.customer_id=c.customer_id
      AND i.status='issued' AND i.invoice_kind='recurring'
    GROUP BY c.id`)
  if (!marks.length) return found
  // A correction can only void what the customer had sent by then, and never what it adds itself.
  const windows = Object.fromEntries(marks.map(mark => [mark.id, replayWindow(mark)]))
  const rows = await all(env, `WITH windows AS (
      SELECT key AS id,value->>'from' AS start_ms,value->>'until' AS end_ms FROM json_each(?)
    )
    SELECT c.id AS correction,e.id AS event FROM windows w
    JOIN nc_usage_corrections c ON c.id=w.id JOIN nc_usage_events e ON e.customer_id=c.customer_id
    WHERE e.received_at<=c.decided_at AND e.invoice_id IS NOT c.id
      AND (w.start_ms IS NULL OR e.occurred_at>=w.start_ms)
      AND (w.end_ms IS NULL OR e.occurred_at<w.end_ms)`, JSON.stringify(windows))
  const events = new Map<string, Set<string>>(marks.map(mark => [mark.id, new Set()]))
  for (const row of rows) events.get(row.correction)!.add(row.event)
  for (const customer of new Set(marks.map(mark => mark.customer_id as string))) {
    let open = marks.filter(mark => mark.customer_id === customer)
    // Once retention has ended, events are gone and their marks are not, so the counts prove nothing.
    const complete = !open[0].removed
    for (let mark: Row | undefined; complete && (mark = open.find(row => events.get(row.id)!.size === row.count));) {
      const own = events.get(mark.id)!, correction = mark.id as string
      open = open.filter(row => row.id !== correction)
      for (const event of own) {
        found.set(event, { status: 'voided', correction })
        for (const other of open) events.get(other.id)!.delete(event)
      }
    }
    // Together the rest may still account for every event, without saying which correction voided which.
    const left = new Set(open.flatMap(row => [...events.get(row.id)!]))
    const status = complete && left.size === open.reduce((sum, row) => sum + row.count, 0) ? 'voided' : 'unknown'
    for (const event of left) found.set(event, { status, correction: null })
  }
  return found
}
