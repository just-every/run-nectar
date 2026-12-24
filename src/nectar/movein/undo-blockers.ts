// What keeps a move from being undone, read for whole moves at once, before
// anything is removed. Every native edit of an imported record gives it a new
// revision or adds a record that depends on it. Undo itself compares each
// record's full value again in the transaction that removes it.
import type { Bindings } from '../../auth.server'
import { canonicalJson, sha256 } from '../../modules/import-kit/src/d1/index'
import { all, insist, one, type Row } from '../core'
import { DEPENDENTS, DOCUMENT_COLLECTIONS, NUMBERING_SOURCES } from './target'
import { references, type Reference } from './undo-references'

/** `cause` is given when the records that stay are those of an erased customer. */
export interface UndoBlocker { kind: string; target: string; reason: string; cause?: 'erasure' }

/** Where each kind lives, and which of its rows an import may own. */
export const RECORDS: Record<string, { table: string; own: string; dependents: string }> = {
  meter: { table: 'nc_meters', own: "t.origin = 'import'", dependents: DEPENDENTS.meter },
  product: { table: 'nc_products', own: "t.origin = 'import'", dependents: DEPENDENTS.product },
  price: { table: 'nc_prices', own: "t.origin = 'import'", dependents: DEPENDENTS.price },
  customer: { table: 'nc_customers', own: "t.origin = 'import'", dependents: DEPENDENTS.customer },
  subscription: { table: 'nc_subscriptions', own: "t.origin = 'import'", dependents: DEPENDENTS.subscription },
  // The number register's choices are few and have no index: they are read once, not once per document.
  invoice: { table: 'nc_incumbent_invoices', own: "t.document_kind = 'invoice'", dependents: `${DOCUMENT_COLLECTIONS} + (?1 IN (SELECT source FROM numbered))` },
  credit_note: { table: 'nc_incumbent_invoices', own: "t.document_kind = 'credit-note'", dependents: `${DOCUMENT_COLLECTIONS} + (?1 IN (SELECT source FROM numbered))` },
  history: { table: 'nc_incumbent_history', own: '1', dependents: '0' },
}

/** Records edited or billed on since they moved, by move. */
async function usedRecords(env: Bindings, jobs: string[], found: Map<string, UndoBlocker[]>) {
  for (const [kind, { table, own, dependents }] of Object.entries(RECORDS)) {
    const rows = await all<Row>(env, `WITH numbered AS MATERIALIZED (${NUMBERING_SOURCES}), state AS (
        SELECT p.job_id, p.ordinal, p.effect_ordinal, p.target_id, t.id IS NULL AS removed,
          t.revision IS NOT json_extract(p.record_json, '$.appliedRevision') AS edited, ${dependents.replaceAll('?1', 'p.target_id')} AS dependents
        FROM ik_provenance p LEFT JOIN ${table} t ON t.id = p.target_id AND ${own}
        WHERE p.job_id IN (SELECT value FROM json_each(?)) AND p.reversed = 0 AND p.target_kind = ?)
      SELECT * FROM state WHERE removed OR edited OR dependents ORDER BY ordinal, effect_ordinal`, JSON.stringify(jobs), kind)
    for (const row of rows) found.get(row.job_id)!.push({ kind, target: row.target_id,
      reason: row.removed ? 'removed since import' : row.dependents ? `${row.dependents} later record(s) depend on it` : 'edited since import' })
  }
}

/** Records that others still use, one blocker each. */
function usedBy(uses: Reference[]): UndoBlocker[] {
  const records = new Map<string, Reference[]>()
  for (const use of uses) { const key = `${use.kind}|${use.target}`; records.set(key, [...(records.get(key) ?? []), use]) }
  return [...records.values()].map(group => {
    const count = group.reduce((sum, use) => sum + use.count, 0), erased = group.every(use => use.erased)
    return { kind: group[0].kind, target: group[0].target, reason: erased ? `${count} record(s) kept for an erased customer still use it` : `${count} record(s) that stay still use it`,
      ...(erased ? { cause: 'erasure' as const } : {}) }
  })
}

/** What records outside these moves still use, by move. A move that brought only customers needs no more than this and their own state. */
export async function usedElsewhere(env: Bindings, jobs: string[]): Promise<Map<string, UndoBlocker[]>> {
  const uses = await references(env, jobs)
  return new Map(jobs.map(job => [job, usedBy(uses.filter(use => use.job === job))]))
}

/** Every record of these moves that has since been edited, built on or is still used, by move. A move whose own records
 * already answer no is not searched further, so a book that is in use costs no more to list. */
export async function undoBlockers(env: Bindings, jobs: string[]): Promise<Map<string, UndoBlocker[]>> {
  const found = new Map<string, UndoBlocker[]>(jobs.map(job => [job, []]))
  if (!jobs.length) return found
  await usedRecords(env, jobs, found)
  // A closed month keeps the revenue it counted. Without its invoices no closed month could be read again.
  const closed = await all<{ job_id: string; id: string; period: string; invoices: number }>(env, `SELECT p.job_id, c.id, c.period, COUNT(DISTINCT p.target_id) AS invoices FROM nc_period_closes c JOIN json_each(c.keys_json) k
    JOIN ik_provenance p ON p.target_id = substr(k.value, 1, instr(k.value, '|') - 1) AND p.target_kind = 'invoice' AND p.job_id IN (SELECT value FROM json_each(?)) AND p.reversed = 0 GROUP BY p.job_id, c.id ORDER BY c.period`, JSON.stringify(jobs))
  for (const close of closed) found.get(close.job_id)!.push({ kind: 'period_close', target: close.id, reason: `${close.period} is closed and counts ${close.invoices} of its invoices. Keep this import: a newer capture can be imported over it` })
  for (const [job, blockers] of await usedElsewhere(env, jobs.filter(job => !found.get(job)!.length))) found.set(job, blockers)
  return found
}

/** The bills of one move that a closed month counts. */
export const closedInvoices = (env: Bindings, job: string) => all<{ target: string; period: string }>(env, `SELECT p.target_id AS target, MIN(c.period) AS period FROM nc_period_closes c JOIN json_each(c.keys_json) k
  JOIN ik_provenance p ON p.target_id = substr(k.value, 1, instr(k.value, '|') - 1) AND p.target_kind = 'invoice' AND p.job_id = ? AND p.reversed = 0 GROUP BY p.target_id`, job)

export interface UndoFinish {
  /** Stands for exactly these records in this state of the move. */
  fingerprint: string
  remove: Record<string, number>
  keep: UndoBlocker[]
}

/** How an undo that stopped half-way can end: what it can still remove, and every record that has to stay, because it is
 * in use or because a record that stays needs it. Null when nothing has to stay, so that the undo can simply go on. */
export async function undoFinish(env: Bindings, job: string): Promise<UndoFinish | null> {
  const found = new Map<string, UndoBlocker[]>([[job, []]])
  await usedRecords(env, [job], found)
  const uses = await references(env, [job], true)
  const key = (record: { kind: string; target: string }) => `${record.kind}|${record.target}`, keep = new Map<string, UndoBlocker>()
  for (const blocker of [...found.get(job)!, ...usedBy(uses.filter(use => !use.by)),
    ...(await closedInvoices(env, job)).map(({ target, period }) => ({ kind: 'invoice', target, reason: `${period} is closed and counts it` }))]) if (!keep.has(key(blocker))) keep.set(key(blocker), blocker)
  if (!keep.size) return null
  const needs = new Map<string, Reference[]>()
  for (const use of uses) if (use.by) needs.set(key(use.by), [...(needs.get(key(use.by)) ?? []), use])
  // The set grows while it is walked, so a record reached this way brings along what it needs in turn.
  for (const [by, blocker] of keep) for (const use of needs.get(by) ?? [])
    if (!keep.has(key(use))) keep.set(key(use), { kind: use.kind, target: use.target, reason: `a ${blocker.kind.replace('_', ' ')} that stays needs it` })
  const stored = await one<{ fence: number }>(env, 'SELECT fence FROM ik_jobs WHERE id = ?', job)
  insist(stored, 'import_job_not_found', 404)
  const remove: Record<string, number> = {}
  for (const { kind, n } of await all<{ kind: string; n: number }>(env, 'SELECT target_kind AS kind, COUNT(*) AS n FROM ik_provenance WHERE job_id = ? AND reversed = 0 GROUP BY target_kind ORDER BY target_kind', job)) {
    const left = n - [...keep.values()].filter(record => record.kind === kind).length
    if (left) remove[kind] = left
  }
  return { fingerprint: sha256(canonicalJson([job, stored.fence, remove, [...keep.keys()].sort()])), remove, keep: [...keep.values()] }
}
