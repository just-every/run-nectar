// Report only. These are decimal currency units, including sub-cent costs.
// Round only displayed averages, never an operand of the remainder.
import { decimalText, micros, roundHalfAway, SCALE } from './decimal'
import { daysBetween } from './dates'

type Status = 'actual' | 'estimate'
type Observation = { source: string; currency: string }
type Window = { from: string; to: string }
type Cost = Window & Observation & {
  basis: 'average' | 'bill'
  checkedAt: string
  all?: string
  paid?: string
  free?: string
  paidJobs?: number
  freeJobs?: number
}
export type JobRead = Window & {
  currency: string
  jobs?: { source: string; paid?: number; free?: number }
  cost?: Cost
  money?: Observation & { status: Status; earned?: string; refunds?: string; cardFees?: string; unusedCredit?: string }
  useNectarPrepaid?: boolean
}
export type PrepaidTotals = {
  draws: number | null
  unused: number | null
  unissued: number
  earlier: number
  unissuedTime: boolean
  earlierTime: boolean
  uncovered: number
  testPayments: 'included' | 'excluded'
}

type Figure = { value: bigint; status: Status } | { value: null; status: 'unknown'; reason: string }
const unknown = (reason: string): Figure => ({ value: null, status: 'unknown', reason })
const known = (value: bigint, status: Status): Figure => ({ value, status })
const show = (figure: Figure) => figure.value === null ? figure : { ...figure, value: decimalText(figure.value) }
const observed = (value: number | undefined, reason: string) => value === undefined ? { value: null, reason } : { value }

function subtract(base: Figure, deduction: Figure): Figure {
  if (base.value === null) return base
  if (deduction.value === null) return deduction
  return known(base.value - deduction.value, base.status === 'actual' && deduction.status === 'actual' ? 'actual' : 'estimate')
}

function average(total: Figure, count: number | undefined) {
  if (total.value === null) return total
  if (count === undefined) return unknown('missing_job_count')
  return count ? known(roundHalfAway(total.value, BigInt(count)), total.status) : unknown('no_jobs')
}

function costs({ jobs, cost, from, to, currency }: JobRead) {
  const paid = jobs?.paid, free = jobs?.free
  const count = paid === undefined || free === undefined ? undefined : paid + free
  const issue = cost && cost.currency !== currency ? 'cost_currency_mismatch'
    : cost?.basis === 'bill' && (cost.from !== from || cost.to !== to) ? 'bill_period_mismatch' : null

  function side(group: 'paid' | 'free'): Figure {
    if (!cost || issue) return unknown(issue ?? 'missing_cost')
    const n = jobs?.[group]
    if (n === undefined) return unknown('missing_' + group + '_jobs')
    if (cost.basis === 'bill' && cost.all !== undefined) return unknown('bill_not_split')
    const amount = cost[group] ?? cost.all
    const covered = group === 'paid' ? cost.paidJobs : cost.freeJobs
    // An explicitly empty group adds no job cost. An absent count cannot do this.
    if (amount === undefined && n === 0 && !covered) return known(0n, 'actual')
    if (amount === undefined) return unknown('missing_' + group + '_cost')
    if (cost.basis === 'average') return known(BigInt(n) * micros(amount), 'estimate')
    if (covered !== n) return unknown(group + '_bill_count_mismatch')
    return known(micros(amount), 'actual')
  }

  const paidCost = side('paid'), freeCost = side('free')
  function pooled(): Figure {
    if (!cost || issue) return unknown(issue ?? 'missing_cost')
    if (count === undefined) return unknown('missing_job_count')
    if (cost.basis === 'bill' && cost.all !== undefined) {
      if (cost.paidJobs !== paid || cost.freeJobs !== free) return unknown('bill_count_mismatch')
      return known(micros(cost.all), 'actual')
    }
    if (paidCost.value === null) return paidCost
    if (freeCost.value === null) return freeCost
    return known(paidCost.value + freeCost.value, cost.basis === 'bill' ? 'actual' : 'estimate')
  }
  const total = pooled()
  return { total, perJob: average(total, count), paidCost, freeCost,
    paidPerJob: average(paidCost, paid), freePerJob: average(freeCost, free) }
}

export function jobReport(input: JobRead, timezone: string, asOf: string, prepaid?: PrepaidTotals) {
  const { from, to, currency, jobs, money, cost } = input
  function outside(field: 'earned' | 'refunds' | 'cardFees' | 'unusedCredit'): Figure {
    if (money && money.currency !== currency) return unknown('money_currency_mismatch')
    if (money?.[field] === undefined) return unknown('missing_' + field.replace(/[A-Z]/g, letter => '_' + letter.toLowerCase()))
    return known(micros(money[field]), money.status)
  }
  const cents = (amount: number | null, missing: string) => amount === null ? unknown(missing)
    : known(BigInt(amount) * (SCALE / 100n), 'actual')
  const earned = !prepaid ? outside('earned')
    : prepaid.unissued || prepaid.unissuedTime ? unknown('unissued_usage')
    : prepaid.uncovered ? unknown('uncovered_usage')
    : cents(prepaid.draws, 'no_recorded_drawdown')
  const unusedCredit = !prepaid ? outside('unusedCredit')
    : prepaid.unissued || prepaid.earlier || prepaid.unissuedTime || prepaid.earlierTime ? unknown('unissued_usage')
    : cents(prepaid.unused, 'no_purchased_credit_ledger')
  const refunds = outside('refunds'), cardFees = outside('cardFees')
  const net = subtract(subtract(earned, refunds), cardFees)
  const { total, perJob, paidCost, freeCost, paidPerJob, freePerJob } = costs(input)
  const remainder = subtract(net, total)
  // The check cannot precede the coverage end. Rechecking an old sample never makes it current.
  return {
    from, to, timezone, asOf, currency,
    jobSource: jobs?.source ?? null, paidJobs: observed(jobs?.paid, 'missing_paid_jobs'), freeJobs: observed(jobs?.free, 'missing_free_jobs'),
    externalMoneySource: money?.source ?? null, externalMoneyCurrency: money?.currency ?? null,
    prepaidTestPayments: prepaid?.testPayments ?? null,
    prepaidActivity: prepaid ? {
      recordedDraws: show(cents(prepaid.unused === null ? null : prepaid.draws ?? 0, 'no_purchased_credit_ledger')),
      unissuedUsageEvents: prepaid.unissued, earlierUnissuedUsageEvents: prepaid.earlier,
      unissuedTimeWeightedUsage: prepaid.unissuedTime, earlierUnissuedTimeWeightedUsage: prepaid.earlierTime,
      unbilledJobs: observed(undefined, 'usage_events_do_not_count_jobs'),
    } : null,
    earningsBasis: prepaid ? 'nectar_prepaid' : 'external',
    earned: show(earned), refunds: show(refunds), cardFees: show(cardFees), unusedCredit: show(unusedCredit),
    afterFees: show(net), remainder: show(remainder),
    cost: cost ? { ...cost, stale: daysBetween(cost.to, asOf) > 30 } : null,
    totalCost: show(total), perJob: show(perJob), paidCost: show(paidCost), freeCost: show(freeCost),
    paidPerJob: show(paidPerJob), freePerJob: show(freePerJob),
  }
}
