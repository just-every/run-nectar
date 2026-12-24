import { prepaidSnapshot } from './prepaid-records'
import { replayPrepaidPeriods } from './prepaid-corrections'
// USE-004: read-only historical correction evidence. Issued inputs always win
// over current catalog, subscription, tax and raw-event records.
import { reviewDuplicateCharges } from './usage-duplicate-review'
import { stagedDebits } from './usage-debit-review'
import { effectiveReplay } from './usage-correction-records'
import type { Bindings } from '../auth.server'
import { requireCapability, type Actor } from './actor'
import { all, canonical, fingerprint, insist, one, parseJson, type Row } from './core'
import { addMonths, isMonth, periodStartingIn, zonedStart } from './dates'
import type { Input } from './input'
import { rate, type EventIn, type Line, type RatingInput } from './rating'

function eventIds(ids: string[]) {
  insist(ids.length <= 10000 && new Set(ids).size === ids.length && ids.every(id => /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(id)), 'invalid_correction_events')
  return ids
}

function replayInput(input: RatingInput, events: EventIn[], history: Map<string, Line[]>): RatingInput {
  const { contracts } = input
  if (!contracts) return { ...input, events }
  const invoices = contracts.invoices.map(i => ({ ...i, lines: history.get(i.id) ?? i.lines }))
  return { ...input, events, contracts: { ...contracts, invoices } }
}

async function historicalReplay(env: Bindings, actor: Actor, input: Input, maxPeriods: number) {
  requireCapability(actor, 'read')
  const subscription = input.text('subscription', { max: 100 })
  const from = input.text('from_period', { max: 7 }), through = input.text('through_period', { max: 7 })
  insist(isMonth(from) && isMonth(through) && from <= through, 'invalid_period')
  const sub = await one(env, 'SELECT s.id,s.customer_id,s.anchor_day,c.erased_at FROM nc_subscriptions s JOIN nc_customers c ON c.id=s.customer_id WHERE s.id=?', subscription)
  insist(sub, 'subscription_not_found', 404)
  insist(sub.erased_at === null && !await one(env, 'SELECT 1 FROM nc_erased_records WHERE record_id=?', subscription), 'customer_erased', 410)
  const expected = []
  for (let month = from;;) {
    insist(expected.length < maxPeriods, 'correction_range_too_large')
    expected.push(periodStartingIn(sub.anchor_day, month))
    if(month===through)break
    const next=addMonths(`${month}-01`,1).slice(0,7)
    insist(isMonth(next)&&next>month,'invalid_period')
    month=next
  }
  const invoices = await all(env, "SELECT * FROM nc_invoices WHERE subscription_id=? AND status='issued' AND invoice_kind='recurring' AND period_start>=? AND period_start<? ORDER BY period_start,id", subscription, expected[0].start, expected.at(-1)!.end)
  insist(invoices.length === expected.length && expected.every((p, i) => invoices[i].period_start === p.start && invoices[i].period_end === p.end), 'complete_issued_range_required', 409)
  const voids = eventIds(input.list('void_event_ids')), additions = eventIds(input.list('add_event_ids'))
  insist(!voids.some(id => additions.includes(id)), 'correction_event_overlap')
  const added = new Set(additions), selected = [...voids, ...additions], raw: Row[] = []
  for (let i = 0; i < selected.length; i += 90) {
    const ids = selected.slice(i, i + 90)
    raw.push(...await all(env, `SELECT * FROM nc_usage_events WHERE customer_id=? AND status='active' AND event_id IN (${ids.map(() => '?').join(',')})`, sub.customer_id, ...ids))
  }
  insist(raw.length === selected.length, 'correction_event_not_found', 404)
  // An opening snapshot can affect an invoice without ever receiving an invoice_id.
  // Its approved void rules out both another void and an addition, even on a pending plan.
  const priorVoids = new Set((await all(env, 'SELECT event_id FROM nc_usage_voids WHERE customer_id=?', sub.customer_id)).map(row => row.event_id))
  insist(!selected.some(id => priorVoids.has(id)), 'correction_event_already_voided', 409)
  insist(raw.filter(e => added.has(e.event_id)).every(e => !e.invoice_id), 'correction_addition_already_billed', 409)
  const removed = new Set(voids), found = new Set<string>()
  const baselineLines = new Map<string, Line[]>(), proposedLines = new Map<string, Line[]>()
  const comparisons = []
  const restoredVoids = new Map<string, RatingInput>()
  for (const invoice of invoices) {
    const calculation = parseJson<Row>(invoice.calculation_json, {}), saved = calculation.inputs as RatingInput
    insist(saved && saved.subscription?.id === subscription && saved.period?.start === invoice.period_start && saved.period?.end === invoice.period_end && saved.version === invoice.calc_version, 'historical_invoice_inputs_missing', 409)
    const original = rate(saved)
    const storedLines = await all(env, 'SELECT * FROM nc_invoice_lines WHERE invoice_id=? ORDER BY seq', invoice.id)
    insist(original.subtotalCents === invoice.subtotal_cents && original.taxCents === invoice.tax_cents && original.totalCents === invoice.total_cents && canonical(original.lines.map(l => [l.kind,l.priceId,l.amountCents,l.evidence])) === canonical(storedLines.map(l => [l.kind,l.price_id,l.amount_cents,parseJson(l.evidence_json,{})])), 'historical_replay_mismatch', 409)
    // Older replays could add a voided snapshot back. Exclude it on both sides
    // and carry each side's own earnings forward to later minimum settlements.
    const replay = await effectiveReplay(env, invoice.id)
    const previous = replay?.input ?? saved
    const events = previous.events.filter(e => !priorVoids.has(e.eventId))
    if (replay && events.length !== previous.events.length) restoredVoids.set(invoice.id, previous)
    const rebuild = events.length !== previous.events.length || baselineLines.size > 0
    const basis = rebuild ? replayInput(previous, events, baselineLines) : previous
    const before = rate(basis)
    if (rebuild) baselineLines.set(invoice.id, before.lines)
    const sources = new Set(Object.values(saved.prices).flatMap(p => p.metric ? [p.metric.sourceId] : p.meterId ? [p.meterId] : []))
    const start = zonedStart(saved.period.start, saved.timezone), end = zonedStart(saved.period.end, saved.timezone)
    for (const event of basis.events) if (removed.has(event.eventId)) found.add(event.eventId)
    const merged = new Map(basis.events.filter(e => !removed.has(e.eventId)).map(e => [e.eventId, e]))
    for (const row of raw.filter(e => added.has(e.event_id) && sources.has(e.meter_id) && e.occurred_at < end)) {
      const metricSource = Object.values(saved.prices).some(p => p.metric?.sourceId === row.meter_id)
      if (row.occurred_at < start && !metricSource) continue
      found.add(row.event_id)
      const event: EventIn = { eventId: row.event_id, meterId: row.meter_id, quantity: row.quantity, occurredAt: row.occurred_at, properties: parseJson(row.properties_json, {}), invoiceId: row.occurred_at < start ? 'historical-context' : null }
      merged.set(event.eventId, event)
    }
    const afterInput = replayInput(basis, [...merged.values()].sort((a,b) => a.occurredAt-b.occurredAt || a.eventId.localeCompare(b.eventId)), proposedLines)
    const after = rate(afterInput)
    proposedLines.set(invoice.id, after.lines)
    comparisons.push({
      invoice: invoice.id, number: invoice.number, period: saved.period, version: saved.version, source: `/app/invoices/${invoice.id}`,
      originalFingerprint: invoice.source_fingerprint, before, after, beforeInput: basis, afterInput,
      eventIds: [...new Set([...saved.events.map(e => e.eventId), ...basis.events.map(e => e.eventId), ...afterInput.events.map(e => e.eventId)])],
    })
  }
  insist(selected.every(id => found.has(id)), 'correction_event_outside_range', 409)
  const prepaid = comparisons.filter(p => p.beforeInput.prepaid)
  if (prepaid.length) {
    const entries = (await prepaidSnapshot(env, subscription))?.entries ?? []
    // An earlier void can also change how much prepaid credit reaches the next period.
    const baseline = baselineLines.size ? replayPrepaidPeriods(prepaid.map(p => ({ ...p, afterInput: p.beforeInput })), entries) : []
    const proposed = replayPrepaidPeriods(prepaid, entries)
    for (const [index, p] of prepaid.entries()) {
      if (baseline[index]) {
        p.beforeInput = baseline[index].input
        p.before = baseline[index].rating
      }
      p.afterInput = proposed[index].input
      p.after = proposed[index].rating
    }
  }
  const review = await reviewDuplicateCharges(env, sub.customer_id, comparisons, restoredVoids, input.list('credit_review'))
  const periods = []
  const totals = { subtotalCents: 0, taxCents: 0, totalCents: 0 }
  for (const p of comparisons) {
    const deltaSubtotalCents = p.after.subtotalCents - p.before.subtotalCents
    const deltaTaxCents = p.after.taxCents - p.before.taxCents
    const deltaTotalCents = p.after.totalCents - p.before.totalCents
    periods.push({ ...p, deltaSubtotalCents, deltaTaxCents, deltaTotalCents, fingerprint: await fingerprint({ original: p.originalFingerprint, afterInput: p.afterInput }) })
    totals.subtotalCents += deltaSubtotalCents
    totals.taxCents += deltaTaxCents
    totals.totalCents += deltaTotalCents
    insist(Object.values(totals).every(Number.isSafeInteger), 'correction_amount_out_of_range')
  }
  const heldDebits = (await stagedDebits(env, subscription)).filter(d => d.retiredAt === null)
  const basis = periods.map(p => p.fingerprint)
  if (review) basis.push(review.fingerprint)
  if (heldDebits.length) basis.push(await fingerprint(heldDebits))
  return {
    status: 'unresolved', scope: 'selected-issued-range-only', subscription, fromPeriod: from, throughPeriod: through,
    voidEventIds: voids, addEventIds: additions, periods, delta: totals, fingerprint: await fingerprint(basis),
    ...(review ? { review } : {}),
    ...(heldDebits.length ? { heldDebits } : {}),
    warning: [
      heldDebits.length ? 'A saved debit for a voided reading is on hold. This comparison excludes that unissued debit. Review it before preparing another correction.' : '',
      review?.required
        ? 'Hold for account review. This change excludes the duplicate. Reconcile each note across all bills, including any split of subtotal and tax. Leave uncertain or related non-note relief on hold. Matching amounts do not prove intent.'
        : review
          ? 'Preview only. The change includes the outstanding portion of each duplicate. Verify all account and outside relief with finance before confirming the prepared basis. Do not issue another credit by hand.'
        : 'Preview only. Later periods may also be affected by predecessor changes. No event, invoice, credit, approval or issue block has changed; financial disposition requires a separate governed correction.',
    ].filter(Boolean).join(' '),
  }
}

// Read-only exploration keeps its published 36-period bound. Financial
// preparation must include all downstream issued windows, even beyond it.
export const previewUsageCorrection=(env:Bindings,actor:Actor,input:Input)=>historicalReplay(env,actor,input,36)
export const replayUsageDisposition=(env:Bindings,actor:Actor,input:Input)=>historicalReplay(env,actor,input,Infinity)
