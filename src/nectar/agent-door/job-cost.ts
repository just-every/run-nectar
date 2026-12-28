import type { Bindings } from '../../auth.server'
import { defineTool, ToolRefusal, type ToolContext } from '../../modules/agent-door/index.ts'
import { clockInstant } from '../clock'
import { BILLING_CURRENCIES } from '../currency'
import { localDate, zonedStart } from '../dates'
import { jobReport, type JobRead, type PrepaidTotals } from '../job-cost'
import { countsRealMoneyOnly, testPayments } from '../payment-mode'
import { serviceEndSql } from '../renewal-sql'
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
  'For purchased credit, prepaidActivity.recordedDraws shows draws posted so far for these service days, including signed corrections. Usage events cannot establish unbilled job counts.',
  'If any funded customer has a time-weighted price in this currency during the period, earned, afterFees, remainder and unusedCredit are unknown (time_weighted_meter) even after issue. An earlier price alone affects only unusedCredit. Omit useNectarPrepaid and supply reconciled outside earnings and credit instead.',
  'Unissued usage in the period leaves earned, afterFees and remainder unknown (unissued_usage). Any unissued usage before the exclusive end leaves unusedCredit unknown, including usage before the period.',
  'Usage charges left on a service bill after draws also prevent an earnings total (uncovered_usage). For mixed payments, chargebacks or unreconciled corrections use one complete outside reading. Nectar cannot detect all gaps.',
  'Unused credit reflects posted refunds, expiry and rollover. External readings are caller assertions. No price changes, accounting entries or settlement verification.',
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

// Aggregate each ledger entry and each event once, even with several grants
// per customer. Usage belongs to a customer, with no guaranteed job mapping.
async function purchasedCredit(env: Bindings, { from, to, currency }: JobRead, timezone: string): Promise<PrepaidTotals> {
  const realOnly = await countsRealMoneyOnly(env)
  const metered = "('usage','late_usage','overage','metric_usage','prepaid_drawdown')"
  const totals = await env.DB.prepare(`WITH ledger AS (
    SELECT g.customer_id, l.invoice_id, l.service_date,
      COALESCE(l.correction_kind,l.kind) AS kind, l.recognition_cents, l.liability_cents
    FROM nc_prepaid_ledger l JOIN nc_prepaid_grants g ON g.id=l.grant_id
    JOIN nc_invoices i ON i.id=g.purchase_invoice_id
    JOIN nc_subscriptions s ON s.id=g.subscription_id JOIN nc_customers c ON c.id=g.customer_id
    JOIN nc_prepaid_funding_intents f ON f.id=g.funding_id
    WHERE g.source='purchase' AND i.currency=?1 AND i.status='issued' AND l.service_date<?2
      AND s.billing_mode='live' AND c.erased_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (c.id,s.id,i.id,l.invoice_id,g.id,l.id))
      ${realOnly ? `AND f.payment_id NOT IN (${testPayments})` : ''}
  ), funded AS (
    SELECT customer_id, MIN(service_date) AS since FROM ledger GROUP BY customer_id
  ), timed AS (
    -- A reading can carry across bills and change an issued period. Check
    -- the price's effective dates, without trying to rate the customer's time.
    SELECT MAX(f.since, s.start_date, COALESCE(s.cutover_start,''), COALESCE(s.trial_end,''), t.effective_from) AS start,
      MIN(?2, ${serviceEndSql()}, COALESCE(t.effective_to,?2)) AS end
    FROM funded f JOIN nc_subscriptions s ON s.customer_id=f.customer_id
    JOIN nc_items t ON t.subscription_id=s.id JOIN nc_prices p ON p.id=t.price_id
    JOIN nc_meters m ON m.id=p.meter_id
    WHERE s.billing_mode='live' AND p.currency=?1 AND json_extract(m.metric_plan_json,'$.aggregation')='time_weighted'
      AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (s.id,t.id))
  ), events AS (
    SELECT u.occurred_at, u.invoice_id FROM nc_usage_events u
    WHERE u.customer_id IN (SELECT customer_id FROM ledger)
      AND u.status='active' AND u.occurred_at<?3 AND (u.invoice_id IS NULL OR u.occurred_at>=?4)
      AND NOT EXISTS(SELECT 1 FROM nc_usage_voids v WHERE v.event_id=u.event_id)
      AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (u.id,u.invoice_id))
  ), bills AS (
    -- A bill can exceed the credit. Check its metered lines after any
    -- approved correction, without treating tax or a fixed fee as job cost.
    SELECT i.id, (SELECT lines_json FROM nc_usage_replays WHERE invoice_id=i.id ORDER BY id DESC LIMIT 1) AS revised
    FROM nc_invoices i JOIN nc_subscriptions s ON s.id=i.subscription_id
    WHERE i.status='issued' AND i.currency=?1 AND s.billing_mode='live'
      AND i.customer_id IN (SELECT customer_id FROM ledger)
      AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (s.id,i.id))
      AND i.id IN (
        SELECT invoice_id FROM ledger WHERE kind='drawdown' AND service_date>=?5
        UNION SELECT invoice_id FROM events WHERE invoice_id IS NOT NULL
        UNION SELECT r.invoice_id FROM nc_usage_replays r JOIN nc_invoices original ON original.id=r.invoice_id
          WHERE r.correction_id IN (SELECT invoice_id FROM events)
            AND original.period_start<?2 AND original.period_end>?5
      )
  )
  SELECT SUM(CASE WHEN service_date>=?5 AND kind='drawdown' THEN recognition_cents END) AS draws,
    SUM(liability_cents) AS unused,
    EXISTS(SELECT 1 FROM timed WHERE start<end AND end>?5) AS timeWeighted,
    EXISTS(SELECT 1 FROM timed WHERE start<end AND start<?5) AS earlierTimeWeighted,
    (SELECT COUNT(*) FROM events WHERE invoice_id IS NULL AND occurred_at>=?4) AS unissued,
    (SELECT COUNT(*) FROM events WHERE invoice_id IS NULL AND occurred_at<?4) AS earlier,
    EXISTS(SELECT 1 FROM bills WHERE CASE WHEN revised IS NULL THEN
      (SELECT SUM(amount_cents) FROM nc_invoice_lines WHERE invoice_id=bills.id AND kind IN ${metered})
      ELSE (SELECT SUM(json_extract(value,'$.amountCents')) FROM json_each(revised)
        WHERE json_extract(value,'$.kind') IN ${metered}) END > 0) AS uncovered
    FROM ledger`)
    .bind(currency, to, zonedStart(to, timezone), zonedStart(from, timezone), from)
    .first<Omit<PrepaidTotals, 'testPayments'>>()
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
      useNectarPrepaid: { ...flag, description: 'Only when purchased credit covers all paid work in this currency. For time-weighted meters supply outside earnings instead. Replaces external earned and unusedCredit. Still supply work refunds and allocated fees.' },
    },
  },
  outputSchema: closed({
    ...window, timezone: text, asOf: date, currency, definition: text,
    jobSource: { anyOf: [source, { type: 'null' }] }, paidJobs: jobs, freeJobs: jobs,
    externalMoneySource: { anyOf: [source, { type: 'null' }] }, externalMoneyCurrency: { enum: [...BILLING_CURRENCIES, null] },
    earningsBasis: { enum: ['nectar_prepaid', 'external'] },
    prepaidTestPayments: { enum: ['included', 'excluded', null] },
    prepaidActivity: { anyOf: [closed({
      recordedDraws: figure, unissuedUsageEvents: count, earlierUnissuedUsageEvents: count, unbilledJobs: missing,
    }), { type: 'null' }] },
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
    const prepaid = input.useNectarPrepaid ? await purchasedCredit(env, input, timezone) : undefined
    const result = jobReport(input, timezone, asOf, prepaid)
    await confirmBillingRead(env, ctx, jobScope, basis)
    if (localDate(clockInstant(env), timezone) !== asOf) throw changed()
    return { result: { ...result, definition } }
  },
})
