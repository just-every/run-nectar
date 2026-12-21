// REV-002: which month each revenue contribution belongs to once months are
// closed. Each packet owns its exact contribution keys. Later activity posts
// in the earliest open month. A date alone cannot prove packet ownership.
import { issueFacts } from './period-close-facts'
import type { Bindings } from '../auth.server'
import { all, fingerprint, insist, one, parseJson, type Row } from './core'

export interface ClosedPeriods {
  latestFacts?: { id: string; period: string }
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
  let latestFacts: ClosedPeriods['latestFacts']
  let through: string | null = null
  for (const row of await all(env, `SELECT id,period,keys_json,
    json_extract(packet_json,'$.issueWitness.version') AS version,
    json_extract(packet_json,'$.rollforward.openingCents') AS openingCents,
    json_extract(packet_json,'$.rollforward.closingCents') AS closingCents
    FROM nc_period_closes ORDER BY period`)) {
    if (row.version === 3) latestFacts = { id: row.id, period: row.period }
    packets.set(row.period, { id: row.id, openingCents: row.openingCents, closingCents: row.closingCents })
    for (const key of parseJson<string[]>(row.keys_json, [])) owner.set(key, row.period)
    through = row.period
  }
  return { latestFacts, through, open: through ? nextMonth(through) : null, packets, owner }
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

// The issue and close can BOTH be surviving copies. Consider the free
// slots plus the observed close slot. Reserve the latest for the close:
// that leaves the widest possible window for the issue and its parent.
// Only the next two slots matter, even in one long run of missing actions.
// Keep SQLite integers exact across D1, including sequences above 2^53.
async function issueSequences(env: Bindings, packet: string, subjects: Set<string>) {
  const evidence = await all<{ event: string; seq: string }>(env, `WITH boundary AS (
    SELECT MIN(seq) AS seq FROM nc_audit WHERE action='revenue.close' AND subject=? HAVING COUNT(*)=1
  ), later_closes AS (
    SELECT MIN(a.seq) AS seq FROM nc_audit a JOIN nc_period_closes p ON p.id=a.subject
    WHERE a.action='revenue.close' AND p.id<>?
    GROUP BY p.id HAVING COUNT(*)=1
  ), holes AS (
    SELECT a.seq - 1 AS seq FROM nc_audit a
    WHERE a.seq BETWEEN 2 AND COALESCE((SELECT MIN(seq) FROM later_closes
      WHERE seq > (SELECT seq FROM boundary)),9223372036854775807)
      AND NOT EXISTS (SELECT 1 FROM nc_audit previous WHERE previous.seq=a.seq-1)
  ), gap_ends AS (
    SELECT seq FROM holes
    UNION ALL SELECT seq FROM boundary
    ORDER BY seq DESC LIMIT 3
  ), offsets(n) AS (VALUES (0),(1),(2)), gaps AS (
    SELECT DISTINCT g.seq-o.n AS seq FROM gap_ends g CROSS JOIN offsets o
    WHERE g.seq>o.n AND (o.n=0 OR NOT EXISTS (SELECT 1 FROM nc_audit a WHERE a.seq=g.seq-o.n))
    ORDER BY seq DESC LIMIT 2 OFFSET 1
  ), boundaries AS (
    SELECT 'close' AS event,seq FROM boundary
    UNION ALL SELECT 'firstHole',MIN(seq) FROM holes HAVING COUNT(*)>0
    UNION ALL SELECT 'lastHole',MAX(seq) FROM holes HAVING COUNT(*)>0
  ), events AS (
    SELECT event,seq FROM boundaries
    UNION ALL SELECT 'gap',MAX(seq) FROM gaps HAVING COUNT(*)>0
    UNION ALL SELECT 'prior',MIN(seq) FROM gaps HAVING COUNT(*)=2
    UNION ALL SELECT CASE a.action
      WHEN 'invoice.approve' THEN 'approval:' || a.subject
      WHEN 'credit.prepare' THEN 'request:' || r.credit_id
      WHEN 'credit.issue' THEN 'credit:' || a.subject
      ELSE 'invoice:' || a.subject END, a.seq
    FROM nc_audit a LEFT JOIN nc_credit_requests r
      ON a.action='credit.prepare' AND r.id=a.subject AND r.status='issued'
    WHERE a.action IN ('invoice.approve','invoice.issue','prepaid.topup.purchase.issue','credit.prepare','credit.issue')
      AND COALESCE(r.credit_id,a.subject) IN (SELECT value FROM json_each(?))
  ) SELECT event,CAST(MIN(seq) AS TEXT) AS seq FROM events GROUP BY event HAVING COUNT(*)=1`,
    packet, packet, JSON.stringify([...subjects]))
  return new Map(evidence.map(row => [row.event, BigInt(row.seq)]))
}

// Snapshot tables are append-only. Row order locates a candidate prefix,
// never proof of membership: check its sorted IDs against the packet digest.
// A restore that interleaves later issues must fail closed on a mismatch.
async function snapshotIssues(env: Bindings, schedules = -1, credits = -1) {
  const rows = await all<{ issue: string }>(env, `SELECT 'invoice:' || invoice_id AS issue
    FROM (SELECT invoice_id FROM nc_revenue_schedules ORDER BY rowid LIMIT ?)
    UNION ALL SELECT 'credit:' || credit_id FROM (SELECT credit_id FROM nc_revenue_credits ORDER BY rowid LIMIT ?)`,
    schedules, credits)
  // One invoice may have several schedule rows. Count all, hash each issue once.
  const issues = new Set<string>()
  let creditCount = 0
  for (const { issue } of rows) {
    issues.add(issue)
    if (issue.startsWith('credit:')) creditCount++
  }
  return { issues: [...issues].sort(), schedules: rows.length - creditCount, credits: creditCount }
}

export async function issueWitness(env: Bindings, closeId: string) {
  const { issues, schedules, credits } = await snapshotIssues(env)
  return { version: 3, closeId, schedules, credits, issuesHash: await fingerprint(issues),
    factsHash: await issueFacts(env, schedules, credits) }
}

// Undefined means a legacy packet. Either surviving marker requires both
// copies of the digest and the matching, versioned packet. A damaged
// witness (null) cannot be treated as an empty set of original issues.
async function originalIssues(env: Bindings, id: string, period: string) {
  const row = await one(env, `SELECT p.packet_json,p.packet_hash,a.detail FROM nc_period_closes p
    JOIN nc_audit a ON a.action='revenue.close' AND a.subject=p.id WHERE p.id=?`, id)
  if (!row) return null
  const packet = parseJson<Row>(row.packet_json, {})
  const detail = parseJson<Row>(row.detail, {})
  if (!packet || !detail || await fingerprint(packet) !== row.packet_hash) return null
  if (!Object.hasOwn(packet, 'issueWitness') && !Object.hasOwn(detail, 'packetHash')) return undefined
  const witness = packet.issueWitness
  if (witness?.closeId !== id || packet.period !== period ||
    detail.period !== period || detail.packetHash !== row.packet_hash) return null
  if (witness.version === 1) {
    if (!Array.isArray(witness.issues) || !witness.issues.every((key: unknown) => typeof key === 'string')) return null
    return new Set<string>(witness.issues)
  }
  const { schedules, credits, issuesHash } = witness
  if ((witness.version !== 2 && witness.version !== 3) || !Number.isSafeInteger(schedules) || schedules < 0 ||
    !Number.isSafeInteger(credits) || credits < 0) return null
  const snapshot = await snapshotIssues(env, schedules, credits)
  if (snapshot.schedules !== schedules || snapshot.credits !== credits || await fingerprint(snapshot.issues) !== issuesHash) return null
  // A matching membership digest proves neither the figures nor their
  // attribution. A disagreement cannot be localized by this one digest,
  // even if a filter or custody change hides every affected contribution.
  if (witness.version === 3) {
    insist(await issueFacts(env, schedules, credits) === witness.factsHash, 'revenue_close_evidence_unavailable', 409)
  }
  return new Set(snapshot.issues)
}

function placement(sequences: Map<string, bigint>, key: string, row: SavedContribution, knownAtClose: Set<string>) {
  const close = sequences.get('close'), issue = sequences.get(key)
  if (close === undefined || issue === undefined) return 'unknown'
  // Each hole is represented by its last slot. An occupied issue cannot
  // split a hole, so the extremes suffice to test either move of the close.
  // A pre-close credit is not an independent witness if the close moved too.
  if (issue < close) {
    const first = sequences.get('firstHole')
    return first !== undefined && first < issue && !knownAtClose.has(key) ? 'unknown' : 'original'
  }
  const last = sequences.get('lastHole')
  if (last !== undefined && issue < last) return 'unknown'
  // A credit requires an already issued parent invoice.
  if (knownAtClose.has(key)) return 'unknown'
  const gap = sequences.get('gap')
  if (gap === undefined) return 'late'

  // Try the latest free slot for the issue. A required step after it
  // excludes all earlier slots too.
  const approval = sequences.get('approval:' + row.invoiceId)
  if (approval !== undefined && gap < approval && approval < issue) return 'late'
  if (row.creditId) {
    const request = sequences.get('request:' + row.creditId)
    if (request !== undefined && gap < request && request < issue) return 'late'
    const parent = sequences.get('invoice:' + row.invoiceId)
    if (parent !== undefined && gap < parent && parent < issue) {
      // The surviving parent may itself be a copy. Both originals fit
      // only if a distinct earlier slot can hold the invoice after approval.
      const prior = sequences.get('prior')
      if (prior === undefined || (approval !== undefined && prior < approval && approval < parent)) return 'late'
    }
  }
  return 'unknown'
}

/** Older installations could start after recorded history. Only the issue
 * transaction proves when a native snapshot existed. Dates can be backdated,
 * credits have their own issue, and prepaid earnings arrive independently. */
async function beforeFirstClose(env: Bindings, rows: SavedContribution[], closed: ClosedPeriods, range?: Range) {
  const earlier = new Set<string>()
  const first = closed.packets.entries().next().value
  if (!first) return earlier
  const [period, packet] = first
  // Check the latest counted book even for ordinary, on-time closes.
  // Only the FIRST witness can speak to order at the first boundary.
  const latest = closed.latestFacts
  const counted = latest && await originalIssues(env, latest.id, latest.period)
  const groups = new Map<string, SavedContribution[]>()
  const subjects = new Set<string>(), knownAtClose = new Set<string>()
  for (const row of rows) {
    if (row.custody !== 'issue-snapshot') continue
    const owner = closed.owner.get(contributionKey(row))
    const key = row.creditId ? 'credit:' + row.creditId : 'invoice:' + row.invoiceId
    if (owner === period) {
      knownAtClose.add(key)
      knownAtClose.add('invoice:' + row.invoiceId)
    }
    if (row.period >= period || row.recognitionKind || owner) continue
    subjects.add(row.invoiceId)
    if (row.creditId) subjects.add(row.creditId)
    const group = groups.get(key) ?? []
    group.push(row)
    groups.set(key, group)
  }
  if (!groups.size) return earlier

  // A credit can also witness its parent when the first packet was empty.
  // Its own audit order matters even if its accounting month is later.
  const credits = new Map<string, string>()
  for (const row of rows) {
    if (row.custody === 'issue-snapshot' && row.creditId && groups.has('invoice:' + row.invoiceId)) {
      credits.set(row.creditId, row.invoiceId)
      subjects.add(row.creditId)
    }
  }
  const sequences = await issueSequences(env, packet.id, subjects)
  const close = sequences.get('close')
  const originals = latest?.id === packet.id ? counted : await originalIssues(env, packet.id, period)
  for (const [credit, invoice] of credits) {
    const issue = sequences.get('credit:' + credit)
    const parent = 'invoice:' + invoice
    if (close !== undefined && issue !== undefined && issue < close && (sequences.get(parent) ?? close) > close) {
      knownAtClose.add(parent)
    }
  }
  for (const [key, group] of groups) {
    const order = placement(sequences, key, group[0], knownAtClose)
    // The independent snapshot can veto either placement. Never use it
    // to bypass missing events, gaps or conflicting prerequisites.
    const conflict = originals === null || (originals !== undefined && originals.has(key) !== (order === 'original'))
    if (order === 'unknown' || conflict) {
      // Only retain the original rows for a projection that cannot expose
      // their dates or distinguish the two possible opening balances.
      insist(unaffected(group, closed.open!, range), 'revenue_close_evidence_unavailable', 409)
    }
    if (order === 'late') continue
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
