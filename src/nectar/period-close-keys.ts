// REV-002: which month each revenue contribution belongs to once months are
// closed. Each packet owns its exact contribution keys. Later activity posts
// in the earliest open month. A date alone cannot prove packet ownership.
import type { Bindings } from '../auth.server'
import { all, parseJson } from './core'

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

/** Older installations could start after recorded history. Only the issue
 * transaction proves when a native snapshot existed. Dates can be backdated,
 * credits have their own issue, and prepaid earnings arrive independently. */
async function beforeFirstClose(env: Bindings, rows: SavedContribution[], closed: ClosedPeriods) {
  const earlier = new Set<string>()
  const first = closed.packets.entries().next().value
  if (!first) return earlier
  const [period, packet] = first
  const candidates = rows.filter(row => row.period < period && row.custody === 'issue-snapshot' &&
    !row.recognitionKind && !closed.owner.has(contributionKey(row)))
  if (!candidates.length) return earlier
  const subjects = new Set(candidates.map(row => row.creditId ?? row.invoiceId))
  const issues = await all(env, `SELECT action,subject FROM nc_audit
    WHERE action IN ('invoice.issue','prepaid.topup.purchase.issue','credit.issue')
    AND subject IN (SELECT value FROM json_each(?))
    AND seq < (SELECT seq FROM nc_audit WHERE action='revenue.close' AND subject=?)`, JSON.stringify([...subjects]), packet.id)
  const invoices = new Set<string>(), credits = new Set<string>()
  for (const issue of issues) {
    if (issue.action === 'credit.issue') credits.add(issue.subject)
    else invoices.add(issue.subject)
  }
  for (const row of candidates) {
    if (row.creditId ? credits.has(row.creditId) : invoices.has(row.invoiceId)) earlier.add(contributionKey(row))
  }
  return earlier
}

/** An explicit packet always wins, including a later close that already
 * absorbed an adjustment. Never create a packet or change a posting on read. */
export async function adjustForClosed<T extends SavedContribution>(env: Bindings, rows: T[], closed: ClosedPeriods): Promise<T[]> {
  if (!closed.through) return rows
  const earlier = await beforeFirstClose(env, rows, closed)
  return rows.map(row => {
    const key = contributionKey(row), frozen = closed.owner.get(key)
    if (frozen) return frozen === row.period ? row : { ...row, adjustedFrom: row.period, period: frozen }
    if (earlier.has(key)) return row
    return row.period <= closed.through! ? { ...row, adjustedFrom: row.period, period: closed.open! } : row
  })
}
