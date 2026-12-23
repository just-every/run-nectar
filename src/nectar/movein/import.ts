import type { Bindings } from '../../auth.server'
import { applyD1ImportBatches, canonicalJson, createD1ImportJob, resumeD1Import, rollbackD1Import, sha256, undoD1Import, type D1ImportContext, type ImportPlan, type Json } from '../../modules/import-kit/src/d1/index'
import { actorLabel, requireMember, type Actor } from '../actor'
import { all, commit, insist, NectarError, one } from '../core'
import { importOriginalFiles } from '../import-originals'
import type { Input } from '../input'
import { buildChargebeeImport } from './chargebee'
import { CHARGEBEE_CUSTOMERS_FIELD } from './chargebee-csv'
import { buildChargebeeShadowImport } from './chargebee-shadow'
import { billingDestination, importContext, importSources, knownImportSource } from './import-context'
import { buildPaddleImport } from './paddle'
import { isMoveSource, type MoveSource } from './sources'
import { buildStripeImport } from './stripe'
import { customerUndoBlockers, KINDS, readImportedCustomers } from './target'

export interface Preview {
  source?: MoveSource
  mapped?: { location: string; targets: string[]; existing: boolean }[]
  fingerprint: string
  counts: Json
  create: Record<string, number>
  rejected: { location: string; reason: string }[]
  attention: { location: string; reason: string }[]
  coverage: { file: string; manifest: number | null; found: number; complete: boolean }[]
  gaps: string[]
  carry: Record<string, string>
  chargebee?: {
    customersToCreate: { location: string; externalId: string; name: string; billingEmail: string; address: string; currency: string; taxExemptRef: string }[]
    originalOnly: { field: string; rows: number }[]
  }
}

export function importSourceName(input: Input): MoveSource {
  const source = input.text('source', { optional: true }) || 'stripe'
  insist(isMoveSource(source), 'unknown_import_source')
  return source
}

async function buildImport(env: Bindings, actor: Actor, input: Input) {
  const source = importSourceName(input)
  if (source === 'chargebee' && (input.has(CHARGEBEE_CUSTOMERS_FIELD) || input.has(`${CHARGEBEE_CUSTOMERS_FIELD}_b64`))) {
    return buildChargebeeImport(env, actor, input)
  }
  const context = importContext(env, actor, source === 'chargebee' ? importSources.chargebeeShadow : importSources[source])
  const result = source === 'chargebee' ? await buildChargebeeShadowImport(env, input, context)
    : source === 'paddle' ? await buildPaddleImport(env, input, context)
    : await buildStripeImport(env, input, context)
  return { ...result, context }
}

export async function previewImport(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'records')
  return (await buildImport(env, actor, input)).preview
}

export async function applyImport(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'records')
  const reviewed = input.text('fingerprint', { max: 100 })
  const { plan, context } = await buildImport(env, actor, input)
  return applyReviewedImport(env, actor, plan, context, reviewed)
}

export async function applyReviewedImport(env: Bindings, actor: Actor, plan: ImportPlan, context: D1ImportContext, reviewed: string) {
  insist(plan.fingerprint === reviewed, 'reviewed_fingerprint_changed', 409)
  // A repeated apply of the same preview returns its job; after an undo, applying it again is a new job.
  const undone = (await one<{ n: number }>(env, "SELECT COUNT(*) AS n FROM ik_jobs WHERE destination = ? AND fingerprint = ? AND state IN ('undone', 'rolled_back')", billingDestination, reviewed))!.n
  const reviewedContext = { ...context, reviewedFingerprint: reviewed, ...(undone ? { operationKey: `${reviewed}:${undone}` } : {}) }
  const job = await createD1ImportJob(plan, reviewedContext)
  let result
  try { result = await applyD1ImportBatches(job.id, reviewedContext) }
  catch (error) {
    // A retained job cannot regain its earlier source custody after erasure.
    if (error instanceof Error && error.message === 'REVIEW_FINGERPRINT_MISMATCH') insist(false, 'reviewed_fingerprint_changed', 409)
    throw error
  }
  await commit(env, [], { actor: actorLabel(actor), action: 'import.apply', subject: job.id, detail: { kit: context.namespace, fingerprint: reviewed, counts: plan.counts } })
  return { job: job.id, state: result.state, ...unfinished(job.id, result.state) }
}

/** A large book lands over several requests; the answer says how to go on. */
const unfinished = (job: string, state: string) => state === 'applying' ? { next: { action: 'import.job', body: { job, action: 'resume' }, until: 'state is completed' } } : {}

/** Every imported entity that has since been edited or built on: undo is refused until each is reversed. */
export async function undoBlockers(env: Bindings, jobId: string) {
  const rows = await all(env, 'SELECT target_kind, target_id, record_json FROM ik_provenance WHERE job_id = ? AND reversed = 0', jobId)
  const customers = await readImportedCustomers(env.DB, rows.filter(row => row.target_kind === 'customer').map(row => row.target_id))
  const blockers: { kind: string; target: string; reason: string }[] = []
  for (const row of rows) {
    const recorded = JSON.parse(row.record_json)
    const current = row.target_kind === 'customer' ? customers.get(row.target_id) : await KINDS[row.target_kind].read(env.DB, row.target_id)
    if (!current) blockers.push({ kind: row.target_kind, target: row.target_id, reason: 'removed since import' })
    else if ('dependents' in current.value) blockers.push({ kind: row.target_kind, target: row.target_id, reason: `${current.value.dependents} later record(s) depend on it` })
    else if (current.revision !== recorded.appliedRevision || sha256(canonicalJson(current.value as Json)) !== recorded.valueHash) blockers.push({ kind: row.target_kind, target: row.target_id, reason: 'edited since import' })
  }
  return blockers
}

export async function importAction(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'records')
  const job = input.text('job', { max: 100 }), action = input.text('action', { max: 10 })
  const stored = await one(env, 'SELECT namespace, mapping_version, principal_id, state FROM ik_jobs WHERE id = ? AND destination = ?', job, billingDestination)
  insist(stored, 'import_job_not_found', 404)
  const source = knownImportSource(stored.namespace, stored.mapping_version)
  insist(source, 'import_job_not_found', 404)
  if (source.namespace === 'recurly') {
    insist(actor.role === 'owner' || actor.id === stored.principal_id, 'forbidden', 403)
    const context = importContext(env, actor, source)
    context.authorization.principalId = stored.principal_id
    insist(['resume', 'undo', 'rollback'].includes(action), 'invalid_action')
    if (action === 'rollback') insist(['queued', 'applying', 'failed', 'rolling_back', 'rolled_back'].includes(stored.state), 'invalid_import_state', 409)
    if (action !== 'resume' || ['undoing', 'rolling_back'].includes(stored.state)) {
      const blockers = await customerUndoBlockers(env.DB, job)
      insist(!blockers.length, 'undo_blocked', 409, { blockers })
    }
    try {
      const result = await (action === 'resume' ? resumeD1Import : action === 'rollback' ? rollbackD1Import : undoD1Import)(job, context)
      if (action !== 'resume' || ['undoing', 'rolling_back'].includes(stored.state)) {
        await commit(env, [], { actor: actorLabel(actor), action: action === 'rollback' || stored.state === 'rolling_back' ? 'import.rollback' : 'import.undo', subject: job, detail: { state: result.state } })
      }
      return { job, state: result.state }
    } catch (error) {
      if (error instanceof Error && /NATIVE_EDIT_CONFLICT|REVIEW_FINGERPRINT_MISMATCH|SOURCE_ID_CONTENT_CONFLICT|TARGET_REVISION_CONFLICT|IMPORT_ATOMIC_GUARD|(?:FOREIGN KEY|UNIQUE) constraint failed/.test(error.message)) {
        throw new NectarError('recurly_import_conflict', 409)
      }
      throw error
    }
  }
  insist(action === 'undo' || action === 'resume', 'invalid_action')
  if (action === 'undo') {
    const blockers = await undoBlockers(env, job)
    insist(!blockers.length, 'undo_blocked', 409, { blockers })
  }
  insist(stored.principal_id === actor.id, 'import_job_requires_original_operator', 403)
  const context = importContext(env, actor, source)
  if (action === 'resume') {
    const result = await resumeD1Import(job, context)
    await commit(env, [], { actor: actorLabel(actor), action: 'import.resume', subject: job, detail: { state: result.state } })
    return { ...result, ...unfinished(job, result.state) }
  }
  const result = await undoD1Import(job, context)
  await commit(env, [], { actor: actorLabel(actor), action: 'import.undo', subject: job, detail: { state: result.state } })
  return { job, state: result.state }
}

export async function importJobs(env: Bindings, actor: Actor) {
  requireMember(actor, 'records')
  const jobs = await all<{ id: string; at: number | null; detail: string | null; namespace: string; mapping_version: string; principal_id: string; state: string; total: number; checkpoint: number }>(env,
    `SELECT j.id, a.at, a.detail, j.namespace, j.mapping_version, j.principal_id, j.state, j.total, j.checkpoint
     FROM ik_jobs j LEFT JOIN nc_audit a ON a.seq=(SELECT MIN(seq) FROM nc_audit WHERE action IN ('import.apply', 'import.resume') AND subject=j.id)
     WHERE j.destination = ? AND (a.seq IS NOT NULL OR j.principal_id = ? OR j.namespace = 'recurly') ORDER BY a.at DESC, j.id`, billingDestination, actor.id)
  const result = []
  for (const job of jobs) {
    const source = knownImportSource(job.namespace, job.mapping_version)
    if (!source) continue
    const isRecurly = source.namespace === 'recurly'
    result.push({
      source: source === importSources.chargebeeShadow ? 'chargebee' : source.label, kit: source.namespace, id: job.id, appliedAt: job.at, state: job.state,
      counts: job.detail ? JSON.parse(job.detail).counts ?? null : null,
      effects: job.total,
      canManage: job.principal_id === actor.id || (isRecurly && actor.role === 'owner'),
      ...(isRecurly ? { processed: job.checkpoint } : {}),
      originalFiles: !isRecurly && actor.kind === 'member' && actor.role === 'owner' ? await importOriginalFiles(env, actor, job.id) : [],
      blockers: job.state === 'completed' ? await (isRecurly ? customerUndoBlockers(env.DB, job.id) : undoBlockers(env, job.id)) : [],
    })
  }
  return result
}
