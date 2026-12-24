import type { Bindings } from '../../auth.server'
import { canonicalJson, sha256, type D1ImportContext, type D1PreservedUndoAdapter } from '../../modules/import-kit/src/d1/index'
import { all, insist, one } from '../core'
import { customerUndoBlockers } from './target'
import { usedElsewhere, type UndoFinish } from './undo-blockers'
import { privacyGeneration, sameGeneration } from './undo-keeping'

/** The kit binds the reversal policy at creation. Never switch a previous move on replay. */
export async function recurlyCreation(env: Bindings, context: D1ImportContext) {
  const prior = await one(env, 'SELECT id FROM ik_jobs WHERE destination = ? AND principal_id = ? AND operation_key = ?',
    context.destination, context.authorization.principalId, context.operationKey ?? context.reviewedFingerprint)
  return prior ? context : { ...context, reversalPolicy: 'preserve-conflicts' as const }
}

/**
 * Apply admits only the new customers in this batch. The kit just read their before-images and
 * checks each one again with targets.matches. A reference to an earlier batch belongs to that
 * batch, so it must not be offered as a dependency of a customer about to be created.
 */
export function applyingCustomers(context: D1ImportContext, job: string): D1ImportContext {
  const preparePreservedUndo: D1PreservedUndoAdapter['preparePreservedUndo'] = async (_db, _destination, effects) => ({
    observations: effects.map(({ provenance }) => {
      insist(provenance.jobId === job && provenance.targetKind === 'customer' && !provenance.before, 'recurly_customer_changed', 409)
      return { effectId: provenance.id, current: provenance.before ?? null, entity: { table: 'nc_customers', recordId: provenance.targetId } }
    }),
    dependencies: [],
    guards: [{ sql: "EXISTS(SELECT 1 FROM ik_jobs WHERE id = ? AND state IN ('queued', 'applying', 'failed'))", params: [job] }],
  })
  return { ...context, storage: { ...context.storage, targets: { ...context.storage.targets, preparePreservedUndo } } }
}

// The kit records retained customers first, in reverse import order. Only ask for the
// decisions this transaction can publish. The next batch gets its own review if needed.
const CUSTOMER_BATCH = 250
interface CustomerReview extends UndoFinish { more?: number }

/** A Recurly move owns only independent customers. Decisions already in the kit's report are final.
 * Ask about every remaining customer, including references outside the customer record. */
export async function recurlyReview(env: Bindings, job: string): Promise<CustomerReview | null> {
  const generation = await privacyGeneration(env)
  const changed = await customerUndoBlockers(env.DB, job)
  const uses = (await usedElsewhere(env, [job])).get(job)!
  const reasons = new Map([...uses, ...changed].map(row => [row.target, row]))
  if (!reasons.size) return null
  const pending = await all<{ target: string; effect: string }>(env, `SELECT p.target_id AS target, p.id AS effect
    FROM ik_provenance p WHERE p.job_id = ? AND p.reversed = 0 AND NOT EXISTS
    (SELECT 1 FROM ik_d1_reversal_reports r WHERE r.job_id = p.job_id AND r.effect_id = p.id) ORDER BY p.ordinal DESC`, job)
  const keep = pending.flatMap(({ target }) => reasons.get(target) ?? [])
  if (!keep.length) return null
  const count = pending.length - keep.length
  const remove: Record<string, number> = count ? { customer: count } : {}
  const stored = await one(env, 'SELECT state, fence, fingerprint FROM ik_jobs WHERE id = ?', job)
  insist(stored, 'import_job_not_found', 404)
  const fingerprint = sha256(canonicalJson([job, stored.state, stored.fence, stored.fingerprint, generation, pending, keep]))
  return { fingerprint, remove, keep: keep.slice(0, CUSTOMER_BATCH), ...(keep.length > CUSTOMER_BATCH ? { more: keep.length - CUSTOMER_BATCH } : {}) }
}

/** Preselecting the kit's reporting policy gives no permission to retain a new conflict.
 * Check the whole pending set again in each guarded batch, including after an interruption. */
export function reviewedCustomers(context: D1ImportContext, job: string, review: CustomerReview | undefined, generation: number) {
  const targets = context.storage.targets, prepare = targets.preparePreservedUndo!
  const checked: D1PreservedUndoAdapter['preparePreservedUndo'] = async (db, destination, effects) => {
    const snapshot = await prepare(db, destination, effects)
    const observed = new Map(snapshot.observations.map(row => [row.effectId, row.current]))
    const used = new Set(snapshot.dependencies.map(edge => edge.requiredEffectId))
    const pending = effects.filter(effect => !effect.retained)
    const stays = pending.filter(({ provenance, expected }) =>
      used.has(provenance.id) || canonicalJson(observed.get(provenance.id)) !== canonicalJson(expected)
    ).map(effect => effect.expected.targetId)
    const approved = review?.keep ?? []
    insist(stays.length === approved.length + (review?.more ?? 0) && approved.every((row, i) => stays[i] === row.target)
      && (!review || pending.length - stays.length === (review.remove.customer ?? 0)), 'undo_changed', 409, { job })
    // Only the approval audit may have advanced the generation since the review.
    snapshot.guards.push(sameGeneration(generation + (review ? 1 : 0)))
    return snapshot
  }
  return { ...context, batchSize: CUSTOMER_BATCH, maxBatches: 1, storage: { ...context.storage, targets: { ...targets, preparePreservedUndo: checked } } }
}
