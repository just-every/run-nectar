import type { Bindings } from '../../auth.server'
import { applyD1ImportBatches, convertD1ReversalPolicy, createD1ImportJob, D1ReversalPolicyConversionError, previewD1PreservedUndo, resumeD1Import, rollbackD1Import, undoD1Import, type D1ImportContext, type ImportPlan, type Json } from '../../modules/import-kit/src/d1/index'
import { actorLabel, requireMember, type Actor } from '../actor'
import { all, commit, guard, insist, NectarError, one } from '../core'
import { importOriginalFiles } from '../import-originals'
import type { Input } from '../input'
import { buildChargebeeImport } from './chargebee'
import { CHARGEBEE_CUSTOMERS_FIELD } from './chargebee-csv'
import { buildChargebeeShadowImport } from './chargebee-shadow'
import { billingDestination, importContext, importSources, knownImportSource, startsUnchanged } from './import-context'
import { buildPaddleImport } from './paddle'
import { isMoveSource, type MoveSource } from './sources'
import { buildStripeImport } from './stripe'
import { applyingCustomers, recurlyCreation, recurlyReview, reviewedCustomers } from './recurly-reversal'
import { customerUndoBlockers } from './target'
import { undoBlockers, undoFinish, usedElsewhere, type UndoBlocker, type UndoFinish } from './undo-blockers'
import { privacyGeneration, withoutRemoved } from './undo-keeping'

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
  const recurly = context.namespace === 'recurly'
  const job = await createD1ImportJob(plan, recurly ? await recurlyCreation(env, reviewedContext) : reviewedContext)
  let result
  try { result = await applyD1ImportBatches(job.id, recurly ? applyingCustomers(reviewedContext, job.id) : reviewedContext) }
  catch (error) {
    // A retained job cannot regain its earlier source custody after erasure.
    if (error instanceof Error && error.message === 'REVIEW_FINGERPRINT_MISMATCH') insist(false, 'reviewed_fingerprint_changed', 409)
    throw error
  }
  await commit(env, [], { actor: actorLabel(actor), action: 'import.apply', subject: job.id, detail: { kit: context.namespace, fingerprint: reviewed, counts: plan.counts } })
  return { job: job.id, state: result.state, ...unfinished(job.id, result.state) }
}

/** A large book lands, and is taken back, over several requests; the answer says how to go on. */
const unfinished = (job: string, state: string) => {
  const until = state === 'queued' || state === 'applying' ? 'completed' : state === 'undoing' ? 'undone' : state === 'rolling_back' ? 'rolled_back' : null
  return until ? { next: { action: 'import.job', body: { job, action: 'resume' }, until: `state is ${until}` } } : {}
}

type StoredJob = { namespace: string; mapping_version: string; principal_id: string; state: string; reversal_policy: string; reversal_conversion_hash: string | null }
const reportsCustomers = (job: Pick<StoredJob, 'namespace' | 'reversal_policy' | 'reversal_conversion_hash'>) =>
  job.namespace === 'recurly' && job.reversal_policy === 'preserve-conflicts' && !job.reversal_conversion_hash
const TAKING_BACK = ['undoing', 'rolling_back']

/** What keeps this move from being taken back. Moved customers from Recurly have a wording of their own. */
async function blockersOf(env: Bindings, job: string, recurly: boolean): Promise<UndoBlocker[]> {
  if (!recurly) return (await undoBlockers(env, [job])).get(job)!
  const changed = await customerUndoBlockers(env.DB, job)
  return changed.length ? changed : (await usedElsewhere(env, [job])).get(job)!
}

/** Refuses before anything is removed. An undo that already began also says how it can end. */
async function refuseBlocked(env: Bindings, job: string, recurly: boolean) {
  const blockers = await blockersOf(env, job, recurly)
  if (!blockers.length) return
  const { state } = (await one<{ state: string }>(env, 'SELECT state FROM ik_jobs WHERE id = ?', job))!
  const finish = state === 'undoing' ? await undoFinish(env, job) : null
  throw new NectarError('undo_blocked', 409, { blockers, ...(state === 'rolling_back' ? { job, state } : {}), ...(finish ? { finish, next: finishNext(job, finish) } : {}) })
}
const finishNext = (job: string, finish: UndoFinish, rollback = false) => ({ action: 'import.job', body: { job, action: 'finish', fingerprint: finish.fingerprint }, until: rollback ? 'state is rolled_back' : 'state is undone' })

const keptRecords = async (env: Bindings, job: string) => (await one<{ n: number }>(env, 'SELECT COUNT(*) AS n FROM ik_provenance WHERE job_id = ? AND reversed = 0', job))!.n

/** Takes a move back, or goes on doing so. Something can change between the answer that nothing uses the records and their
 * removal; the kit then removes nothing in that step, and the person is told what changed. */
async function takeBack<T extends { state: string }>(env: Bindings, job: string, recurly: boolean, keeping: boolean, run: () => Promise<T>) {
  try {
    const result = await run(), kept = result.state === 'undone' || result.state === 'rolled_back' ? await keptRecords(env, job) : 0
    return { result, kept: kept ? { kept } : {} }
  } catch (error) {
    if (error instanceof D1ReversalPolicyConversionError) throw new NectarError('undo_changed', 409, { job, reason: error.reason })
    if (!(error instanceof Error && /NATIVE_EDIT_CONFLICT|IMPORT_ATOMIC_GUARD|FOREIGN KEY constraint failed/.test(error.message))) throw error
    if (!keeping) await refuseBlocked(env, job, recurly)
    throw new NectarError('undo_changed', 409, { job })
  }
}

/** Ends an undo that stopped half-way: a person has read what goes and what stays, and names exactly that. */
async function finishUndo(env: Bindings, actor: Actor, job: string, stored: StoredJob, reviewed: string, context: D1ImportContext) {
  insist(stored.state === 'undoing' && stored.reversal_policy === 'strict', 'invalid_import_state', 409)
  const finish = await undoFinish(env, job)
  insist(finish, 'undo_changed', 409, { job, ...unfinished(job, stored.state) })
  insist(finish.fingerprint === reviewed, 'undo_changed', 409, { job, finish, next: finishNext(job, finish) })
  const keeping = { ...context, maxBatches: 1, storage: { ...context.storage, targets: await withoutRemoved(env, context.storage.targets, job) } }
  const { result, kept } = await takeBack(env, job, stored.namespace === 'recurly', true, async () => {
    // The decision is on record before anything follows from it, because the conversion cannot be taken back. An audit entry
    // moves the generation on, so the kit looks after it, and has to keep exactly the records that were reviewed.
    await commit(env, [], { actor: actorLabel(actor), action: 'import.undo.keep', subject: job, detail: { fingerprint: reviewed, remove: finish.remove, keep: finish.keep.map(({ kind, target }) => ({ kind, target })) } })
    const preview = await previewD1PreservedUndo(job, keeping)
    const stays = new Set(preview.dispositions.filter(record => record.disposition === 'retained').map(record => `${record.targetKind}|${record.targetId}`))
    insist(stays.size === finish.keep.length && finish.keep.every(record => stays.has(`${record.kind}|${record.target}`)), 'undo_changed', 409, { job })
    await convertD1ReversalPolicy(job, keeping, { to: 'preserve-conflicts', reviewedFingerprint: preview.reviewedFingerprint })
    return undoD1Import(job, keeping)
  })
  await commit(env, [], { actor: actorLabel(actor), action: 'import.undo', subject: job, detail: { state: result.state, ...kept } })
  return { job, state: result.state, ...kept, ...unfinished(job, result.state) }
}

export async function importAction(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'records')
  const job = input.text('job', { max: 100 }), action = input.text('action', { max: 10 })
  const reviewed = action === 'finish' ? input.text('fingerprint', { max: 100 }) : ''
  const stored = await one<StoredJob>(env, 'SELECT namespace, mapping_version, principal_id, state, reversal_policy, reversal_conversion_hash FROM ik_jobs WHERE id = ? AND destination = ?', job, billingDestination)
  insist(stored, 'import_job_not_found', 404)
  const source = knownImportSource(stored.namespace, stored.mapping_version)
  insist(source, 'import_job_not_found', 404)
  const recurly = source.namespace === 'recurly', keeping = stored.reversal_policy === 'preserve-conflicts'
  const reporting = reportsCustomers(stored), reversing = TAKING_BACK.includes(stored.state)
  const terminal = stored.state === 'rolled_back' || stored.state === 'undone'
  const back = action === 'undo' || action === 'rollback' || action === 'resume' && (reversing || reporting && terminal)
  insist(['resume', 'undo', 'finish', ...(recurly ? ['rollback'] : [])].includes(action), 'invalid_action')
  if (recurly) insist(actor.role === 'owner' || actor.id === stored.principal_id, 'forbidden', 403)
  if (action === 'rollback') insist(['queued', 'applying', 'failed', 'rolling_back', 'rolled_back'].includes(stored.state), 'invalid_import_state', 409)
  const rollback = action === 'rollback' || stored.state === 'rolling_back' || stored.state === 'rolled_back'
  if (recurly && action === 'undo') insist(['completed', 'undoing', 'undone'].includes(stored.state), 'invalid_import_state', 409)
  const generation = back || (action === 'finish' && reporting) ? await privacyGeneration(env) : 0
  // Preselecting the reporting policy must not let a blocked move start reversing.
  if (back && (!keeping || reporting && !reversing && !terminal)) await refuseBlocked(env, job, recurly)
  insist(recurly || stored.principal_id === actor.id, 'import_job_requires_original_operator', 403)
  const context = importContext(env, actor, source)
  context.authorization.principalId = stored.principal_id
  if (action === 'finish') insist(input.flag('confirm'), 'confirmation_required')
  if (action === 'finish' && !reporting) return finishUndo(env, actor, job, stored, reviewed, context)
  let step = back ? { ...startsUnchanged(context, job, generation), ...(keeping ? { maxBatches: 1 } : {}) } : context
  if (reporting && !back && action === 'resume') step = applyingCustomers(context, job)
  if (reporting && (back || action === 'finish')) {
    const finish = reversing ? await recurlyReview(env, job) : null
    const detail = finish ? { finish, next: finishNext(job, finish, rollback) } : unfinished(job, stored.state)
    if (action === 'finish') {
      insist(reversing, 'invalid_import_state', 409)
      insist(finish && finish.fingerprint === reviewed, 'undo_changed', 409, { job, ...detail })
      const allowed = context.authorization.predicate(rollback ? 'rollback' : 'undo', context.destination)
      await commit(env, [
        guard(env, 'forbidden', allowed.sql, ...(allowed.params ?? [])),
        guard(env, 'undo_changed', '(SELECT value FROM nc_privacy_generation WHERE id = 1) = ?', generation),
      ], { actor: actorLabel(actor), action: rollback ? 'import.rollback.keep' : 'import.undo.keep', subject: job,
        detail: { fingerprint: reviewed, remove: finish.remove, keep: finish.keep.map(({ kind, target }) => ({ kind, target })) } })
    } else if (finish) throw new NectarError('undo_blocked', 409, { blockers: finish.keep, ...detail })
    step = reviewedCustomers(step, job, finish ?? undefined, generation)
  }
  const run = () => (action === 'resume' ? resumeD1Import : rollback ? rollbackD1Import : undoD1Import)(job, step)
  if (recurly) {
    try {
      const { result, kept } = back || action === 'finish' ? await takeBack(env, job, recurly, keeping, run) : { result: await run(), kept: {} }
      if (back || action === 'finish') await commit(env, [], { actor: actorLabel(actor), action: rollback ? 'import.rollback' : 'import.undo', subject: job, detail: { state: result.state, ...kept } })
      return { job, state: result.state, ...kept, ...unfinished(job, result.state) }
    } catch (error) {
      if (error instanceof Error && /NATIVE_EDIT_CONFLICT|REVIEW_FINGERPRINT_MISMATCH|SOURCE_ID_CONTENT_CONFLICT|TARGET_REVISION_CONFLICT|IMPORT_ATOMIC_GUARD|(?:FOREIGN KEY|UNIQUE) constraint failed/.test(error.message)) {
        throw new NectarError('recurly_import_conflict', 409)
      }
      throw error
    }
  }
  const { result, kept } = back ? await takeBack(env, job, recurly, keeping, run) : { result: await run(), kept: {} }
  await commit(env, [], { actor: actorLabel(actor), action: action === 'resume' ? 'import.resume' : 'import.undo', subject: job, detail: { state: result.state, ...kept } })
  return { ...(action === 'resume' ? result : { job, state: result.state }), ...kept, ...unfinished(job, result.state) }
}

export async function importJobs(env: Bindings, actor: Actor) {
  requireMember(actor, 'records')
  const jobs = await all<StoredJob & { id: string; at: number | null; detail: string | null; total: number; checkpoint: number; kept: number }>(env,
    `SELECT j.id, a.at, a.detail, j.namespace, j.mapping_version, j.principal_id, j.state, j.total, j.checkpoint, j.reversal_policy, j.reversal_conversion_hash,
       CASE WHEN j.state IN ('undone', 'rolled_back') THEN (SELECT COUNT(*) FROM ik_provenance p WHERE p.job_id = j.id AND p.reversed = 0) ELSE 0 END AS kept
     FROM ik_jobs j LEFT JOIN nc_audit a ON a.seq=(SELECT MIN(seq) FROM nc_audit WHERE action IN ('import.apply', 'import.resume') AND subject=j.id)
     WHERE j.destination = ? AND (a.seq IS NOT NULL OR j.principal_id = ? OR j.namespace = 'recurly') ORDER BY a.at DESC, j.id`, billingDestination, actor.id)
  const billing = jobs.filter(job => job.namespace !== 'recurly')
  // An undo that stopped half-way is asked the same question again before it may go on.
  const asked = (job: { state: string; reversal_policy: string }) => job.state === 'completed' || job.state === 'undoing' && job.reversal_policy === 'strict'
  const blockers = await undoBlockers(env, billing.filter(asked).map(job => job.id))
  const files = actor.kind === 'member' && actor.role === 'owner' ? await importOriginalFiles(env, actor, billing.map(job => job.id)) : null
  const result = []
  for (const job of jobs) {
    const source = knownImportSource(job.namespace, job.mapping_version)
    if (!source) continue
    const isRecurly = source.namespace === 'recurly'
    let finish = TAKING_BACK.includes(job.state) && reportsCustomers(job) ? await recurlyReview(env, job.id) : null
    let found = finish?.keep ?? []
    if (asked(job) || isRecurly && job.state === 'rolling_back' && job.reversal_policy === 'strict') {
      found = isRecurly ? await blockersOf(env, job.id, true) : blockers.get(job.id)!
      if (job.state === 'undoing' && found.length) finish = await undoFinish(env, job.id)
    }
    result.push({
      source: source === importSources.chargebeeShadow ? 'chargebee' : source.label, kit: source.namespace, id: job.id, appliedAt: job.at, state: job.state,
      counts: job.detail ? JSON.parse(job.detail).counts ?? null : null,
      effects: job.total,
      canManage: job.principal_id === actor.id || (isRecurly && actor.role === 'owner'),
      ...(isRecurly ? { processed: job.checkpoint } : {}),
      originalFiles: files?.get(job.id) ?? [],
      blockers: found,
      ...(finish ? { finish } : {}), ...(job.kept ? { kept: job.kept } : {}),
    })
  }
  return result
}
