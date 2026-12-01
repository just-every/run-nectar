import type { Bindings } from '../../auth.server'
import { applyD1ImportBatches, canonicalJson, createD1ImportJob, resumeD1Import, sha256, undoD1Import, type Json } from '../../modules/import-kit/src/d1/index'
import { actorLabel, requireMember, type Actor } from '../actor'
import { all, commit, insist, one } from '../core'
import { importOriginalFiles } from '../import-originals'
import type { Input } from '../input'
import { buildChargebeeImport } from './chargebee'
import { billingDestination, importContext, knownImportSource } from './import-context'
import { buildStripeImport } from './stripe'
import { KINDS, readImportedCustomers } from './target'

export interface Preview {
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

export function importSourceName(input: Input) {
  const source = input.text('source', { optional: true })
  insist(!source || source === 'stripe' || source === 'chargebee', 'unknown_import_source')
  return source || 'stripe'
}

function buildImport(env: Bindings, actor: Actor, input: Input) {
  return importSourceName(input) === 'chargebee' ? buildChargebeeImport(env, actor, input) : buildStripeImport(env, actor, input)
}

export async function previewImport(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'records')
  return (await buildImport(env, actor, input)).preview
}

export async function applyImport(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'records')
  const reviewed = input.text('fingerprint', { max: 100 })
  const { plan, context } = await buildImport(env, actor, input)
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
  return { job: job.id, state: result.state }
}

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
  const stored = await one(env, 'SELECT namespace, mapping_version, principal_id FROM ik_jobs WHERE id = ? AND destination = ?', job, billingDestination)
  insist(stored, 'import_job_not_found', 404)
  const source = knownImportSource(stored.namespace, stored.mapping_version)
  insist(source, 'import_job_not_found', 404)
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
    return result
  }
  const result = await undoD1Import(job, context)
  await commit(env, [], { actor: actorLabel(actor), action: 'import.undo', subject: job, detail: { state: result.state } })
  return { job, state: result.state }
}

export async function importJobs(env: Bindings, actor: Actor) {
  requireMember(actor, 'records')
  const jobs = await all<{ id: string; at: number | null; detail: string | null; namespace: string; mapping_version: string; principal_id: string; state: string; total: number }>(env,
    `SELECT j.id, a.at, a.detail, j.namespace, j.mapping_version, j.principal_id, j.state, j.total
     FROM ik_jobs j LEFT JOIN nc_audit a ON a.seq=(SELECT MIN(seq) FROM nc_audit WHERE action IN ('import.apply', 'import.resume') AND subject=j.id)
     WHERE j.destination = ? AND (a.seq IS NOT NULL OR j.principal_id = ?) ORDER BY a.at DESC, j.id`, billingDestination, actor.id)
  const result = []
  for (const job of jobs) {
    const source = knownImportSource(job.namespace, job.mapping_version)
    if (!source) continue
    result.push({
      source: source.label, id: job.id, appliedAt: job.at, state: job.state,
      counts: job.detail ? JSON.parse(job.detail).counts ?? null : null,
      effects: job.total,
      canManage: job.principal_id === actor.id,
      originalFiles: actor.kind === 'member' && actor.role === 'owner' ? await importOriginalFiles(env, actor, job.id) : [],
      blockers: job.state === 'completed' ? await undoBlockers(env, job.id) : [],
    })
  }
  return result
}
