// The import kit's reviewed way to end an undo that cannot take everything back:
// it removes what nothing uses and keeps the rest. This says what is still in use.
// The kit repeats every check in the transaction that removes a record.
import type { Bindings } from '../../auth.server'
import { canonicalJson, type D1Database, type D1PreservedUndoAdapter, type D1Sql, type D1TargetAdapter, type D1UndoDependency, type D1UndoEffect, type D1UndoObservation } from '../../modules/import-kit/src/d1/index'
import { one, readsTogether } from '../core'
import { closedInvoices, RECORDS } from './undo-blockers'
import { references } from './undo-references'

const sql = (text: string, ...params: unknown[]): D1Sql => ({ sql: text, params })
const CHECKS_PER_BATCH = 500

export const privacyGeneration = async (env: Bindings) => (await one<{ value: number }>(env, 'SELECT value FROM nc_privacy_generation WHERE id = 1'))!.value
export const sameGeneration = (value: number) => sql('EXISTS(SELECT 1 FROM nc_privacy_generation WHERE id = 1 AND value = ?)', value)

/** Which of these records still stand exactly as they were imported, with nothing built on them. */
async function untouched(db: D1Database, targets: D1TargetAdapter, effects: D1UndoEffect[]) {
  const same = new Set<string>()
  for (let at = 0; at < effects.length; at += CHECKS_PER_BATCH) {
    const part = effects.slice(at, at + CHECKS_PER_BATCH)
    const answers = await db.batch(part.map(({ expected }) => {
      const match = targets.matches(expected, expected.destination, expected.targetKind, expected.targetId)
      return db.prepare(`SELECT CASE WHEN (${match.sql}) THEN 1 ELSE 0 END AS same`).bind(...(match.params ?? []))
    })) as { results: { same: number }[] }[]
    answers.forEach((answer, index) => { if (answer.results[0]?.same === 1) same.add(part[index].provenance.id) })
  }
  return same
}

export const keepingUndo = (targets: D1TargetAdapter): D1PreservedUndoAdapter['preparePreservedUndo'] => async (db, destination, effects) => {
  const env = { DB: db } as unknown as Bindings
  // Read first: a record that comes to use an imported one after this moves it on, and the removal is refused.
  const guards = [sameGeneration(await privacyGeneration(env))]
  if (!effects.length) return { observations: [], dependencies: [], guards }
  const job = effects[0].provenance.jobId, same = await untouched(db, targets, effects)
  const together = readsTogether(env).DB as unknown as D1Database
  const observations = await Promise.all(effects.map(async ({ provenance: { id: effectId }, expected }): Promise<D1UndoObservation> => {
    const { targetKind: kind, targetId: id } = expected, { table } = RECORDS[kind], entity = { table, recordId: id }
    if (same.has(effectId)) return { effectId, current: expected, entity }
    const current = await targets.read(together, destination, kind, id) ?? null
    // A record in use never matches its import, so what keeps it is fenced by its revision.
    return { effectId, current, entity, ...(current && canonicalJson(current) !== canonicalJson(expected) ? { guard: sql(`EXISTS(SELECT 1 FROM ${table} WHERE id = ? AND revision = ?)`, id, current.revision) } : {}) }
  }))
  const byRecord = new Map(effects.map(({ provenance: { id }, expected }) => [`${expected.targetKind}|${expected.targetId}`, id]))
  const dependencies: D1UndoDependency[] = []
  for (const use of await references(env, [job], true)) {
    const requiredEffectId = byRecord.get(`${use.kind}|${use.target}`)!
    // A row outside the import is named by its table, the column and the record it uses.
    const cause = { table: use.table, recordId: use.by?.target ?? use.target, field: use.column }
    dependencies.push({ requiredEffectId, ...(use.by ? { dependentEffectId: byRecord.get(`${use.by.kind}|${use.by.target}`)! } : {}), cause, evidence: { records: use.count } })
  }
  for (const { target, period } of await closedInvoices(env, job))
    dependencies.push({ requiredEffectId: byRecord.get(`invoice|${target}`)!, cause: { table: 'nc_period_closes', recordId: target }, evidence: { period } })
  return { observations, dependencies, guards }
}

/** Reads of records this move no longer has are answered at once, so that a large one ends within a request's reads.
 * The kit still proves in its own transaction that each of them is absent. */
export async function withoutRemoved(env: Bindings, targets: D1TargetAdapter, job: string): Promise<D1TargetAdapter> {
  const gone = new Set<string>()
  for (const [kind, { table }] of Object.entries(RECORDS)) {
    const { results } = await env.DB.prepare(`SELECT p.target_id AS id FROM ik_provenance p WHERE p.job_id = ? AND p.reversed = 1 AND p.target_kind = ? AND NOT EXISTS(SELECT 1 FROM ${table} t WHERE t.id = p.target_id)`).bind(job, kind).all<{ id: string }>()
    for (const { id } of results) gone.add(`${kind}|${id}`)
  }
  return { ...targets, read: async (db, destination, kind, id) => gone.has(`${kind}|${id}`) ? undefined : targets.read(db, destination, kind, id) }
}
