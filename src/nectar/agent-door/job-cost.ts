import type { Bindings } from '../../auth.server'
import { defineTool, ToolRefusal, type ToolContext } from '../../modules/agent-door/index.ts'
import { clockInstant } from '../clock'
import { BILLING_CURRENCIES } from '../currency'
import { localDate } from '../dates'
import { jobReport, type JobRead, type PrepaidTotals } from '../job-cost'
import { countsRealMoneyOnly, testPayments } from '../payment-mode'
import { requireBillingRead } from './billing-access'
import { billingSnapshot, billingTarget, changed, checkBillingTarget, confirmBillingRead } from './billing-evidence'
import { closed, flag, text } from './book-reads'

export const jobScope = 'read.job_cost'
const kind = 'job_cost'
const date = { ...text, format: 'date', pattern: '^(?!0000)' }
const window = { from: date, to: date }
const currency = { enum: [...BILLING_CURRENCIES] }
const source = { ...text, pattern: '^[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$', description: 'Nonpersonal source and revision label. No secrets or customer IDs.' }
const count = { type: 'integer', minimum: 0, maximum: 1_000_000_000_000 }
const amount = { ...text, pattern: '^[0-9]{1,12}([.][0-9]{1,6})?$' }
const reading = {
  ...window, source, currency, checkedAt: { ...text, format: 'date-time', pattern: 'T[0-9:]+([.][0-9]{1,3})?(Z|[+-][0-9:]+)$' },
  basis: { enum: ['average', 'bill'] }, all: amount, paid: amount, free: amount, paidJobs: count, freeJobs: count,
}
const costRequired = ['from', 'to', 'source', 'currency', 'checkedAt', 'basis']
const missing = closed({ value: { type: 'null' }, reason: text })
const jobs = { oneOf: [closed({ value: count }), missing] }
const status = { enum: ['actual', 'estimate'] }
const figure = { oneOf: [
  closed({ value: { ...text, pattern: '^-?[0-9]+[.][0-9]{2,6}$' }, status }),
  closed({ ...missing.properties, status: { const: 'unknown' } }),
] }
const definition = [
  'One currency in major units, local dates [from,to). Counts come only from product readings.',
  'One average rate estimates both groups at that rate. Split rates weight each group by its count. Actual bills require matching coverage and counts. Per job divides total cost by all jobs, rounded to six decimals. A stale observation ended over 30 local days ago.',
  'After fees is earned work less work refunds and attributable card fees. Remainder subtracts paid and free costs. Unused credit at the exclusive end stays separate.',
  'The local prepaid ledger supplies only recorded purchased-credit drawdowns and their corrections by service day. Closing liability reflects posted unused-credit refunds, expiry and rollover. Availability and cash may differ.',
  'External readings are caller assertions. No accounting entries or settlement verification.',
].join(' ')

function validate(input: JobRead, timezone: string, now: number) {
  const { from, to, cost, money } = input
  if (from >= to || to > localDate(now, timezone)) throw new ToolRefusal('invalid_arguments', 'Choose completed local days with an exclusive end.')
  if (input.useNectarPrepaid && (money?.earned !== undefined || money?.unusedCredit !== undefined)) {
    throw new ToolRefusal('invalid_arguments', 'Choose one source for earned work and unused credit.')
  }
  if (!cost) return
  const checked = Date.parse(cost.checkedAt)
  if (!Number.isFinite(checked) || checked > now || cost.from >= cost.to || cost.to > localDate(checked, timezone)) {
    throw new ToolRefusal('invalid_arguments', 'Check cost after its coverage ends and no later than now.')
  }
  if ((cost.all !== undefined) === (cost.paid !== undefined || cost.free !== undefined)
    || (cost.basis === 'average' && (cost.paidJobs !== undefined || cost.freeJobs !== undefined))) {
    throw new ToolRefusal('invalid_arguments', 'Give one pooled amount or separate paid and/or free amounts. Supply coverage counts only for bills.')
  }
}

// Use one snapshot, with no joins that multiply ledger entries. SUM over no
// evidence stays null. A grant or breakage is never a job or a service draw.
async function purchasedCredit(env: Bindings, { from, to, currency }: JobRead): Promise<PrepaidTotals> {
  const realOnly = await countsRealMoneyOnly(env)
  const totals = await env.DB.prepare(`SELECT
    SUM(CASE WHEN l.service_date >= ? AND COALESCE(l.correction_kind,l.kind)='drawdown' THEN l.recognition_cents END) earned,
    SUM(l.liability_cents) unused
    FROM nc_prepaid_ledger l JOIN nc_prepaid_grants g ON g.id=l.grant_id
    JOIN nc_invoices i ON i.id=g.purchase_invoice_id
    JOIN nc_subscriptions s ON s.id=g.subscription_id JOIN nc_customers c ON c.id=g.customer_id
    JOIN nc_prepaid_funding_intents f ON f.id=g.funding_id
    WHERE g.source='purchase' AND i.currency=? AND i.status='issued' AND l.service_date<?
      AND s.billing_mode='live' AND c.erased_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (c.id,s.id,i.id,l.invoice_id,g.id,l.id))
      ${realOnly ? `AND f.payment_id NOT IN (${testPayments})` : ''}`)
    .bind(from, currency, to).first<{ earned: number | null; unused: number | null }>()
  if (!totals || Object.values(totals).some(n => n !== null && !Number.isSafeInteger(n)) || (totals.unused ?? 0) < 0) {
    throw new ToolRefusal('book_read_unavailable', 'Cannot verify the prepaid ledger.')
  }
  return { ...totals, testPayments: realOnly ? 'excluded' : 'included' }
}

async function evidence(env: Bindings, ctx: ToolContext, args: Record<string, unknown>) {
  await requireBillingRead(env, ctx, jobScope)
  const snapshot = await billingSnapshot(env)
  if (!snapshot.timezone) throw new ToolRefusal('business_not_configured', 'Set the billing timezone before comparing local periods.')
  const now = clockInstant(env), input = args as JobRead
  validate(input, snapshot.timezone, now)
  const asOf = localDate(now, snapshot.timezone)
  const id = await billingTarget(env, ctx, snapshot, { kind, args, asOf, definition })
  return { ...snapshot, timezone: snapshot.timezone, asOf, id, input }
}

export const jobCost = (env: Bindings) => defineTool({
  name: 'nectar.jobs.cost', title: 'Check paid and free job costs and earnings', scope: jobScope,
  readOnly: true, untrusted: true, classes: ['sensitive'], clauses: ['CAT-004', 'RPT-002'],
  description: 'Use completed billing days. Supply product counts, costs and outside money even when all sales happen elsewhere. Omit unknowns and state known zeros. ' + definition,
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['from', 'to', 'currency'],
    properties: {
      ...window, currency,
      jobs: { ...closed({ source, paid: count, free: count }), required: ['source'], description: 'Completed paid and free jobs in this period.' },
      cost: { ...closed(reading), required: costRequired,
        description: 'Average cost per job or actual bill total. Use all or split into paid and free. For bills include covered paidJobs and freeJobs. checkedAt is an instant after coverage.' },
      money: { ...closed({ source, currency, status, earned: amount, refunds: amount, cardFees: amount, unusedCredit: amount }),
        required: ['source', 'currency', 'status'], description: 'External period gross work earned excluding tax, refunds of earned work, net card fees allocated to that work and closing unused credit. Exclude credit sales, refunds of unused credit and amounts already reversed in earnings.' },
      useNectarPrepaid: { ...flag, description: 'Only when all paid work here is the company’s recorded prepaid draws in this currency. Replaces external earned and unusedCredit. Still supply work refunds and allocated fees.' },
    },
  },
  outputSchema: closed({
    ...window, timezone: text, asOf: date, currency, definition: text,
    jobSource: { anyOf: [source, { type: 'null' }] }, paidJobs: jobs, freeJobs: jobs,
    externalMoneySource: { anyOf: [source, { type: 'null' }] }, externalMoneyCurrency: { enum: [...BILLING_CURRENCIES, null] },
    earningsBasis: { enum: ['nectar_prepaid', 'external'] },
    prepaidTestPayments: { enum: ['included', 'excluded', null] },
    earned: figure, refunds: figure, cardFees: figure, unusedCredit: figure, afterFees: figure, remainder: figure,
    cost: { anyOf: [{ ...closed({ ...reading, stale: flag }), required: [...costRequired, 'stale'] }, { type: 'null' }] },
    totalCost: figure, perJob: figure, paidCost: figure, freeCost: figure, paidPerJob: figure, freePerJob: figure,
  }),
  classify: () => [{ class: 'sensitive', facts: { kind, measure: 1 } }],
  async target(args, ctx) {
    return { kind, id: (await evidence(env, ctx, args)).id }
  },
  async run(args, ctx) {
    const basis = await evidence(env, ctx, args)
    await checkBillingTarget(env, ctx, basis.id)
    const { input, timezone, asOf } = basis
    const prepaid = input.useNectarPrepaid ? await purchasedCredit(env, input) : undefined
    const result = jobReport(input, timezone, asOf, prepaid)
    await confirmBillingRead(env, ctx, jobScope, basis)
    if (localDate(clockInstant(env), timezone) !== asOf) throw changed()
    return { result: { ...result, definition } }
  },
})
