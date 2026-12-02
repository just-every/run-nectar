import type { Bindings } from '../../auth.server'
import { applyD1ImportBatches, canonicalJson, createD1ImportJob, resumeD1Import, rollbackD1Import, sha256, undoD1Import, type D1ImportContext, type ImportPlan, type Json } from '../../modules/import-kit/src/d1/index'
import { actorLabel, requireMember, requireOwner, type Actor } from '../actor'
import { all, commit, guard, insist, NectarError, newId, now, one, parseJson, stmt, type Row } from '../core'
import { isDate, periodContaining } from '../dates'
import { requireFreshFactor } from '../mfa'
import { importOriginalFiles } from '../import-originals'
import type { Input } from '../input'
import { buildChargebeeImport } from './chargebee'
import { CHARGEBEE_CUSTOMERS_FIELD } from './chargebee-csv'
import { buildChargebeeShadowImport } from './chargebee-shadow'
import { billingDestination, importContext, importSources, knownImportSource } from './import-context'
import { buildStripeImport } from './stripe'
import { customerUndoBlockers, KINDS, readImportedCustomers } from './target'

export interface Preview {
  source?: 'stripe' | 'chargebee'
  mapped?: { location: string; targets: string[]; existing: boolean }[]
  fingerprint: string
  counts: Json
  receipt?: { file: string; input: number; carried: number; notCarried: number }[]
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

async function buildImport(env: Bindings, actor: Actor, input: Input) {
  const source = importSourceName(input)
  if (source === 'chargebee' && !input.has('site') && (input.has(CHARGEBEE_CUSTOMERS_FIELD) || input.has(`${CHARGEBEE_CUSTOMERS_FIELD}_b64`))) {
    return buildChargebeeImport(env, actor, input)
  }
  const staff = source === 'chargebee' && (input.has('staff') || input.has('staff_b64'))
  if (staff) {
    requireOwner(actor)
    await requireFreshFactor(env, actor)
  }
  const context = importContext(env, actor, source === 'chargebee' ? importSources.chargebeeShadow : importSources.stripe, staff)
  const result = source === 'chargebee'
    ? await buildChargebeeShadowImport(env, input, context)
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
  await stmt(env, `INSERT INTO nc_audit (at, actor, action, subject, detail)
    SELECT ?, ?, 'import.apply', ?, ? WHERE NOT EXISTS (
      SELECT 1 FROM nc_audit WHERE action = 'import.apply' AND subject = ?
    )`, now(), actorLabel(actor), job.id, JSON.stringify({ kit: context.namespace, fingerprint: reviewed, counts: plan.counts }), job.id).run()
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
  const staff = source === importSources.chargebeeShadow && !!await one(env, "SELECT 1 FROM ik_originals WHERE job_id=? AND name GLOB 'dashboard/*/staff/*'", job)
  if (staff) {
    requireOwner(actor)
    await requireFreshFactor(env, actor)
  }
  insist(action === 'undo' || action === 'resume', 'invalid_action')
  if (action === 'undo') {
    const blockers = await undoBlockers(env, job)
    insist(!blockers.length, 'undo_blocked', 409, { blockers })
  }
  insist(stored.principal_id === actor.id, 'import_job_requires_original_operator', 403)
  const context = importContext(env, actor, source, staff)
  if (action === 'resume') {
    const result = await resumeD1Import(job, context)
    // A client can retry the last continuation after losing its response.
    // Keep one audit per resulting job revision, including recovery of an unaudited job.
    await stmt(env, `INSERT INTO nc_audit (at, actor, action, subject, detail)
      SELECT ?, ?, 'import.resume', ?, ? WHERE NOT EXISTS (
        SELECT 1 FROM nc_audit WHERE subject=? AND (
          (action='import.resume' AND json_extract(detail,'$.fence')=?) OR
          (?='completed' AND action IN ('import.apply','import.resume'))
        )
      )`, now(), actorLabel(actor), job, JSON.stringify({ state: result.state, fence: result.fence }),
    job, result.fence, stored.state).run()
    return result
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

/** Moved-in subscriptions still in shadow, with the last billed period and first available cutover. */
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
