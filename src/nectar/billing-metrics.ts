// Internal evidence only. No source, linkage or completeness flags come from MCP.
export interface BillingWindow { from: number; to: number; asOf: number }
export interface Recovery {
  allocation: string
  failedAt: number | null
  recoveredAt: number
  currency: string
  cents: number
}
interface Deduction {
  id: string
  allocation: string
  kind: 'refund' | 'dispute_lost' | 'reversal'
  at: number
  cents: number
}
interface RecoveryEvidence {
  recoveries: Recovery[]
  // Complete means all failures and allocations in scope, including earlier
  // failures, and all linked adjustments through the requested as-of instant.
  adjustments: Deduction[]
  coverage: 'complete' | 'partial' | 'denied'
}

const inside = (at: number, window: BillingWindow) => at >= window.from && at < window.to
function money(cents: number) {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new Error('Invalid billing amount')
  return cents
}

export function netRecoveries(window: BillingWindow, evidence: RecoveryEvidence) {
  // A notice can be replayed. An allocation, unlike a notice, identifies the
  // exact part of a payment applied to one failed obligation.
  const allocations = new Map<string, Recovery>()
  for (const row of evidence.recoveries) {
    if (row.failedAt !== null && row.failedAt <= row.recoveredAt && inside(row.recoveredAt, window) && money(row.cents) > 0) {
      allocations.set(row.allocation, row)
    }
  }
  const complete = evidence.coverage === 'complete'
  const totals = new Map<string, { currency: string; recoveredCents: number; deductedCents: number }>()
  for (const { currency, cents } of allocations.values()) {
    const total = totals.get(currency) ?? { currency, recoveredCents: 0, deductedCents: 0 }
    total.recoveredCents = money(total.recoveredCents + cents)
    totals.set(currency, total)
  }
  const seen = new Set<string>()
  for (const item of evidence.adjustments) {
    const recovery = allocations.get(item.allocation)
    if (!recovery || item.at < recovery.recoveredAt || item.at > window.asOf) continue
    if (!['refund', 'dispute_lost', 'reversal'].includes(item.kind)) continue
    const key = JSON.stringify([item.allocation, item.id])
    if (seen.has(key)) continue
    seen.add(key)
    const total = totals.get(recovery.currency)!
    total.deductedCents = money(total.deductedCents + money(item.cents))
  }
  const amounts = [...totals.values()].sort((a, b) => a.currency.localeCompare(b.currency)).map(total => ({
    currency: total.currency, recoveredCents: total.recoveredCents,
    deductedCents: complete ? total.deductedCents : null,
    netCents: complete ? total.recoveredCents - total.deductedCents : null,
  }))
  if (!complete && !amounts.length) return { coverage: evidence.coverage, amounts: null }
  return { coverage: complete ? 'complete' : 'partial', amounts }
}

interface Purchase { account: string; settledAt: number | null; cents: number; trial: boolean }
interface Signup { account: string; at: number; eligible: boolean }
interface PurchaseHistory { sinceInception: boolean; through: number; purchases: Purchase[] }
interface SignupCohort { linkageAuthorized: boolean; from: number; to: number; signups: Signup[] }

export function paidAccounts(metric: 'paid_starts' | 'paid_conversion', window: BillingWindow,
  history?: PurchaseHistory, cohort?: SignupCohort) {
  const unavailable = (coverage: 'no_source' | 'partial' | 'denied') => ({ coverage, numerator: null, denominator: null })
  const conversion = metric === 'paid_conversion'
  if (conversion && cohort && !cohort.linkageAuthorized) return unavailable('denied')
  if (!history && !cohort) return unavailable('no_source')
  if (!history?.sinceInception || history.through < (conversion ? window.asOf : window.to)
    || (conversion && (!cohort || cohort.from > window.from || cohort.to < window.to))) return unavailable('partial')

  // Determine firstness over the entire authorized history before filtering.
  const first = new Map<string, number>()
  for (const { account, settledAt, cents, trial } of history.purchases) {
    if (trial !== false || settledAt === null || settledAt > window.asOf || !Number.isSafeInteger(cents) || cents <= 0) continue
    first.set(account, Math.min(first.get(account) ?? Infinity, settledAt))
  }
  if (!conversion) return {
    coverage: 'complete', numerator: [...first.values()].filter(at => inside(at, window)).length, denominator: null,
  }
  const eligible = new Map<string, number>()
  for (const { account, at, eligible: qualifies } of cohort!.signups) {
    if (qualifies && inside(at, window)) eligible.set(account, Math.min(eligible.get(account) ?? Infinity, at))
  }
  let numerator = 0
  for (const [account, at] of eligible) {
    const paid = first.get(account)
    if (paid !== undefined && paid >= at) numerator++
  }
  return { coverage: 'complete', numerator, denominator: eligible.size }
}
