// A voided predecessor in saved inputs alone proves nothing about money.
// Look for a later addition on the same original, still in its effective
// replay, with an actual issued adjustment (separate or next invoice).
import type { Bindings } from '../auth.server'
import { BALANCE_SQL, PROCESSOR_REVERSED_SQL } from './balance-sql'
import { all, fingerprint, insist, parseJson } from './core'
import { cashRefunds } from './processor-reports'
import { sharedCreditReasonSql } from './shared-credit-custody'
import { CARRIED_AVAILABLE_SQL, CARRIED_CREDIT_SQL } from './usage-correction-records'
import { rate, type Line, type Rating, type RatingInput } from './rating'

interface Period {
  invoice: string
  number: string
  beforeInput: RatingInput
  before: Rating
}

interface Amount {
  subtotalCents: number
  taxCents: number
  totalCents: number
}

interface Credit extends Amount {
  id: string
  number: string
  invoice: string
  invoiceNumber: string
  issuedAt: number
  reason: string
  currency: string
  kind: string
  carriedCents: number
}

async function issuedAdditions(env: Bindings, customer: string, period: Period, previous: RatingInput) {
  const rows = await all(env, `SELECT a.id, a.correction_id, a.line_json, a.tax_cents,
      i.id AS invoice, i.number, i.invoice_kind, v.event_id, v.correction_id AS void_id
    FROM nc_usage_adjustments a
    JOIN nc_invoices i ON i.id=a.invoice_id AND i.status='issued' AND i.customer_id=a.customer_id
    JOIN nc_usage_replays r ON r.invoice_id=a.original_invoice_id AND r.correction_id=a.correction_id AND r.customer_id=a.customer_id
    JOIN nc_usage_corrections c ON c.id=a.correction_id AND c.status='approved' AND c.customer_id=a.customer_id
    JOIN json_each(c.payload_json,'$.add_event_ids') added
    JOIN nc_usage_voids v ON v.event_id=added.value AND v.customer_id=c.customer_id
    JOIN nc_usage_replays prior ON prior.invoice_id=r.invoice_id AND prior.correction_id=v.correction_id AND prior.id<r.id AND prior.customer_id=a.customer_id
    WHERE a.customer_id=? AND a.original_invoice_id=?
    ORDER BY r.id DESC,a.id,v.event_id`, customer, period.invoice)
  if (!rows.length) return []
  // Multiple re-additions can be on the same bill. Trace each line separately,
  // undoing them in reverse replay order. A later replay may still carry the
  // event. Do not treat an event citation alone as an issued duplicate.
  const events = new Set(previous.events.map(event => event.eventId))
  const groups = new Map<string, typeof rows>()
  for (const row of rows) {
    if (!events.has(row.event_id)) continue
    if (!groups.has(row.id)) groups.set(row.id, [])
    groups.get(row.id)!.push(row)
  }
  const additions = []
  let posted = rate(previous)
  for (const group of groups.values()) {
    const row = group[0], line = parseJson<Line | null>(row.line_json, null)
    const voids = group.map(r => ({ event: r.event_id, correction: r.void_id }))
    for (const v of voids) events.delete(v.event)
    const without = rate({ ...previous, events: previous.events.filter(e => events.has(e.eventId)) })
    const subtotalCents = posted.subtotalCents - without.subtotalCents
    const taxCents = posted.taxCents - without.taxCents
    insist(line?.evidence?.originalInvoice === period.invoice && line.evidence.correction === row.correction_id &&
      subtotalCents > 0 && taxCents >= 0 && line.amountCents === subtotalCents && row.tax_cents === taxCents,
      'duplicate_adjustment_review_required', 409, { invoice: row.number, original: period.number })
    const charge = {
      id: row.id as string, correction: row.correction_id as string, original: period.invoice, originalNumber: period.number,
      invoice: row.invoice as string, number: row.number as string, nextInvoice: row.invoice_kind === 'recurring',
      voids, subtotalCents, taxCents, totalCents: subtotalCents + taxCents,
    }
    additions.push({ charge, period, line })
    posted = without
  }
  // A later re-addition may have replaced a charged event without issuing
  // another line. Even when no event IDs still match, a residual difference
  // on this previously charged original needs reconciliation.
  insist(posted.subtotalCents === period.before.subtotalCents && posted.taxCents === period.before.taxCents,
    'duplicate_adjustment_review_required', 409, { original: period.number })
  return additions
}

type IssuedAddition = Awaited<ReturnType<typeof issuedAdditions>>[number]

// Include the still-uncredited part of the issued line in the financial
// comparison only. The proposed event set and effective replay stay void-free.
function includeOutstanding({ period, line, charge }: IssuedAddition, credits: (Amount & { id: string })[], outstanding: Amount) {
  const { subtotalCents: amountCents, taxCents } = outstanding
  if (!amountCents && !taxCents) return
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
}

interface Bill {
  id: string
  number: string
  currency: string
  periodStart: string
  subscription: string | null
  taxCents: number
  totalCents: number
  paidCents: number
  balanceCents: number
}

interface OtherRelief {
  id: string
  kind: string
  invoice: string | null
  amountCents: number
  status: string
  reason: string
  at: number
  appliedCents: number
}

// Payments explain settlement, not intent. Keep the account's balances and
// source-linked notes in the evidence without offering them as manual relief.
async function accountEvidence(env: Bindings, customer: string) {
  const bills = await all<Bill>(env, `SELECT i.id,i.number,i.currency,i.period_start AS periodStart,
      i.subscription_id AS subscription,i.tax_cents AS taxCents,i.total_cents AS totalCents,
      COALESCE((SELECT SUM(amount_cents) FROM nc_allocations WHERE invoice_id=i.id),0)-${PROCESSOR_REVERSED_SQL} AS paidCents,
      ${BALANCE_SQL} AS balanceCents
    FROM nc_invoices i WHERE i.customer_id=? AND i.status='issued' ORDER BY i.issued_at,i.id`, customer)
  const notes = await all<Credit>(env, `SELECT n.id,n.number,n.invoice_id AS invoice,i.number AS invoiceNumber,
      n.subtotal_cents AS subtotalCents,n.tax_cents AS taxCents,n.amount_cents AS totalCents,
      n.currency,n.issued_at AS issuedAt,${sharedCreditReasonSql('n')} AS reason,
      CASE WHEN ${CARRIED_CREDIT_SQL} THEN ${CARRIED_AVAILABLE_SQL} ELSE 0 END AS carriedCents,
      CASE WHEN n.correction_id IS NOT NULL THEN 'usage correction'
        WHEN n.cancellation_id IS NOT NULL THEN 'cancellation'
        WHEN n.plan_change_id IS NOT NULL THEN 'plan change'
        WHEN n.void_replacement_id IS NOT NULL THEN 'void'
        WHEN n.invoice_refund_id IS NOT NULL THEN 'invoice refund'
        WHEN EXISTS(SELECT 1 FROM nc_prepaid_refund_credits x WHERE x.credit_id=n.id) THEN 'prepaid refund'
        ELSE 'manual' END AS kind
    FROM nc_credit_notes n JOIN nc_invoices i ON i.id=n.invoice_id AND i.customer_id=n.customer_id
    WHERE n.customer_id=? AND i.status='issued' ORDER BY n.issued_at,n.id`, customer)
  // An application spends an existing grant. It is not another allowance.
  // These records have no allocatable manual note and historical tax split.
  const other = await all<OtherRelief>(env, `SELECT e.id,e.kind,NULL AS invoice,e.amount_cents AS amountCents,
      r.status,r.reason,e.created_at AS at,COALESCE((SELECT SUM(a.amount_cents) FROM nc_balance_entries a WHERE a.grant_id=e.id),0) AS appliedCents
    FROM nc_balance_entries e JOIN nc_balance_requests r ON r.id=e.request_id AND r.customer_id=e.customer_id
    WHERE e.customer_id=?1 AND e.kind IN ('goodwill','return')
    UNION ALL SELECT w.id,'write-off',w.invoice_id,w.amount_cents,w.status,w.reason,w.approved_at,
      COALESCE((SELECT SUM(amount_cents) FROM nc_write_off_recoveries WHERE write_off_id=w.id),0)
      FROM nc_write_offs w WHERE w.customer_id=?1 AND w.status='executed'
    UNION ALL SELECT id,'refund to '||destination,invoice_id,amount_cents,status,reason,approved_at,0
      FROM nc_invoice_refunds WHERE customer_id=?1 AND status IN ('claimed','uncertain','completed')
    UNION ALL SELECT processor_id,'processor refund',invoice_id,amount,'observed','',at,0
      FROM (${cashRefunds}) WHERE customer_id=?1 AND native_id IS NULL
    UNION ALL SELECT id,'cash return',NULL,amount_cents,status,'',approved_at,0
      FROM nc_processor_cash_returns WHERE customer_id=?1 AND status IN ('claimed','uncertain','requires_action','pending','succeeded')
    ORDER BY at,id`, customer)
  const billedCents = bills.reduce((sum, b) => sum + b.totalCents, 0)
  const creditedCents = notes.reduce((sum, n) => sum + n.totalCents, 0)
  insist(Number.isSafeInteger(billedCents) && Number.isSafeInteger(creditedCents), 'correction_amount_out_of_range')
  return { bills, notes, other, totals: { billedCents, creditedCents, netCents: billedCents - creditedCents } }
}

interface Allocation extends Amount { target: string }
interface Prior extends Allocation { correction: string; subscription: string }

// The approved plan is the allocation receipt. A proposal reserves no note.
// Read the original whole-note decisions as well as explicit parts. "Unrelated"
// is relative to the duplicates reviewed then, not an assignment to a charge.
async function approvedAllocations(env: Bindings, customer: string) {
  const prior = new Map<string, Prior[]>()
  const rows = await all(env, `SELECT c.id,c.subscription_id,j.value AS credit
    FROM nc_usage_corrections c JOIN json_each(c.plan_json,'$.review.credits') j
    WHERE c.customer_id=? AND c.status='approved' ORDER BY c.decided_at,c.id,j.key`, customer)
  for (const row of rows) {
    const note = parseJson<(Credit & { decision: string | null; allocations?: Allocation[] }) | null>(row.credit, null)
    insist(note?.id, 'duplicate_adjustment_review_required', 409)
    let parts = note.allocations
    if (!parts) {
      insist(note.decision, 'duplicate_adjustment_review_required', 409)
      parts = [{ target: note.decision, subtotalCents: note.subtotalCents, taxCents: note.taxCents, totalCents: note.totalCents }]
    }
    for (const part of parts) {
      if (part.target === 'unrelated') continue
      if (!prior.has(note.id)) prior.set(note.id, [])
      prior.get(note.id)!.push({ ...part, correction: row.id, subscription: row.subscription_id })
    }
  }
  return prior
}

const invalid = 'invalid_duplicate_credit_review'
function knownAmount(amount: Amount) {
  return Number.isSafeInteger(amount.subtotalCents) && Number.isSafeInteger(amount.taxCents) &&
    Number.isSafeInteger(amount.totalCents) && amount.subtotalCents >= 0 && amount.taxCents >= 0 &&
    amount.subtotalCents + amount.taxCents === amount.totalCents
}

function remainder(amount: Amount, parts: Amount[], error: string): Amount {
  let { subtotalCents, taxCents } = amount
  insist(knownAmount(amount) && parts.every(knownAmount), 'duplicate_adjustment_review_required', 409)
  for (const part of parts) {
    subtotalCents -= part.subtotalCents
    taxCents -= part.taxCents
    insist(subtotalCents >= 0 && taxCents >= 0, error, 409)
  }
  return { subtotalCents, taxCents, totalCents: subtotalCents + taxCents }
}

// Keep the two-field whole-note form. A split has one entry per destination,
// with exact cents before tax and tax, including any independent allowance.
function decisionsFor(choices: string[]) {
  const decisions = new Map<string, Map<string, Amount | null>>()
  for (const choice of choices) {
    const [id, target, ...values] = choice.split(':')
    const parts = decisions.get(id) ?? new Map<string, Amount | null>()
    insist(id && target && !parts.has(target), invalid, 409)
    let amount = null
    if (values.length) {
      insist(values.length === 2 && values.every(v => /^(0|[1-9]\d{0,15})$/.test(v)), invalid, 409)
      const [subtotalCents, taxCents] = values.map(Number), totalCents = subtotalCents + taxCents
      insist(Number.isSafeInteger(totalCents) && totalCents > 0, invalid, 409)
      amount = { subtotalCents, taxCents, totalCents }
    }
    parts.set(target, amount)
    decisions.set(id, parts)
  }
  return decisions
}

export async function reviewDuplicateCharges(env: Bindings, customer: string, periods: Period[], previous: Map<string, RatingInput>, choices: string[]) {
  const additions: IssuedAddition[] = []
  for (const period of periods) {
    const saved = previous.get(period.invoice)
    if (saved) additions.push(...await issuedAdditions(env, customer, period, saved))
  }
  if (!additions.length) {
    insist(!choices.length, invalid, 409)
    return
  }
  const { bills, notes, other, totals } = await accountEvidence(env, customer)
  insist(bills.length, 'duplicate_adjustment_review_required', 409)
  const currency = bills[0].currency
  insist(bills.every(b => b.currency === currency) && notes.every(n => n.currency === currency),
    'duplicate_adjustment_review_required', 409)
  const prior = await approvedAllocations(env, customer)
  const decisions = decisionsFor(choices)
  const linkedCredits = notes.filter(n => n.kind !== 'manual')
  const credits = notes.filter(n => n.kind === 'manual').map(note => {
    const previousAllocations = prior.get(note.id) ?? []
    // Earlier notes can lack the subtotal/tax breakdown. Keep them visible
    // and hold the review instead of inferring either amount from the total.
    const available = knownAmount(note) ? remainder(note, previousAllocations, 'duplicate_adjustment_review_required') : null
    const eligible = available?.totalCents ? additions.map(a => a.charge.id) : []
    const parts = decisions.get(note.id) ?? new Map<string, Amount | null>()
    decisions.delete(note.id)
    const allocations: Allocation[] = []
    // Older receipts use decision as a whole-note charge ID. A split or
    // previous allocation must never masquerade as a whole-note decision.
    let decision: string | null = null
    for (const [target, amount] of parts) {
      insist(available?.totalCents && (target === 'unrelated' || eligible.includes(target)) && (amount || parts.size === 1), invalid, 409)
      if (!amount && !previousAllocations.length) decision = target
      allocations.push({ target, ...(amount ?? available) })
    }
    const unresolved = available && remainder(available, allocations, invalid)
    return { ...note, previousAllocations, available, eligible, allocations, decision, unresolved }
  })
  const otherRelief = other.map(entry => {
    const parts = decisions.get(entry.id)
    decisions.delete(entry.id)
    insist(!parts || (parts.size === 1 && parts.get('unrelated') === null), invalid, 409)
    return { ...entry, decision: parts ? 'unrelated' : null }
  })
  insist(!decisions.size, invalid, 409)
  const required = credits.some(c => c.unresolved?.totalCents !== 0) || otherRelief.some(r => !r.decision)
  const charges = additions.map(addition => {
    const assigned = credits.flatMap(c => c.allocations.filter(a => a.target === addition.charge.id).map(a => ({ ...a, id: c.id })))
    const outstanding = remainder(addition.charge, assigned, 'duplicate_credit_exceeds_charge')
    if (!required) includeOutstanding(addition, assigned, outstanding)
    return { ...addition.charge, outstandingSubtotalCents: required ? null : outstanding.subtotalCents,
      outstandingTaxCents: required ? null : outstanding.taxCents, outstandingCents: required ? null : outstanding.totalCents }
  })
  const review = { customer, currency, required, charges, bills, totals, credits, linkedCredits, otherRelief }
  return { ...review, fingerprint: await fingerprint(review) }
}

export type DuplicateReview = NonNullable<Awaited<ReturnType<typeof reviewDuplicateCharges>>>
