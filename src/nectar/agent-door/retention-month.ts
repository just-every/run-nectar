import type { Bindings } from '../../auth.server'
import { defineTool, ToolRefusal, type JsonSchema, type ToolContext } from '../../modules/agent-door/index.ts'
import type { Actor } from '../actor'
import { clockInstant } from '../clock'
import { NectarError, one } from '../core'
import { BILLING_CURRENCIES } from '../currency'
import { today } from '../dates'
import { NORMALIZED_POLICY } from '../normalized-metrics'
import { normalizedReport, type UnsupportedMonth } from '../normalized-reports'
import type { SaasMonth } from '../saas-metrics'
import { requireBillingRead } from './billing-access'
import { billingSnapshot, billingTarget, changed, checkBillingTarget, confirmBillingRead } from './billing-evidence'

export const retentionScope = 'read.retention_month'
const kind = 'retention_month'
const periodSchema = { type: 'string', maxLength: 7, pattern: '^(?!0000|9999-12)[0-9]{4}-(0[1-9]|1[0-2])$' }
const closed = (properties: Record<string, JsonSchema>) => ({
  type: 'object' as const, properties, required: Object.keys(properties), additionalProperties: false,
})
const count = { type: 'integer', minimum: 0 }
const ratio = closed({ numerator: count, denominator: count, value: { type: ['number', 'null'] } })
const movementCounts = { new: count, expansion: count, contraction: count, churn: count, reactivation: count }
const totals = {
  openingCustomers: count, payingCustomers: count, openingMrrCents: count, closingMrrCents: count,
  newMrrCents: count, expansionMrrCents: count, reactivationMrrCents: count,
  contractionMrrCents: { type: 'integer', maximum: 0 }, churnMrrCents: { type: 'integer', maximum: 0 },
  logoChurn: ratio, revenueChurn: ratio, netRetention: ratio, grossRetention: ratio,
  arpaCents: { type: ['integer', 'null'], minimum: 0 },
} satisfies Partial<Record<keyof SaasMonth, JsonSchema>>
const definition = [
  'A paying customer has positive normalized MRR, in the currency the answer names, across their subscriptions at business-local month end.',
  'First positive MRR is new. A return after a zero month is reactivation. Add all five movements to opening MRR.',
  'Contraction and churn are negative. Retention covers opening customers only. Null means no denominator.',
  'Contract run rate is independent of paid_starts, applied cash, collections and recognized revenue.',
  'Only subscriptions count. customersOnDatedBills is how many customers have an approved bill dated in this month (nectar.bills.planned); those bills are in no other figure here.',
].join(' ')

const datedBills = async (env: Bindings, period: string) => (await one<{ customers: number }>(env, `SELECT COUNT(DISTINCT b.customer_id) AS customers
  FROM nc_planned_bills b JOIN nc_customers c ON c.id=b.customer_id
  WHERE b.status<>'cancelled' AND substr(b.issue_on,1,7)=? AND c.erased_at IS NULL`, period))!.customers

// Only project native totals. Movement rows, cohorts and source operands are private.
function aggregate(month: SaasMonth) {
  const fields = Object.keys(totals) as (keyof typeof totals)[]
  const movementCustomers = { new: 0, expansion: 0, contraction: 0, churn: 0, reactivation: 0 }
  for (const movement of month.movements) movementCustomers[movement.kind]++
  return { ...Object.fromEntries(fields.map(field => [field, month[field]])), movementCustomers }
}

const hasEnded = (env: Bindings, timezone: string | null, period: string) =>
  !!timezone && period < today(timezone, clockInstant(env)).slice(0, 7)

async function evidence(env: Bindings, ctx: ToolContext, period: string) {
  const row = await billingSnapshot(env)
  const ended = hasEnded(env, row.timezone, period)
  const id = await billingTarget(env, ctx, row, { kind, period, ended, definition: NORMALIZED_POLICY })
  return { ...row, id, ended }
}

/** What the report cannot count, by reason, without saying whose subscription it is. */
function unsupportedWords(period: string, { month, currency, unsupported }: UnsupportedMonth) {
  const bill = (count: number, one: string, more: string) => count === 1 ? `1 subscription ${one}` : `${count} subscriptions ${more}`
  const priced = unsupported.filter(row => row.exclusions.includes('nonsimple_fixed_or_seat_price')).length
  const others = [...new Set(unsupported.map(row => row.currency))].filter(code => code !== currency).sort()
    .map(code => `${bill(unsupported.filter(row => row.currency === code).length, 'bills', 'bill')} in ${code}, and the report adds only ${currency}`)
  const reasons = [...others, ...(priced ? [`${bill(priced, 'has', 'have')} a seat price in tiers or blocks, and the report counts only one plain amount for each seat`] : [])]
  return `There is no MRR or retention for ${period}. ${month === period ? 'At its end' : `It builds on ${month}, when`} ${reasons.join('; ')}.`
}
const namedAt = (period: string) => `Tell the owner this reason, and give no MRR, churn or retention figure for the month. Never estimate one or add two currencies. Asking again changes nothing while such a subscription is on record. A signed-in person who may read reports finds each one under detail.unsupported at /api/nectar/reports/normalized-mrr?period=${period}. With &plan= and the ID of a supported price, the same address answers for that plan alone.`

type Basis = Awaited<ReturnType<typeof evidence>>

async function readMonth(env: Bindings, actor: Actor, origin: string, period: string, basis: Basis) {
  const { timezone, ended } = basis
  if (!timezone) return { period, available: false, coverage: 'no_source', reason: 'business_not_configured' }
  if (!ended) return { period, available: false, coverage: 'partial', reason: 'month_not_ended' }
  const url = new URL('/app/reports/normalized-mrr', origin)
  url.searchParams.set('period', period)
  const [report, customersOnDatedBills] = await Promise.all([normalizedReport(env, actor, 'normalized-mrr', url), datedBills(env, period)])
  const month = report.saas?.months.find(row => row.period === period)
  if (!month) return { period, available: false, coverage: 'no_source', reason: 'no_contract_history' }
  return { period, timezone, available: true, coverage: 'complete', currency: report.reportingCurrency ?? 'USD', definition, ...aggregate(month), customersOnDatedBills }
}

export const retentionMonth = (env: Bindings) => defineTool({
  name: 'nectar.retention.month', title: 'Explain monthly MRR growth and retention', scope: retentionScope,
  readOnly: true, classes: ['sensitive'], clauses: ['RPT-001'],
  description: 'One elapsed business-local month, across retained contracts. Only complete coverage establishes zero. ' + definition,
  inputSchema: closed({ period: periodSchema }),
  outputSchema: { type: 'object', oneOf: [
    closed({ period: periodSchema, available: { const: false }, coverage: { enum: ['no_source', 'partial'] },
      reason: { enum: ['business_not_configured', 'no_contract_history', 'month_not_ended'] } }),
    closed({ period: periodSchema, timezone: { type: 'string' }, available: { const: true }, coverage: { const: 'complete' },
      currency: { enum: [...BILLING_CURRENCIES] }, definition: { const: definition },
      ...totals, movementCustomers: closed(movementCounts), customersOnDatedBills: count }),
  ] },
  async target({ period }, ctx) {
    await requireBillingRead(env, ctx, retentionScope)
    return { kind, id: (await evidence(env, ctx, period as string)).id }
  },
  classify: () => [{ class: 'sensitive', facts: { kind, measure: 1 } }],
  async run(args, ctx) {
    const capabilities = await requireBillingRead(env, ctx, retentionScope)
    const actor: Actor = { kind: 'agent', id: ctx.agent.id, name: ctx.agent.name, email: '', role: null, sessionId: null, capabilities }
    const period = args.period as string
    try {
      const basis = await evidence(env, ctx, period)
      await checkBillingTarget(env, ctx, basis.id)
      const result = await readMonth(env, actor, ctx.origin, period, basis)
      await confirmBillingRead(env, ctx, retentionScope, basis)
      if (hasEnded(env, basis.timezone, period) !== basis.ended) throw changed()
      return { result }
    } catch (error) {
      if (error instanceof ToolRefusal) throw error
      // Native errors can carry a subscription ID and exclusion details. This grant gets counts and reasons only.
      if (error instanceof NectarError && error.code.startsWith('normalized_')) {
        if (error.code === 'normalized_instrument_unsupported') throw new ToolRefusal(error.code, unsupportedWords(period, error.detail as UnsupportedMonth), { next: namedAt(period) })
        throw new ToolRefusal(error.code, 'The normalized report cannot cover this month. Check that each subscription has a supported price in the company’s one billing currency, and its retained contract history, in Nectar.')
      }
      throw new ToolRefusal('book_read_unavailable', 'Nectar could not verify monthly retention.')
    }
  },
})
