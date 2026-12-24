// Up to 0.1.47 an erasure gave a usage event and the mark that voided it two unrelated IDs. The mark still says how
// many events its correction voided, not which. This reads from the kept records what still follows, and guesses nothing.
import type { Bindings } from '../auth.server'
import { all, type Row } from './core'

const VOIDED = 'erased-voided-'
/** The anonymous ID of a usage event that a correction voided. */
export const voidedUsageId = (record: string) => VOIDED + record

export interface ErasedVoid { status: 'voided' | 'unknown'; correction: string | null }

/** By usage record ID, for events no mark names: `voided` where the kept facts prove it, `unknown` where they leave it open. */
export async function erasedVoids(env: Bindings): Promise<Map<string, ErasedVoid>> {
  const found = new Map<string, ErasedVoid>()
  const marks = await all(env, `SELECT c.id,c.customer_id,COUNT(*) AS count,EXISTS(SELECT 1 FROM nc_erasure_requests r WHERE r.customer_id=c.customer_id AND r.purged_at IS NOT NULL) AS removed
    FROM nc_usage_voids v JOIN nc_usage_corrections c ON c.id=v.correction_id WHERE v.event_id='erased-'||v.id GROUP BY c.id`)
  if (marks.length) await fromMarks(env, marks, found)
  await afterRemoval(env, found)
  return found
}

/** The end of retention can remove a correction with its marks. The events it voided that were never billed stay. */
async function afterRemoval(env: Bindings, found: Map<string, ErasedVoid>) {
  for (const { id } of await all(env, `SELECT e.id FROM nc_customers c JOIN nc_usage_events e ON e.customer_id=c.id
    WHERE c.erased_at IS NOT NULL AND e.event_id='${VOIDED}'||e.id AND NOT EXISTS(SELECT 1 FROM nc_usage_voids v WHERE v.event_id=e.event_id)`))
    found.set(id, { status: 'voided', correction: null })
  // The receipt says how many marks went, and how many of them the erasure had kept linked. The rest named no event.
  const lost = await all(env, `SELECT r.customer_id,(SELECT MAX(a.at) FROM nc_audit a JOIN nc_erased_records x ON x.record_id=a.subject
      WHERE x.request_id=r.id AND a.action='usage.correction.approve') AS until
    FROM nc_erasure_requests r WHERE r.purged_at IS NOT NULL AND (SELECT SUM(json_extract(value,'$.records')) FROM json_each(r.receipt_json,'$.removal.records')
      WHERE json_extract(value,'$.kind')='nc_usage_voids')>COALESCE(json_extract(r.receipt_json,'$.retained.linkedUsageVoids'),0)`)
  for (const { customer_id, until } of lost)
    for (const { id } of await all(env, "SELECT id FROM nc_usage_events WHERE customer_id=? AND status='active' AND invoice_id IS NULL AND received_at<=?", customer_id, until ?? Number.MAX_SAFE_INTEGER))
      if (!found.has(id)) found.set(id, { status: 'unknown', correction: null })
}

async function fromMarks(env: Bindings, marks: Row[], found: Map<string, ErasedVoid>) {
  // A correction voids what its customer had sent by then, up to the end of the last bill it covered (a day more, for any time zone), and never what it adds itself.
  const rows = await all(env, `SELECT c.id AS correction,e.id AS event FROM nc_usage_corrections c JOIN nc_usage_events e ON e.customer_id=c.customer_id
    WHERE c.id IN (SELECT value FROM json_each(?)) AND e.received_at<=c.decided_at AND e.invoice_id IS NOT c.id
      AND e.occurred_at<COALESCE((SELECT CAST(strftime('%s',MAX(i.period_end)) AS INTEGER)*1000+86400000 FROM nc_usage_replays r JOIN nc_invoices i ON i.id=r.invoice_id WHERE r.correction_id=c.id),9e15)`,
  JSON.stringify(marks.map(mark => mark.id)))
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
}
