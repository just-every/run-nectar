// REV-002: which month each revenue contribution belongs to once months are
// closed. Each packet owns its exact contribution keys. Later activity posts
// in the earliest open month. A date alone cannot prove packet ownership.
import type { Bindings } from '../auth.server'
import { all, insist, parseJson } from './core'

export interface ClosedPeriods {
  through: string | null
  open: string | null
  /** Only these months have a packet, including closes with no contribution keys. */
  packets: Map<string, { id: string; openingCents: number; closingCents: number }>
  owner: Map<string, string>
}
const monthIndex = (period: string) => { const [year, month] = period.split('-').map(Number); return year * 12 + month - 1 }
const monthAt = (index: number) => `${String(Math.floor(index / 12)).padStart(4, '0')}-${String(index % 12 + 1).padStart(2, '0')}`
export const nextMonth = (period: string) => monthAt(monthIndex(period) + 1)

export interface KeyedContribution { period: string; kind: string; invoiceId: string; lineId: string | null; creditId: string | null; amountCents: number; adjustedFrom?: string }
/** Stable across re-dating: always built from the contribution's own saved period. */
export const contributionKey = (row: KeyedContribution) => `${row.invoiceId}|${row.kind}|${row.lineId ?? row.creditId ?? ''}|${row.adjustedFrom ?? row.period}|${row.amountCents}`

export async function closedPeriods(env: Bindings): Promise<ClosedPeriods> {
  const packets: ClosedPeriods['packets'] = new Map()
  const owner = new Map<string, string>()
  let through: string | null = null
  for (const row of await all(env, `SELECT id,period,keys_json,
    json_extract(packet_json,'$.rollforward.openingCents') AS openingCents,
    json_extract(packet_json,'$.rollforward.closingCents') AS closingCents
    FROM nc_period_closes ORDER BY period`)) {
    packets.set(row.period, { id: row.id, openingCents: row.openingCents, closingCents: row.closingCents })
    for (const key of parseJson<string[]>(row.keys_json, [])) owner.set(key, row.period)
    through = row.period
  }
  return { through, open: through ? nextMonth(through) : null, packets, owner }
}

type SavedContribution = KeyedContribution & { custody: string; recognitionKind?: string }

type Range = { from: string; to: string }

/** A missing sequence leaves two possibilities: original months or the open
 * month. A range must exclude both and have the same opening under either
 * placement. Test each issue separately: independent gaps cannot offset one
 * another. Source detail and tie-out expose all rows, so need every placement. */
function unaffected(rows: SavedContribution[], open: string, range?: Range) {
  if (!range) return false
  if (range.from > open) return true
  if (range.to >= open) return false
  let opening = 0n
  for (const row of rows) {
    if (row.period > range.to) continue
    if (row.period >= range.from) return false
    const billing = row.kind === 'billing' || row.kind === 'credit-billing'
    opening += billing ? BigInt(row.amountCents) : -BigInt(row.amountCents)
  }
  return opening === 0n
}

/** Older installations could start after recorded history. Only the issue
 * transaction proves when a native snapshot existed. Dates can be backdated,
 * credits have their own issue, and prepaid earnings arrive independently. */
async function beforeFirstClose(env: Bindings, rows: SavedContribution[], closed: ClosedPeriods, range?: Range) {
  const earlier = new Set<string>()
  const first = closed.packets.entries().next().value
  if (!first) return earlier
  const [period, packet] = first
  const groups = new Map<string, SavedContribution[]>()
  const subjects = new Set<string>()
  for (const row of rows) {
    if (row.period >= period || row.custody !== 'issue-snapshot' || row.recognitionKind || closed.owner.has(contributionKey(row))) continue
    const subject = row.creditId ?? row.invoiceId
    subjects.add(subject)
    const key = row.creditId ? 'credit:' + subject : 'invoice:' + subject
    const group = groups.get(key) ?? []
    group.push(row)
    groups.set(key, group)
  }
  if (!groups.size) return earlier

  // Compare sequences in SQLite. Count on both sides of the boundary so
  // a duplicate after the packet cannot make an earlier event look unique.
  const events = await all<{ event: string; prior: number | null }>(env, `SELECT
    CASE action WHEN 'credit.issue' THEN 'credit:' ELSE 'invoice:' END || subject AS event,
    MIN(seq) < (SELECT MIN(seq) FROM nc_audit
      WHERE action='revenue.close' AND subject=? HAVING COUNT(*)=1) AS prior
    FROM nc_audit WHERE action IN ('invoice.issue','prepaid.topup.purchase.issue','credit.issue')
      AND subject IN (SELECT value FROM json_each(?))
    GROUP BY event HAVING COUNT(*)=1`, packet.id, JSON.stringify([...subjects]))
  const prior = new Map(events.map(row => [row.event, row.prior]))
  for (const [key, group] of groups) {
    const placement = prior.get(key)
    if (placement === 0) continue // Proven late.
    if (placement !== 1) {
      // Only retain the original rows for a projection that cannot expose
      // their dates or distinguish the two possible opening balances.
      insist(unaffected(group, closed.open!, range), 'revenue_close_evidence_unavailable', 409)
    }
    for (const row of group) earlier.add(contributionKey(row))
  }
  return earlier
}

/** An explicit packet always wins, including a later close that already
 * absorbed an adjustment. Never create a packet or change a posting on read. */
export async function adjustForClosed<T extends SavedContribution>(env: Bindings, rows: T[], closed: ClosedPeriods, range?: Range): Promise<T[]> {
  if (!closed.through) return rows
  const earlier = await beforeFirstClose(env, rows, closed, range)
  return rows.map(row => {
    const key = contributionKey(row), frozen = closed.owner.get(key)
    if (frozen) return frozen === row.period ? row : { ...row, adjustedFrom: row.period, period: frozen }
    if (earlier.has(key)) return row
    return row.period <= closed.through! ? { ...row, adjustedFrom: row.period, period: closed.open! } : row
  })
}
