import type { BillingWindow } from '../billing-metrics'
import type { BillingCurrency } from '../currency'
import { firstOutcomeTotals, stageCounts } from './reminder-evidence'

export const outcomes = ['uncertain', 'accepted', 'rejected', 'rate_limited', 'suppressed', 'failed',
  'delivered', 'bounced', 'delivered_and_bounced'] as const

const fields = [
  'invoices', 'attempts', 'multipleStages', 'invoicesWithPriorPayments', 'invoicesWithNewPayments',
  'invoicesWithLaterApplications', 'appliedBelowRequest', 'appliedBeforeOrAtCents', 'laterApplications',
  'laterAppliedCents', 'appliedFromPriorPaymentsCents', 'refunds', 'refundedCents', 'refundedFromPriorPaymentsCents',
  'reversals', 'reversedCents', 'reversedFromPriorPaymentsCents',
] as const
type Totals = Record<typeof fields[number], number>
type Breakdown = Totals & { outcome: typeof outcomes[number]; unknownDate: number; incomplete: number }
export const figures = Object.fromEntries(fields.map(field => [field, { type: 'integer', minimum: 0 }]))

const meaning = {
  definition: 'Active accounts, issued invoices. First cadence send claim per invoice in [from,to) UTC, including unsuccessful attempts. Stages show outcomes through asOf. Reservations without a dated claim are excluded from money. Acceptance alone does not confirm delivery.',
  timing: 'Current local evidence through inclusive asOf, including late events. New means recorded and allocated strictly after the first claim. Older payments applied later are part of laterAppliedCents. Receipt dates do not establish when cash arrived.',
  limits: 'Only invoices in the named currency, which is the company’s own; others are left out and never added. Only invoice-linked allocations, verified cash refunds and separate allocation reversals. Unlinked cash cannot be attributed. Partial figures include known events only. Only complete coverage establishes zero. No inference of causation, settlement, full payment or permission to contact or retry.',
}

export async function reminderRecovery(db: D1Database, window: BillingWindow, currency: BillingCurrency) {
  const basis = { currency, ...meaning }
  try {
    // Both bounded aggregates share the same D1 snapshot, including erasure.
    const [stages, groups] = await db.batch<{ outcome: string }>([stageCounts, firstOutcomeTotals].map(query =>
      db.prepare(query).bind(window.from, window.to, window.asOf, currency)))
    const rows = groups.results as Breakdown[]
    const reasons = []
    if (!rows.length) reasons.push('no_dated_claims')
    if (stages.results.some(row => row.outcome === 'unknown_date')) reasons.push('attempt_date_unknown')
    if (rows.some(row => row.unknownDate)) reasons.push('refund_date_unknown')
    if (rows.some(row => row.incomplete)) reasons.push('refund_evidence_incomplete')
    const totals = {} as Totals
    for (const field of fields) {
      totals[field] = 0
      for (const row of rows) {
        totals[field] += row[field]
        if (!Number.isSafeInteger(row[field]) || row[field] < 0 || !Number.isSafeInteger(totals[field])) {
          throw new Error('Invalid reminder figure')
        }
      }
    }
    return {
      ...basis, available: !reasons.length, coverage: !rows.length ? 'no_source' : reasons.length ? 'partial' : 'complete',
      reasons, stages: stages.results, totals: rows.length ? totals : null,
      byFirstOutcome: rows.map(({ unknownDate, incomplete, ...group }) => group),
    }
  } catch {
    return { ...basis, available: false, coverage: 'read_failure', reasons: ['read_failure'],
      stages: null, totals: null, byFirstOutcome: null }
  }
}
