import type { Bindings } from '../../auth.server'
import { defineTool, ToolRefusal, type JsonSchema, type ToolContext } from '../../modules/agent-door/index.ts'
import { clockInstant } from '../clock'
import { addDays, daysBetween, isDate, today } from '../dates'
import { requireBillingRead } from './billing-access'
import { billingSnapshot, billingTarget, changed, checkBillingTarget, confirmBillingRead } from './billing-evidence'
import { trialCounts } from './trial-evidence'

export const trialScope = 'read.trial_outcomes'
const kind = 'trial_outcomes'
const definition = [
  'Count each live subscription once at its effective trial end in [from,to), through today in the billing timezone.',
  'Converted and ended unpaid are recorded outcomes. Unresolved means neither was recorded.',
  'Count a payment independently when a positive amount is applied to that subscription’s issued positive recurring invoice for post-trial service.',
  'Include partial and later applications. Gross counts include retries and remain after returns.',
  'Any return counts subscriptions with a verified cash refund or allocation reversal once, even if both occurred.',
  'Only complete coverage establishes zero. No proof of settlement, retained cash, renewal or net revenue retention.',
].join(' ')
const closed = (properties: Record<string, JsonSchema>) => ({
  type: 'object' as const, properties, required: Object.keys(properties), additionalProperties: false,
})
const date = { type: 'string', format: 'date', maxLength: 10, pattern: '^(?!0000)[0-9]{4}-[0-9]{2}-[0-9]{2}$' }
const inputs = { from: date, to: date }
const fields = [
  'due', 'converted', 'endedUnpaid', 'unresolved', 'withAppliedPayment', 'convertedWithPayment',
  'convertedWithoutPayment', 'endedUnpaidWithPayment', 'unresolvedWithPayment', 'paidOnRetry',
  'withVerifiedRefund', 'withReversal', 'withAnyReturn', 'paymentUncertain', 'refundUncertain',
] as const
type Counts = Record<typeof fields[number], number>
const counts = closed(Object.fromEntries(fields.map(field => [field, { type: 'integer', minimum: 0 }])))
const localDay = (env: Bindings, zone: string | null) => zone ? today(zone, clockInstant(env)) : null

async function evidence(env: Bindings, ctx: ToolContext, { from, to }: Record<string, unknown>) {
  await requireBillingRead(env, ctx, trialScope)
  if (!isDate(from) || !isDate(to) || from >= to || daysBetween(from, to) > 366) {
    throw new ToolRefusal('invalid_arguments', 'Choose 1 to 366 local dates with an exclusive end date.')
  }
  const snapshot = await billingSnapshot(env)
  const observedOn = localDay(env, snapshot.timezone)
  const id = await billingTarget(env, ctx, snapshot, { kind, from, to, observedOn, definition })
  return { ...snapshot, from, to, observedOn, id }
}

async function readTrials(db: D1Database, basis: Awaited<ReturnType<typeof evidence>>) {
  const { from, to, observedOn, timezone } = basis
  const window = { from, to, observedOn, timezone, definition }
  if (!observedOn) return { ...window, available: false, coverage: 'no_source', reasons: ['business_not_configured'], totals: null }
  const totals = await db.prepare(trialCounts).bind(from, to, observedOn).first<Counts>()
  if (!totals || fields.some(field => !Number.isSafeInteger(totals[field]) || totals[field] < 0)) {
    throw new ToolRefusal('book_read_unavailable', 'Cannot verify the trial counts.')
  }
  const reasons = []
  if (to > addDays(observedOn, 1)) reasons.push('future_dates')
  if (totals.paymentUncertain) reasons.push('payment_evidence_incomplete')
  if (totals.refundUncertain) reasons.push('refund_evidence_incomplete')
  if (!totals.due && !reasons.length) reasons.push('no_due_trials')
  return { ...window, available: !reasons.length, reasons, totals: totals.due ? totals : null,
    coverage: !reasons.length ? 'complete' : reasons.includes('no_due_trials') ? 'no_source' : 'partial' }
}

export const trialOutcomes = (env: Bindings) => defineTool({
  name: 'nectar.trials.outcomes', title: 'Compare trial outcomes with applied payments', scope: trialScope,
  readOnly: true, classes: ['sensitive'], clauses: ['CAT-005', 'RPT-001', 'NEC-11'],
  description: 'Use 1 to 366 local dates. ' + definition,
  inputSchema: closed(inputs),
  outputSchema: closed({
    ...inputs, observedOn: { type: ['string', 'null'], format: 'date' }, timezone: { type: ['string', 'null'] },
    definition: { const: definition }, available: { type: 'boolean' }, coverage: { enum: ['complete', 'partial', 'no_source'] },
    reasons: { type: 'array', items: { enum: ['business_not_configured', 'future_dates', 'no_due_trials',
      'payment_evidence_incomplete', 'refund_evidence_incomplete'] } },
    totals: { anyOf: [counts, { type: 'null' }] },
  }),
  classify: () => [{ class: 'sensitive', facts: { kind, measure: 1 } }],
  async target(args, ctx) {
    return { kind, id: (await evidence(env, ctx, args)).id }
  },
  async run(args, ctx) {
    try {
      const basis = await evidence(env, ctx, args)
      await checkBillingTarget(env, ctx, basis.id)
      const result = await readTrials(ctx.db, basis)
      await confirmBillingRead(env, ctx, trialScope, basis)
      if (localDay(env, basis.timezone) !== basis.observedOn) throw changed()
      return { result }
    } catch (error) {
      if (error instanceof ToolRefusal) throw error
      throw new ToolRefusal('book_read_unavailable', 'Nectar could not verify the trial evidence.')
    }
  },
})
