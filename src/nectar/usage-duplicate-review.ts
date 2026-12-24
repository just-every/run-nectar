// A voided predecessor in saved inputs alone proves nothing about money.
// Look for a later addition on the same original, still in its effective
// replay, with an actual issued adjustment (separate or next invoice).
import type { Bindings } from '../auth.server'
import { all, fingerprint, insist, parseJson } from './core'
import { rate, type Line, type Rating, type RatingInput } from './rating'

interface Period {
  invoice: string
  number: string
  beforeInput: RatingInput
  before: Rating
}

interface Credit {
  id: string
  number: string
  invoice: string
  invoiceNumber: string
  subtotalCents: number
  taxCents: number
  totalCents: number
  reason: string
}

async function issuedAddition(env: Bindings, customer: string, period: Period, previous: RatingInput) {
  const rows = await all(env, `SELECT a.id, a.correction_id, a.line_json, a.tax_cents,
      i.id AS invoice, i.number, i.invoice_kind, v.event_id, v.correction_id AS void_id
    FROM nc_usage_adjustments a
    JOIN nc_invoices i ON i.id=a.invoice_id AND i.status='issued' AND i.customer_id=a.customer_id
    JOIN nc_usage_replays r ON r.invoice_id=a.original_invoice_id AND r.correction_id=a.correction_id
    JOIN nc_usage_corrections c ON c.id=a.correction_id AND c.status='approved' AND c.customer_id=a.customer_id
    JOIN json_each(c.payload_json,'$.add_event_ids') added
    JOIN nc_usage_voids v ON v.event_id=added.value AND v.customer_id=c.customer_id
    JOIN nc_usage_replays prior ON prior.invoice_id=r.invoice_id AND prior.correction_id=v.correction_id AND prior.id<r.id
    WHERE a.customer_id=? AND a.original_invoice_id=?
      AND r.id=(SELECT MAX(id) FROM nc_usage_replays WHERE invoice_id=r.invoice_id)
    ORDER BY v.event_id`, customer, period.invoice)
  if (!rows.length) return
  const posted = rate(previous), row = rows[0], line = parseJson<Line | null>(row.line_json, null)
  const events = new Set(previous.events.map(event => event.eventId))
  const voids = rows.filter(r => events.has(r.event_id)).map(r => ({ event: r.event_id, correction: r.void_id }))
  if (!voids.length) return
  const subtotalCents = posted.subtotalCents - period.before.subtotalCents
  const taxCents = posted.taxCents - period.before.taxCents
  const totalCents = subtotalCents + taxCents
  if (!totalCents && !subtotalCents) return
  // Do not assign the whole of a mixed charge to one event, or infer a
  // historical tax split from the face amount of a later bill.
  insist(line?.evidence.originalInvoice === period.invoice && line.evidence.correction === row.correction_id &&
    subtotalCents > 0 && taxCents >= 0 && line.amountCents === subtotalCents && row.tax_cents === taxCents,
    'duplicate_adjustment_review_required', 409, { invoice: row.number, original: period.number })
  const charge = {
    id: row.id as string, correction: row.correction_id as string, original: period.invoice, originalNumber: period.number,
    invoice: row.invoice as string, number: row.number as string, nextInvoice: row.invoice_kind === 'recurring',
    voids, subtotalCents, taxCents, totalCents,
  }
  return { charge, period, line }
}

type IssuedAddition = NonNullable<Awaited<ReturnType<typeof issuedAddition>>>

// Include the still-uncredited part of the issued line in the financial
// comparison only. The proposed event set and effective replay stay void-free.
function includeOutstanding({ period, line, charge }: IssuedAddition, credits: Credit[]) {
  insist(credits.every(c => Number.isSafeInteger(c.subtotalCents) && Number.isSafeInteger(c.taxCents) &&
    c.subtotalCents >= 0 && c.taxCents >= 0 && c.subtotalCents + c.taxCents === c.totalCents),
    'duplicate_adjustment_review_required', 409)
  const amountCents = charge.subtotalCents - credits.reduce((n, c) => n + c.subtotalCents, 0)
  const taxCents = charge.taxCents - credits.reduce((n, c) => n + c.taxCents, 0)
  insist(amountCents >= 0 && taxCents >= 0, 'duplicate_credit_exceeds_charge', 409)
  if (!amountCents && !taxCents) return 0
  if (credits.length) {
    const entries = line.evidence.revenueEntries
    insist(Array.isArray(entries) && entries.length === 1, 'duplicate_adjustment_review_required', 409)
    line = { ...line, amountCents, evidence: { ...line.evidence, taxDeltaCents: taxCents,
      revenueEntries: [{ ...entries[0], amountCents }], creditedBy: credits.map(c => c.id) } }
  }
  const adjustment = { id: charge.id, correction: charge.correction, line, taxCents }
  const input = { ...period.beforeInput, usageAdjustments: [...(period.beforeInput.usageAdjustments ?? []), adjustment] }
  const before = rate(input)
  insist(before.subtotalCents === period.before.subtotalCents + amountCents && before.taxCents === period.before.taxCents + taxCents,
    'duplicate_adjustment_review_required', 409)
  period.beforeInput = input
  period.before = before
  return amountCents + taxCents
}

export async function reviewDuplicateCharges(env: Bindings, customer: string, periods: Period[], previous: Map<string, RatingInput>, choices: string[]) {
  const additions: IssuedAddition[] = []
  for (const period of periods) {
    const saved = previous.get(period.invoice)
    if (!saved) continue
    const addition = await issuedAddition(env, customer, period, saved)
    if (addition) additions.push(addition)
  }
  if (!additions.length) {
    insist(!choices.length, 'invalid_duplicate_credit_review', 409)
    return
  }
  const invoices = [...new Set(additions.flatMap(({ charge }) => [charge.original, charge.invoice]))]
  const notes = await all<Credit>(env, `SELECT n.id,n.number,n.invoice_id AS invoice,i.number AS invoiceNumber,
      n.subtotal_cents AS subtotalCents,n.tax_cents AS taxCents,n.amount_cents AS totalCents,n.reason
    FROM nc_credit_notes n JOIN nc_invoices i ON i.id=n.invoice_id
    WHERE n.customer_id=? AND n.invoice_id IN (SELECT value FROM json_each(?))
      AND n.correction_id IS NULL AND n.cancellation_id IS NULL AND n.plan_change_id IS NULL
      AND n.void_replacement_id IS NULL AND n.invoice_refund_id IS NULL
    ORDER BY n.id`, customer, JSON.stringify(invoices))
  const decisions = new Map<string, string>()
  for (const choice of choices) {
    const [id, decision, ...extra] = choice.split(':')
    insist(id && decision && !extra.length && !decisions.has(id), 'invalid_duplicate_credit_review', 409)
    decisions.set(id, decision)
  }
  const credits = notes.map(note => {
    const eligible = additions.map(a => a.charge).filter(c => c.invoice === note.invoice || c.original === note.invoice).map(c => c.id)
    const decision = decisions.get(note.id) ?? null
    decisions.delete(note.id)
    insist(decision === null || decision === 'unrelated' || eligible.includes(decision), 'invalid_duplicate_credit_review', 409)
    return { ...note, eligible, decision }
  })
  insist(!decisions.size, 'invalid_duplicate_credit_review', 409)
  const required = credits.some(c => !c.decision)
  const charges = additions.map(addition => ({
    ...addition.charge,
    outstandingCents: required ? null : includeOutstanding(addition, credits.filter(c => c.decision === addition.charge.id)),
  }))
  return { required, charges, credits, fingerprint: await fingerprint({ charges, credits }) }
}

export type DuplicateReview = NonNullable<Awaited<ReturnType<typeof reviewDuplicateCharges>>>
