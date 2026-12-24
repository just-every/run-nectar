// Review a staged charge without posting an offset, changing the approved
// replay or pretending an unissued adjustment reached an invoice.
import type { Bindings } from '../auth.server'
import { actorLabel, requireMember, type Actor } from './actor'
import { all, commit, fingerprint, guard, insist, one, parseJson, stmt, type Row } from './core'
import type { Input } from './input'
import { requireFreshFactor } from './mfa'
import { rate, type Line, type RatingInput } from './rating'
import { RE_ADDED_VOIDS } from './staged-usage'

interface VoidedAddition { event: string; correction: string }

function matches(plan: Row, actual: Row) {
  return plan.subtotalCents === actual.subtotalCents && plan.taxCents === actual.taxCents && plan.totalCents === actual.totalCents
}

// Only retire an isolated, exactly reproducible re-add. In particular, an
// older intervening correction might already have credited the staged amount.
// Every subsequent comparison must start at the void-free value.
async function retirementBasis(env: Bindings, row: Row, line: Line, voids: VoidedAddition[]) {
  const payload = parseJson<Row>(row.payload_json, {}), plan = parseJson<Row>(row.plan_json, {})
  const saved = parseJson<RatingInput>(row.input_json, null as never)
  const period = plan.periods.find((p: Row) => p.invoice === row.original_invoice_id)
  if (voids.length !== 1 || payload.add_event_ids.length !== 1 || payload.void_event_ids.length ||
      row.adjustments !== 1 || plan.creditCents || plan.prepaid || !period || !matches(plan.delta, period) ||
      row.target_invoice_id && !['draft', 'approved'].includes(row.target_status) ||
      line.kind !== 'usage_correction' || line.evidence.correction !== row.correction_id ||
      line.evidence.originalInvoice !== period.invoice || line.evidence.replayFingerprint !== period.fingerprint ||
      line.amountCents <= 0 || row.tax_cents < 0 || line.amountCents !== period.subtotalCents || row.tax_cents !== period.taxCents) return null
  const events = saved.events.filter(event => event.eventId !== voids[0].event)
  if (events.length + 1 !== saved.events.length || !matches(period.after, rate(saved)) ||
      !matches(period.before, rate({ ...saved, events })) ||
      period.after.subtotalCents - period.before.subtotalCents !== line.amountCents ||
      period.after.taxCents - period.before.taxCents !== row.tax_cents) return null

  const later = await all(env, `SELECT c.basis, p.value AS period FROM nc_usage_replays r
    JOIN nc_usage_corrections c ON c.id=r.correction_id JOIN json_each(c.plan_json,'$.periods') p
    WHERE r.invoice_id=? AND r.id>? AND json_extract(p.value,'$.invoice')=r.invoice_id ORDER BY r.id`,
  period.invoice, row.replay)
  let expected = period.before
  for (const entry of later) {
    const next = parseJson<Row>(entry.period, {})
    if (!matches(next.before, expected)) return null
    expected = next.after
  }
  return fingerprint({ id: row.id, correction: row.basis, line, tax: row.tax_cents, voids,
    target: row.target_invoice_id, status: row.target_status, later: later.map(entry => entry.basis) })
}

export async function stagedDebits(env: Bindings, subscription: string) {
  const rows = await all(env, `SELECT a.*, c.payload_json, c.plan_json, c.basis, r.id AS replay, r.input_json,
      i.number, target.status AS target_status, retired.at AS retired_at,
      (SELECT count(*) FROM nc_usage_adjustments other WHERE other.correction_id=a.correction_id) AS adjustments,
      (SELECT json_group_array(json_object('event',event_id,'correction',correction_id))
         FROM (${RE_ADDED_VOIDS} ORDER BY v.event_id)) AS voids
    FROM nc_usage_adjustments a
    JOIN nc_usage_corrections c ON c.id=a.correction_id
    JOIN nc_customers customer ON customer.id=a.customer_id AND customer.erased_at IS NULL
    JOIN nc_usage_replays r ON r.invoice_id=a.original_invoice_id AND r.correction_id=a.correction_id
    JOIN nc_invoices i ON i.id=a.original_invoice_id
    LEFT JOIN nc_invoices target ON target.id=a.target_invoice_id
    LEFT JOIN nc_audit retired ON retired.subject=a.id AND retired.action='usage.correction.retire'
    WHERE a.subscription_id=? AND a.invoice_id IS NULL AND EXISTS (${RE_ADDED_VOIDS})
    ORDER BY r.id,a.id`, subscription)
  return Promise.all(rows.map(async row => {
    const line = parseJson<Line>(row.line_json, null as never)
    const voids = parseJson<VoidedAddition[]>(row.voids, [])
    return {
      id: row.id as string, correction: row.correction_id as string, original: row.original_invoice_id as string,
      originalNumber: row.number as string, target: row.target_invoice_id as string | null, voids,
      subtotalCents: line.amountCents, taxCents: row.tax_cents as number, totalCents: line.amountCents + row.tax_cents,
      retiredAt: row.retired_at as number | null,
      reviewBasis: row.retired_at === null ? await retirementBasis(env, row, line, voids) : null,
    }
  }))
}

export type StagedDebit = Awaited<ReturnType<typeof stagedDebits>>[number]

export async function retireUsageDebit(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  await requireFreshFactor(env, actor)
  const id = input.text('adjustment', { max: 100 })
  const source = await one(env, `SELECT subscription_id, (SELECT MAX(seq) FROM nc_audit) AS seq
    FROM nc_usage_adjustments WHERE id=? AND invoice_id IS NULL`, id)
  insist(source, 'unissued_usage_debit_required', 409)
  const debit = (await stagedDebits(env, source.subscription_id)).find(d => d.id === id)
  insist(debit?.reviewBasis && debit.reviewBasis === input.text('review_basis', { optional: true }), 'usage_debit_review_changed', 409)
  // The append-only decision retires just this adjustment. Keep its original
  // target, line, approvals and mail. Recurring drafts require re-preparation.
  const statements = [
    guard(env, 'usage_debit_review_changed', '(SELECT MAX(seq) FROM nc_audit)=?', source.seq),
    guard(env, 'unissued_usage_debit_required', 'EXISTS (SELECT 1 FROM nc_usage_adjustments WHERE id=? AND invoice_id IS NULL AND target_invoice_id IS ?)', id, debit.target),
  ]
  if (debit.target) statements.push(
    guard(env, 'unissued_correcting_invoice_required', `EXISTS (SELECT 1 FROM nc_invoices WHERE id=? AND invoice_kind='manual'
      AND status IN ('draft','approved') AND json_extract(calculation_json,'$.inputs.usageCorrection')=?
      AND json_array_length(calculation_json,'$.inputs.usageAdjustments')=1
      AND json_extract(calculation_json,'$.inputs.usageAdjustments[0].id')=? AND total_cents=?)`, debit.target, debit.correction, id, debit.totalCents),
    stmt(env, "UPDATE nc_invoices SET status='discarded' WHERE id=?", debit.target),
    stmt(env, "UPDATE nc_bill_runs SET status='discarded' WHERE kind='manual' AND id=(SELECT bill_run_id FROM nc_invoices WHERE id=?)", debit.target),
  )
  await commit(env, statements, { actor: actorLabel(actor), action: 'usage.correction.retire', subject: id,
    detail: { correction: debit.correction, original: debit.original, void: debit.voids[0].correction, target: debit.target,
      subtotalCents: debit.subtotalCents, taxCents: debit.taxCents, basis: debit.reviewBasis } })
  return { id, status: 'retired' }
}
