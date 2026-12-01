import type { Bindings } from '../../auth.server'
import { createD1ImportJob, applyD1ImportBatches, resumeD1Import, undoD1Import, canonicalJson, sha256, type D1ImportContext, type Json } from '../../modules/import-kit/src/d1/index'
import { actorLabel, requireMember, requireOwner, type Actor } from '../actor'
import { all, commit, guard, insist, newId, now, one, parseJson, stmt, type Row } from '../core'
import { isDate, periodContaining } from '../dates'
import { importOriginalFiles } from '../import-originals'
import type { Input } from '../input'
import { requireFreshFactor } from '../mfa'
import { buildChargebeeImport } from './chargebee'
import { buildStripeImport } from './stripe'
import { KINDS, auditedNectarTargets } from './target'
import { MOVE_DESTINATION as destination, MOVE_SOURCES, isMoveSource, type MoveSource } from './sources'

/** Import authority is checked in SQL on every batch: an active session of the owner or a finance operator. */
function importContext(env: Bindings, actor: Actor, namespace: MoveSource): D1ImportContext {
  const predicate = () => ({ sql: `EXISTS(SELECT 1 FROM oa_sessions s JOIN oa_operators o ON o.id = s.operator_id WHERE s.id = ? AND s.revoked_at IS NULL AND s.expires_at > CAST(strftime('%s','now') AS INTEGER) * 1000 AND o.version = s.operator_version AND o.status = 'active'
    AND EXISTS(SELECT 1 FROM nc_members m WHERE m.id = ? AND lower(o.email) = m.email AND m.status = 'active' AND (o.role = 'owner' OR m.role = 'finance')))`, params: [actor.sessionId, actor.id] })
  return { destination, namespace, mappingVersion: MOVE_SOURCES[namespace], storage: { database: env.DB as never, targets: auditedNectarTargets(actorLabel(actor)) }, authorization: { principalId: actor.id, predicate }, batchSize: 25 }
}

async function build(env: Bindings, actor: Actor, input: Input) {
  const namespace = input.has('source') ? input.text('source', { max: 20 }) : 'stripe'
  insist(isMoveSource(namespace), 'invalid_import_source')
  const context = importContext(env, actor, namespace)
  const result = namespace === 'chargebee' ? await buildChargebeeImport(env, input, context) : await buildStripeImport(env, input, context)
  return { ...result, context }
}

export async function previewImport(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'records')
  return (await build(env, actor, input)).preview
}

export async function applyImport(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'records')
  const reviewed = input.text('fingerprint', { max: 100 })
  const { plan, context } = await build(env, actor, input)
  insist(plan.fingerprint === reviewed, 'reviewed_fingerprint_changed', 409)
  // A repeated apply of the same preview returns its job; after an undo, applying it again is a new job.
  const undone = (await one<{ n: number }>(env, "SELECT COUNT(*) AS n FROM ik_jobs WHERE destination = ? AND fingerprint = ? AND state IN ('undone', 'rolled_back')", destination, reviewed))!.n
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
  const blockers: { kind: string; target: string; reason: string }[] = []
  for (const row of rows) {
    const recorded = JSON.parse(row.record_json)
    const current = await KINDS[row.target_kind].read(env.DB as never, row.target_id)
    if (!current) blockers.push({ kind: row.target_kind, target: row.target_id, reason: 'removed since import' })
    else if ('dependents' in current.value) blockers.push({ kind: row.target_kind, target: row.target_id, reason: `${current.value.dependents} later record(s) depend on it` })
    else if (current.revision !== recorded.appliedRevision || sha256(canonicalJson(current.value as Json)) !== recorded.valueHash) blockers.push({ kind: row.target_kind, target: row.target_id, reason: 'edited since import' })
  }
  return blockers
}

export async function importAction(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'records')
  const job = input.text('job', { max: 100 }), action = input.text('action', { max: 10 })
  const saved = await one(env, 'SELECT namespace, mapping_version FROM ik_jobs WHERE id = ? AND destination = ?', job, destination)
  insist(saved && isMoveSource(saved.namespace, saved.mapping_version), 'import_job_not_found', 404)
  const context = importContext(env, actor, saved.namespace)
  if (action === 'resume') return await resumeD1Import(job, context)
  insist(action === 'undo', 'invalid_action')
  const blockers = await undoBlockers(env, job)
  insist(!blockers.length, 'undo_blocked', 409, { blockers })
  const result = await undoD1Import(job, context)
  await commit(env, [], { actor: actorLabel(actor), action: 'import.undo', subject: job, detail: { state: result.state } })
  return { job, state: result.state }
}

export async function importJobs(env: Bindings, actor: Actor) {
  requireMember(actor, 'records')
  const jobs = await all<{ id: string; namespace: MoveSource; at: number; detail: string; state: string; total: number }>(env,
    `SELECT j.id, j.namespace, a.at, a.detail, j.state, j.total FROM ik_jobs j JOIN nc_audit a ON a.seq=(SELECT MIN(seq) FROM nc_audit WHERE action='import.apply' AND subject=j.id)
     WHERE a.action = 'import.apply' AND j.destination = ? AND ((j.namespace = 'stripe' AND j.mapping_version = ?) OR (j.namespace = 'chargebee' AND j.mapping_version = ?)) ORDER BY a.at DESC`, destination, MOVE_SOURCES.stripe, MOVE_SOURCES.chargebee)
  const result = []
  for (const job of jobs) result.push({ originalFiles:actor.kind==='member'&&actor.role==='owner'?await importOriginalFiles(env,actor,job.id):[],id: job.id, source: job.namespace, appliedAt: job.at, state: job.state, counts: JSON.parse(job.detail).counts, effects: job.total, blockers: job.state === 'completed' ? await undoBlockers(env, job.id) : [] })
  return result
}

/** Moved-in subscriptions still in shadow, with the last period Stripe billed and the first period Nectar may bill. */
export async function shadowSubscriptions(env: Bindings, actor: Actor) {
  requireMember(actor, 'read')
  const subs = await all(env, "SELECT s.id, s.anchor_day, s.start_date, s.provider_ref, s.created_by, c.name AS customer_name FROM nc_subscriptions s JOIN nc_customers c ON c.id = s.customer_id WHERE s.billing_mode = 'shadow' ORDER BY c.name")
  const result: Row[] = []
  for (const sub of subs) {
    const lines = (await all(env, "SELECT lines_json FROM nc_incumbent_invoices WHERE document_kind='invoice' AND subscription_id = ?", sub.id)).flatMap(row => parseJson<Row[]>(row.lines_json, []))
    const lastBilled = lines.map(line => line.period_start).filter(isDate).sort().pop() ?? null
    const earliest = lastBilled ? periodContaining(sub.anchor_day, lastBilled).end : periodContaining(sub.anchor_day, sub.start_date).start
    const reconciled = (await all(env, "SELECT comparison_json FROM nc_invoices WHERE subscription_id = ? AND status = 'shadow'", sub.id)).some(row => parseJson<Row>(row.comparison_json, {}).incumbent?.reconciled === true)
    const { created_by, ...subscription } = sub
    const source = created_by === 'import:chargebee' ? 'chargebee' : 'stripe'
    result.push({ ...subscription, source, lastBilledPeriodStart: lastBilled, earliestCutover: earliest, reconciled })
  }
  return result
}

/** The owner adopts a shadow subscription: Nectar bills from the cutover period on, never a period Stripe already billed. */
export async function adopt(env: Bindings, actor: Actor, input: Input) {
  requireOwner(actor)
  await requireFreshFactor(env, actor)
  const sub = (await shadowSubscriptions(env, actor)).find(row => row.id === input.text('subscription', { max: 100 }))
  insist(sub, 'subscription_not_in_shadow', 404)
  insist(sub.source === 'stripe', 'chargebee_shadow_only', 409)
  const cutover = input.text('cutover_start', { max: 10 })
  insist(isDate(cutover) && Number(cutover.slice(8)) === sub.anchor_day, 'cutover_must_start_a_period')
  insist(cutover >= sub.earliestCutover, 'cutover_overlaps_previous_biller', 409, { earliest: sub.earliestCutover })
  insist(sub.reconciled || input.flag('acknowledge_unreconciled'), 'shadow_not_reconciled', 409)
  const current = await one(env, 'SELECT revision FROM nc_subscriptions WHERE id = ?', sub.id)
  await commit(env, [
    guard(env, 'stale', "EXISTS(SELECT 1 FROM nc_subscriptions WHERE id = ? AND billing_mode = 'shadow' AND revision = ?)", sub.id, current!.revision),
    stmt(env, "UPDATE nc_subscriptions SET billing_mode = 'live', cutover_start = ?, revision = ?, updated_at = ? WHERE id = ?", cutover, newId(), now(), sub.id),
  ], { actor: actorLabel(actor), action: 'subscription.adopt', subject: sub.id, detail: { cutover, lastBilledByStripe: sub.lastBilledPeriodStart, reconciled: sub.reconciled } })
  return { id: sub.id, cutover }
}
