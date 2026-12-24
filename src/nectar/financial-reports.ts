import { reportCurrency } from './currency'
import { cashRefunds, processorReportSources, processorReportSource } from './processor-reports'
import { processorCashReturnSources, processorCashReturnSource } from './processor-cash-return-report'
import { translateReportAmount, translateReportComponents, invoiceTaxReporting, creditTaxReporting, reportingTotal } from './currency-report-translation'
import { balanceFinancialSources, balanceSourceComponents } from './financial-balance'
import { sharedCreditNotes } from './shared-credit-custody'
import { writeOffTaxEntries, writeOffTaxSource } from './write-off-tax'
import { prepaidRefundFinancialSources, refundReportComponents, type PrepaidReportRefund } from './financial-refunds'
import { historicalContributions, historicalReportSource } from './movein/history-reports'
// Financial contributions use recorded ledger values or the real invoice engine.
// Unbilled calculations are live read snapshots, never issued-invoice evidence.
import type { Bindings } from '../auth.server'
import { canRead, requireRead, type Actor } from './actor'
import { requireBusiness, type Business } from './business'
import { billingAnchor, billingPeriodContaining, dueBillingWindows, MONTHLY_ARREARS, type BillingWindow } from './billing-calendar'
import { unissuedBillingWindows } from './billing-components'
import { selectBillingComponents } from './billing-composition'
import { subscriptionCalendar } from './billing-plan'
import { all, fingerprint, insist, one, parseJson, readsTogether, type Row } from './core'
import { addDays, addMonths, isMonth, localDate, periodStartingIn, today, zonedStart } from './dates'
import { decimalText, micros } from './decimal'
import { ratingInputs } from './inputs'
import { rate, type EventIn, type Exception, type Line, type RatingInput } from './rating'
import { prepaidFinancialSources, type PrepaidReportBalance } from './financial-prepaid'
import { clockInstant } from './clock'
import { erasedVoids, type ErasedVoid } from './erased-voids'
import type { Report, ReportComponent, ReportEntry, ReportInvoice, UnbilledAmounts } from './reports'

export type FinancialReportMetric = 'credits' | 'tax' | 'unbilled' | 'credit-balances' | 'refunds'
export interface FinancialReportEntry extends Omit<ReportEntry, 'sourceKind'> {
  sourceKind: 'invoice' | 'credit_note' | 'write_off' | 'write_off_recovery' | 'customer_balance' | 'subscription_period' | 'prepaid_grant' | 'prepaid_refund' | 'invoice_refund' | 'processor_refund' | 'processor_payment' | 'processor_settlement'
  grantId?: string
  prepaid?: PrepaidReportBalance
  creditId?: string
  subscriptionId?: string
  periodStart?: string
  periodEnd?: string
}
/** Unbilled usage that the total leaves out, for one meter of one service period. It has no amount: the erasure
 * removed what prices it, and nothing can be billed to its customer. */
export interface ReportExclusion {
  reason: 'customer_erased'
  sourceId: string; customerId: string; customerName: string; subscriptionId: string; periodStart: string; periodEnd: string
  meterId: string; meter: string; unitLabel: string; usageRecords: number; quantity: string; amountCents: null
  /** Set when an erasure up to 0.1.48 left open whether some of these records had been voided. */
  uncertainRecords?: number
}
export interface FinancialReport extends Omit<Report, 'metric' | 'entries'> {
  metric: FinancialReportMetric
  entries: FinancialReportEntry[]
}
export interface UnbilledReportLine extends Line {
  lineId: string
  eventIds: string[]
  contextEventIds: string[]
  events: EventIn[]
  href: string
}
export interface UnbilledReportEvidence {
  subscriptionId: string
  subscriptionHref: string
  usageHref: string
  period: { start: string; end: string }
  generatedAt: number
  lines: UnbilledReportLine[]
  events: EventIn[]
  eventIds: string[]
  exceptions: Exception[]
  calculation: { inputs: RatingInput; fingerprint: string; version: string }
}
export interface FinancialReportSource extends Omit<ReportInvoice, 'metric' | 'sourceKind'> {
  metric: FinancialReportMetric
  sourceKind: FinancialReportEntry['sourceKind']
  credit?: { id: string; number: string; invoiceId: string; amountCents: number; reason: string; issuedAt: number; issuedOn: string; issuedBy: string }
  unbilled?: UnbilledReportEvidence
  prepaid?: PrepaidReportBalance
  refund?: PrepaidReportRefund
  writeOff?: { id: string; recovery?: string; amountCents: number; taxCents: number; recordedAt: number }
  invoiceRefund?: Row
  calculation?: { inputs: Row; fingerprint: string; version: string; tax: unknown }
}

const USAGE = new Set(['usage', 'overage', 'metric_usage', 'late_usage', 'trial_usage', 'paused_usage'])
const DEFINITIONS: Record<FinancialReportMetric, { title: string; definition: string }> = {
  'credit-balances': {title:'Customer credit balances',definition:'Current monetary available credits, including purchased and promotional prepaid money, plus unconsumed paid unit consideration and carried numbered correction/cancellation credits less actual applications. Unit quantities remain separately typed by meter and are never added as money; promotional units carry zero paid liability. Only purchased prepaid value is a contract liability. The snapshot uses the current business date across source issue dates; the selected month labels its export, not historical month-end balances. Expired money is unavailable without mutating its ledger; unpaid expiry liability and pending settlement remain explicit in source evidence. Cash overpayments (the unallocated amount of a payment) and goodwill grants less their applications and returns are included; cash refunds of prepaid credit are reported separately.'},
  refunds: { title: 'Cash refunds', definition: 'Verified successful original-card invoice refunds, returns of wires and checks that a person recorded, and refunds of unused purchased prepaid value, shown as negative outflows by their actual refund date in the business billing timezone. Original invoices and gross receipts remain unchanged. Each invoice refund cites its payment, processor refund or bank reference, and numbered credit; each prepaid refund additionally cites its zero-revenue liability reversal. Processor-only successful refund balance transactions contribute once by processor refund reference. Successful returns of unapplied customer cash contribute by the first verified success observation, with that date identified in their source evidence. Pending, uncertain and failed refund results and balance credits are excluded. Revenue changes with the numbered credit, not with this cash: the revenue journal lists every refund and marks each one that has no credit yet.' },
  credits: {
    title: 'Issued credit notes',
    definition: 'Actual numbered credit notes created in the selected month in the business billing timezone, shown as positive credited amounts against their original invoices. Each note saves its amount before tax and the tax it gives back; an older ordinary note without saved tax changes no tax figure. Historical usage notes separately retain applied and carried customer credit. Prepaid liability credits for cash refunds appear separately in the cash refunds report. These are not cash refunds.',
  },
  tax: {
    title: 'Invoiced tax and attributed corrections',
    definition: 'Original tax amounts on invoices issued in the selected issue-date month, less the tax saved on credit notes issued that month. An ordinary credit note gives back tax in the ratio of its invoice. Older credit notes without saved tax do not adjust this total. The VAT or GST in a bad-debt write-off lowers the month it was written off, and a recovery raises the month it was recorded; the law may allow that relief only later. This is not net tax due, a filing calculation, or evidence of cash collection or tax remittance.',
  },
  unbilled: {
    title: 'Unbilled rated usage',
    definition: 'Current rated usage plus approved usage debits pending on the next invoice, before tax. The report covers begun, live, unissued service periods starting in the selected month. Each debit counts once in the month the last reviewed period ends, on the next bill due in arrears, even with no new usage. Drafts leave it pending until issue. Current usage includes late usage, exact metric pricing, allowances and lifecycle rules. Repeated previews of the same charge count once within this month. Snapshot metrics carry recorded state across the service period without forecasting new events. Excludes separate correcting invoices, base and seat charges, discounts, credits, minimum-commitment true-ups, one-time charges and tax. Shadow subscriptions and periods owned entirely by the previous biller are excluded. Erased customers cannot be billed. Their unbilled usage is listed separately by count and quantity in periods begun by the erasure. It has no amount because the erasure removed what priced it.',
  },
}

async function selection(env: Bindings, metric: string, url: URL) {
  insist(Object.hasOwn(DEFINITIONS, metric), 'invalid_metric')
  for (const key of new Set(url.searchParams.keys())) insist(url.searchParams.getAll(key).length <= 1, `invalid_${key}`)
  const period = url.searchParams.get('period'), customer = url.searchParams.get('customer')
  insist(period === null || isMonth(period), 'invalid_period')
  insist(!url.searchParams.has('from') && !url.searchParams.has('to'), 'report_takes_a_month')
  insist(customer === null || /^[\w-]{1,100}$/.test(customer), 'invalid_customer')
  insist(!url.searchParams.has('bucket'), 'invalid_bucket')
  if (customer) insist(await one(env, 'SELECT id FROM nc_customers WHERE id = ?', customer), 'customer_not_found', 404)
  const business = await requireBusiness(env)
  return { metric: metric as FinancialReportMetric, month: period ?? today(business.timezone, clockInstant(env)).slice(0, 7), customer, business }
}

function sourceHref(metric: FinancialReportMetric, id: string, month: string, customer: string | null) {
  const query = new URLSearchParams({ period: month })
  if (customer) query.set('customer', customer)
  return `/app/reports/${metric}/${encodeURIComponent(id)}?${query}`
}

const stringIds = (value: unknown) => Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []

/** Service periods in billing order. An invoice for a fixed price billed in arrears can also collect
 * a pending debit. The fixed charge itself stays out of usage. */
async function usagePeriods(env: Bindings, sub: Row, month: string, hasDebit: boolean): Promise<{ period: { start: string; end: string }; window?: BillingWindow; fixedOnly?: boolean }[]> {
  const { basis, enabled } = await subscriptionCalendar(env, sub)
  if (!enabled) return [{ period: periodStartingIn(sub.anchor_day, month) }]
  const metered = new Set<string>(), ends = new Set<string>()
  const from = `${month}-01`, to = addMonths(from, 1), last = basis.subscription.endDate ?? basis.subscription.contractEndDate ?? '9999-12-31'
  const anchor = billingAnchor(basis)
  for (const item of basis.items) {
    const price = basis.prices[item.priceId], terms = price.billing ?? MONTHLY_ARREARS
    if (price.kind !== 'unit' && !(hasDebit && terms.timing === 'arrears')) continue
    if (price.kind === 'unit') metered.add(item.id)
    // An add-on's first service can begin this month within an interval that began last month.
    for (let period = billingPeriodContaining(anchor, terms, from); period.start < to; period = billingPeriodContaining(anchor, terms, period.end))
      ends.add(period.end < last ? period.end : last)
  }
  return [...ends].sort().flatMap(end => dueBillingWindows(basis, end, addDays(end, 1))).flatMap(due => {
    const keys = new Set(due.components.filter(component => metered.has(component.itemId)).map(component => component.key))
    const window = keys.size ? selectBillingComponents(due, keys) : hasDebit && due.terms.timing === 'arrears' ? due : undefined
    return window?.period.start.startsWith(month) ? [{ period: window.period, window, fixedOnly: !keys.size }] : []
  })
}

/** What an erased customer's service period still holds, by meter: unbilled records of the subscription's own service dates, since
 * its successor can use the same meter. A time-weighted metric also carries the state of earlier and of billed records into a period. */
async function erasedUsage(env: Bindings, business: Business, sub: Row, period: { start: string; end: string }, voids: Map<string, ErasedVoid>, window?: BillingWindow): Promise<ReportExclusion[]> {
  const items = window && [...new Set(window.components.map(component => component.itemId))]
  const from = sub.cutover_start > sub.start_date ? sub.cutover_start : sub.start_date, to = sub.end_date && sub.end_date < period.end ? sub.end_date : period.end
  const rows = (await all(env, `SELECT s.id,s.code,s.unit_label,e.id AS record,e.quantity,e.invoice_id FROM nc_usage_events e JOIN nc_meters s ON s.id=e.meter_id
    WHERE e.customer_id=? AND e.status='active' AND NOT EXISTS(SELECT 1 FROM nc_usage_voids v WHERE v.event_id=e.event_id) AND e.occurred_at<? AND EXISTS(SELECT 1 FROM nc_items i JOIN nc_prices p ON p.id=i.price_id JOIN nc_meters m ON m.id=p.meter_id
      WHERE i.subscription_id=? ${items ? 'AND i.id IN (SELECT value FROM json_each(?))' : ''} AND COALESCE(m.source_meter_id,m.id)=s.id
      AND (e.invoice_id IS NULL AND e.occurred_at>=? OR json_extract(m.metric_plan_json,'$.aggregation')='time_weighted')) ORDER BY s.code,s.id`,
  sub.customer_id, zonedStart(to, business.timezone), sub.id, ...(items ? [JSON.stringify(items)] : []), zonedStart(from, business.timezone))).filter(row => voids.get(row.record)?.status !== 'voided')
  return [...new Set(rows.map(row => row.id as string))].map(meterId => {
    const held = rows.filter(row => row.id === meterId), unbilled = held.filter(row => !row.invoice_id), uncertain = unbilled.filter(row => voids.has(row.record)).length
    return { reason: 'customer_erased', sourceId: `${sub.id}--${period.start}`, customerId: sub.customer_id, customerName: 'Erased customer', subscriptionId: sub.id,
      periodStart: period.start, periodEnd: period.end, meterId, meter: held[0].code, unitLabel: held[0].unit_label, usageRecords: unbilled.length,
      quantity: decimalText(unbilled.reduce((sum, row) => sum + micros(row.quantity, 'quantity', { negative: true }), 0n)), amountCents: null, ...(uncertain ? { uncertainRecords: uncertain } : {}) }
  })
}

/** Every open preview can carry the same next-invoice debits. Approval replayed through the latest issued
 * monthly period, including periods with zero change. Its exclusive end anchors the debits in just one report. */
async function correctionsDue(env: Bindings, month: string, customer: string | null) {
  const rows = await all<{ id: string; subscription: string; start: string }>(env, `SELECT c.id, c.subscription_id AS subscription, MAX(i.period_end) AS start
    FROM nc_usage_corrections c JOIN nc_usage_replays r ON r.correction_id=c.id
    JOIN nc_invoices i ON i.id=r.invoice_id AND i.subscription_id=c.subscription_id AND i.customer_id=c.customer_id
    JOIN nc_customers p ON p.id=c.customer_id
    WHERE c.status='approved' AND p.erased_at IS NULL AND COALESCE(c.currency,'USD')=p.currency
      AND c.id IN (SELECT correction_id FROM nc_usage_adjustments WHERE invoice_id IS NULL AND target_invoice_id IS NULL)
      ${customer ? 'AND c.customer_id=?' : ''}
    GROUP BY c.id HAVING substr(MAX(i.period_end),1,7)=?`, ...(customer ? [customer] : []), month)
  return { subscriptions: new Set(rows.map(r => r.subscription)), starts: new Map(rows.map(r => [r.id, r.start])) }
}

function unbilledAmounts(lines: Line[]): UnbilledAmounts {
  return { currentUsageCents: reportingTotal(lines.filter(line => USAGE.has(line.kind))),
    pendingCorrectionCents: reportingTotal(lines.filter(line => line.kind === 'usage_correction')) }
}

async function unbilledSources(source: Bindings, business: Business, month: string, customer: string | null) {
  // Plans are rated side by side, so what they read costs a run few queries however many have usage.
  const env = readsTogether(source), generatedAt = clockInstant(source), day = today(business.timezone, generatedAt)
  const excluded: ReportExclusion[] = []
  const subs = await all(env, `SELECT s.*, c.name AS customer_name, c.erased_at FROM nc_subscriptions s
    JOIN nc_customers c ON c.id = s.customer_id WHERE s.billing_mode = 'live'
    ${customer ? 'AND s.customer_id = ?' : ''} ORDER BY c.name, s.created_at, s.id`, ...(customer ? [customer] : []))
  const [voids, debits] = await Promise.all([
    subs.some(sub => sub.erased_at) ? erasedVoids(env) : new Map<string, ErasedVoid>(),
    correctionsDue(env, month, customer),
  ])
  const periods = (await Promise.all(subs.map(async sub => {
    const windows = await usagePeriods(env, sub, month, debits.subscriptions.has(sub.id))
    return windows.map(({ period, window }) => {
      // A fixed bill carrying a debit can come and go. Keep the existing link on the first metered
      // period and distinguish any other cadence starting that day, even after one is issued.
      const first = windows.find(other => other.period.start === period.start && !other.fixedOnly)
      const suffix = window && window !== first?.window ? `--${window.terms.unit}-${window.terms.count}` : ''
      return { sub, period, window, id: `${sub.id}--${period.start}${suffix}`, suffix }
    })
  }))).flat()
  const rated = await Promise.all(periods.map(async ({ sub, period, window, id, suffix }) => {
    if (period.start > day || sub.start_date > day || sub.start_date >= period.end
      || sub.end_date && sub.end_date <= period.start
      || sub.cutover_start && (period.end <= sub.cutover_start || sub.cutover_start > day)) return null
    const issued = async () => window
      ? !(await unissuedBillingWindows(env, sub.id, [window])).length
      : one(env, "SELECT 1 FROM nc_invoices WHERE subscription_id = ? AND invoice_kind = 'recurring' AND period_start = ? AND status = 'issued'", sub.id, period.start)
    if (await issued()) return null
    // A bill run leaves an erased customer out too. No usage arrives after the erasure, so later periods hold nothing new to name.
    if (sub.erased_at) {
      if (period.start <= localDate(sub.erased_at, business.timezone)) excluded.push(...await erasedUsage(env, business, sub, period, voids, window))
      return null
    }
    const inputs = await ratingInputs(env, business, sub.id, period, undefined, window)
    const result = rate(inputs)
    // Issuance during the input reads must not return a second contribution.
    if (await issued()) return null
    return { sub, period, id, suffix, inputs, result }
  }))
  // Read in parallel, count in billing order. A later window can preview an earlier price's usage as late
  // and the same debit again. Keep all lines of the first window, including equal amounts and split prices.
  const sources = new Map<string, { entry: FinancialReportEntry; evidence: UnbilledReportEvidence }>()
  const counted = new Set<string>()
  for (const row of rated) {
    if (!row) continue
    const { sub, period, id, suffix, inputs, result } = row
    const href = sourceHref('unbilled', id, month, customer)
    const charge = (line: Line) => line.kind === 'usage_correction'
      ? `${line.evidence.correction}/${line.evidence.originalInvoice}`
      : `${sub.id}/${line.priceId}/${line.periodStart}/${line.periodEnd}`
    const lines: UnbilledReportLine[] = result.lines.flatMap((line, index) => {
      const correction = line.kind === 'usage_correction'
      if (!correction && !USAGE.has(line.kind)) return []
      if (counted.has(charge(line))) return []
      const eventIds = stringIds(line.evidence.eventIds), contextEventIds = stringIds(line.evidence.contextEventIds)
      // Historical ids cite the reviewed invoice. They are not fresh events in this period.
      if (correction) {
        const start = debits.starts.get(String(line.evidence.correction))
        if (!start || start > period.start) return []
        const lineId = `correction-${index + 1}`
        return [{ ...line, lineId, eventIds, contextEventIds, events: [], href: `${href}#${lineId}` }]
      }
      const wanted = new Set([...eventIds, ...contextEventIds]), lineId = `usage-${index + 1}`
      return [{ ...line, lineId, eventIds, contextEventIds, events: inputs.events.filter(event => wanted.has(event.eventId)), href: `${href}#${lineId}` }]
    })
    // An unrated/negative metric must remain inspectable rather than silently
    // disappearing as a zero total with no explanation or source evidence.
    if (!lines.length && !result.exceptions.some(error => error.code.startsWith('metric_') || error.code === 'unrated_usage')) continue
    for (const line of lines) counted.add(charge(line))
    const wanted = new Set(lines.filter(line => USAGE.has(line.kind)).flatMap(line => [...line.eventIds, ...line.contextEventIds]))
    const events = inputs.events.filter(event => wanted.has(event.eventId))
    const entry: FinancialReportEntry = { invoiceId: id, number: `${sub.external_id || sub.id} · ${period.start}${suffix ? ' to ' + period.end : ''}`,
      customerId: sub.customer_id, customerName: sub.customer_name, sourceKind: 'subscription_period',
      subscriptionId: sub.id, periodStart: period.start, periodEnd: period.end,
      ...unbilledAmounts(lines), amountCents: reportingTotal(lines), href }
    sources.set(id, { entry, evidence: { subscriptionId: sub.id, period, generatedAt, lines, events,
      eventIds: events.map(event => event.eventId), exceptions: result.exceptions,
      subscriptionHref: `/app/subscriptions/${encodeURIComponent(sub.id)}?preview_period=${inputs.billing?.dueDate.slice(0, 7) ?? month}#upcoming`,
      usageHref: `/app/usage?period=${month}`,
      calculation: { inputs, fingerprint: await fingerprint(inputs), version: inputs.version } } })
  }
  // Concurrent reads can finish in any order. Sort exclusions before freezing or exporting.
  const order = (row: ReportExclusion) => `${row.sourceId} ${row.meter} ${row.meterId}`
  return { sources, amounts: unbilledAmounts([...sources.values()].flatMap(source => source.evidence.lines)),
    excluded: excluded.sort((a, b) => order(a) < order(b) ? -1 : 1) }
}

/** Reads records, or gives back what one run already read under the same key. */
export type ReadOnce = <T>(read: () => Promise<T>, key: string) => Promise<T>

async function contributions(env: Bindings, metric: string, url: URL) {
  const currency = await reportCurrency(env, metric, url.searchParams.get('customer')), selected = await selection(env, metric, url)
  const { month, customer, business } = selected
  const usage = selected.metric === 'unbilled' ? await unbilledSources(env, business, month, customer) : null, unbilled = usage?.sources ?? null
  const prepaid = selected.metric === 'credit-balances' ? await prepaidFinancialSources(env, today(business.timezone, clockInstant(env)), customer, id => sourceHref(selected.metric, id, month, customer)) : null
  const refunds = selected.metric === 'refunds' ? await prepaidRefundFinancialSources(env, month, customer, today(business.timezone, clockInstant(env)), business.timezone, id => sourceHref('refunds', id, month, customer)) : null
  const cashReturns=selected.metric==='refunds'?await processorCashReturnSources(env,month,customer,today(business.timezone,clockInstant(env)),business.timezone,currency):null
  let entries: FinancialReportEntry[]
  if (refunds) {
    entries = [...refunds.values()].map(source => source.entry)
    const native = await all(env,`SELECT r.*,i.number,i.currency,c.name AS customer_name,c.erased_at FROM nc_invoice_refunds r
      JOIN (${cashRefunds}) f ON f.native_id=r.id
      JOIN nc_invoices i ON i.id=r.invoice_id JOIN nc_customers c ON c.id=r.customer_id
      WHERE r.completed_at>=? AND r.completed_at<? ${customer?'AND r.customer_id=?':''} ORDER BY r.completed_at,r.id`,
      zonedStart(`${month}-01`,business.timezone),zonedStart(addMonths(`${month}-01`,1),business.timezone),...(customer?[customer]:[]))
    entries.push(...await Promise.all(native.map(async row=>{
      const date=localDate(row.completed_at,business.timezone)
      return {invoiceId:row.id,number:`Refund ${row.number}`,customerId:row.customer_id,customerName:row.erased_at?'Erased customer':row.customer_name,...await translateReportAmount(env,row.currency,-row.amount_cents,date,currency),sourceKind:'invoice_refund' as const,sourceReference:row.refund_ref,date,href:sourceHref('refunds',row.id,month,customer)}
    })))
    const processor = await processorReportSources(env, 'refunds', month, customer, today(business.timezone, clockInstant(env)), business.timezone, currency)
    for (const entry of entries) {
      const evidence = processor.refunds.get(entry.invoiceId)
      if (!evidence) continue
      insist((entry.nativeAmountCents ?? entry.amountCents) === evidence.grossCents && evidence.currency === (entry.nativeCurrency ?? currency).toLowerCase(),'processor_refund_source_changed', 409)
      entry.processor = evidence
    }
    entries.push(...processor.entries)
    entries.push(...[...cashReturns!.values()].map(source=>source.entry as FinancialReportEntry))
  }
  else if (unbilled) entries = [...unbilled.values()].map(source => source.entry)
  else if(selected.metric==='credit-balances'){
    const rows=await all(env,`SELECT n.*,c.name AS customer_name,n.amount_cents-n.applied_cents-COALESCE((SELECT SUM(amount_cents) FROM nc_usage_credit_applications a WHERE a.credit_id=n.id),0) AS available
      FROM nc_credit_notes n JOIN nc_customers c ON c.id=n.customer_id WHERE (n.correction_id IS NOT NULL OR n.cancellation_id IS NOT NULL OR EXISTS(SELECT 1 FROM nc_invoice_refunds r WHERE r.id=n.invoice_refund_id AND r.status='completed' AND r.destination='balance')) AND NOT EXISTS(SELECT 1 FROM nc_prepaid_refund_credits x WHERE x.credit_id=n.id) ${customer?'AND n.customer_id=?':''} ORDER BY n.issued_at,n.id`,...(customer?[customer]:[]))
    entries=rows.filter(row=>row.available>0).map(row=>({invoiceId:row.id,creditId:row.id,number:row.number,customerId:row.customer_id,customerName:row.customer_name,amountCents:row.available,sourceKind:'credit_note',href:sourceHref(selected.metric,row.id,month,customer)}))
    entries.push(...[...prepaid!.values()].map(source => source.entry))
    entries.push(...(await balanceFinancialSources(env, customer, id => sourceHref(selected.metric, id, month, customer))) as FinancialReportEntry[])
  }
  else {
    const credits = selected.metric === 'credits'
    const rows = credits
      ? await all(env, `SELECT n.id, n.number, n.customer_id, n.amount_cents, n.currency, n.issued_at, c.name AS customer_name
          FROM nc_credit_notes n JOIN nc_customers c ON c.id = n.customer_id
          JOIN nc_invoices i ON i.id = n.invoice_id AND i.status = 'issued'
          WHERE n.issued_at >= ? AND n.issued_at < ? AND NOT EXISTS(SELECT 1 FROM nc_prepaid_refund_credits x WHERE x.credit_id=n.id) ${customer ? 'AND n.customer_id = ?' : ''}
          ORDER BY n.issued_at, c.name, n.number`, zonedStart(`${month}-01`, business.timezone), zonedStart(addMonths(`${month}-01`, 1), business.timezone), ...(customer ? [customer] : []))
      : await all(env, `SELECT i.id, i.number, i.customer_id, i.tax_cents AS amount_cents, i.currency, i.issue_date, i.total_cents, i.tax_cents, c.name AS customer_name
          FROM nc_invoices i JOIN nc_customers c ON c.id = i.customer_id
          WHERE i.status = 'issued' AND substr(i.issue_date, 1, 7) = ? ${customer ? 'AND i.customer_id = ?' : ''}
          ORDER BY c.name, i.number`, month, ...(customer ? [customer] : []))
    if(selected.metric==='tax')rows.push(...(await all(env,`SELECT n.id,n.number,n.customer_id,-n.tax_cents AS amount_cents,n.currency,n.issued_at,n.amount_cents AS credit_amount_cents,n.tax_cents,c.name AS customer_name FROM nc_credit_notes n JOIN nc_customers c ON c.id=n.customer_id WHERE n.tax_cents<>0 AND n.subtotal_cents+n.tax_cents=n.amount_cents AND n.issued_at>=? AND n.issued_at<? ${customer?'AND n.customer_id=?':''} ORDER BY n.issued_at,n.id`,zonedStart(`${month}-01`,business.timezone),zonedStart(addMonths(`${month}-01`,1),business.timezone),...(customer?[customer]:[]))).map(r=>({...r,attributedCredit:true})))
    entries = await Promise.all(rows.map(async row => ({ invoiceId: row.id, number: row.number, customerId: row.customer_id,
      customerName: row.customer_name, ...(credits
        ? await translateReportAmount(env, row.currency, row.amount_cents, localDate(row.issued_at, business.timezone), currency)
        : row.attributedCredit ? await creditTaxReporting(env, { ...row, amount_cents: row.credit_amount_cents }, localDate(row.issued_at, business.timezone), currency)
        : await invoiceTaxReporting(env, row, currency)),
      href: sourceHref(selected.metric, row.id, month, customer), sourceKind: credits||row.attributedCredit ? 'credit_note' : 'invoice',
      ...(credits||row.attributedCredit ? { creditId: row.id } : {}) })))
  }
  if (selected.metric === 'tax') entries.push(...await writeOffTaxEntries(env, { from: zonedStart(`${month}-01`, business.timezone), to: zonedStart(addMonths(`${month}-01`, 1), business.timezone), customer, timezone: business.timezone, currency }, id => sourceHref('tax', id, month, customer)))
  const historical=selected.metric === 'refunds' ? [] : await historicalContributions(env,selected.metric,month,customer,today(business.timezone),currency)
  entries.push(...historical.map(source=>source.entry as FinancialReportEntry))
  const report: FinancialReport = { metric: selected.metric, ...DEFINITIONS[selected.metric], period: month,
    totalCents: reportingTotal(entries), entries, ...(usage ? { ...usage.amounts, excluded: usage.excluded } : {}), ...(currency !== 'USD' || entries.some(entry => entry.reporting) ? { reportingCurrency: currency } : {}) }
  return { report, unbilled, prepaid, refunds, cashReturns, business }
}

/** Every contribution is sourced from actual ledger rows or exact rated usage lines. */
export async function financialReport(env: Bindings, actor: Actor, metric: string, url: URL, once: ReadOnce = read => read()): Promise<FinancialReport> {
  requireRead(actor, 'reports')
  return (await once(() => contributions(env, metric, url), `${metric}${url.search}`)).report
}

/** Source membership and its components are read together; filtered-out sources refuse. */
export async function financialReportSource(env: Bindings, actor: Actor, metric: string, sourceId: string, url: URL, once: ReadOnce = read => read()): Promise<FinancialReportSource> {
  requireRead(actor, 'reports')
  const { report, unbilled, prepaid, refunds, cashReturns, business } = await once(() => contributions(env, metric, url), `${metric}${url.search}`)
  const entry = report.entries.find(row => row.invoiceId === sourceId)
  insist(entry, 'report_invoice_not_found', 404)
  const cashReturn=cashReturns?.get(sourceId)
  if(cashReturn)return processorCashReturnSource(report,cashReturn,actor) as FinancialReportSource
  if (entry.sourceKind === 'processor_refund') return processorReportSource(report, entry, actor) as FinancialReportSource
  if (entry.sourceKind === 'invoice_refund') {
    const refund=await one(env,"SELECT id,invoice_id,customer_id,payment_id,amount_cents,refund_ref,credit_id,completed_at,quote_json FROM nc_invoice_refunds WHERE id=? AND status='completed' AND destination='original'",sourceId)
    insist(refund,'report_invoice_not_found',404)
    const {quote_json,...invoiceRefund}=refund
    return {...entry,metric:report.metric,title:report.title,definition:report.definition,period:report.period,totalCents:entry.amountCents,invoice:null,invoiceRefund,components:translateReportComponents(entry,[{kind:'invoice_cash_refund',label:parseJson<Row>(quote_json,{}).paymentReturn?'Recorded payment return':'Verified original card refund',amountCents:-refund.amount_cents,...(canRead(actor,'invoices')?{href:`/app/invoices/${refund.invoice_id}#recv`}:{})}])}
  }
  if (refunds) {
    const source = refunds.get(sourceId)!
    return { ...entry, metric: report.metric, title: report.title, definition: report.definition, period: report.period, totalCents: entry.amountCents, invoice: null, components: refundReportComponents(actor, source), refund: source.refund }
  }
  const historical=await historicalReportSource(env,report,sourceId,url,today(business.timezone),once)
  if(historical)return historical as FinancialReportSource
  const base = { ...entry, metric: report.metric, title: report.title, definition: report.definition, period: report.period }
  if (entry.sourceKind === 'customer_balance') {
    const components = (await balanceSourceComponents(env, sourceId)).map(component => canRead(actor, 'invoices') ? component : { ...component, href: undefined })
    insist(components.reduce((sum, row) => sum + row.amountCents, 0) === entry.amountCents, 'credit_balance_source_changed', 409)
    return { ...base, totalCents: entry.amountCents, invoice: null, components }
  }
  if (entry.sourceKind === 'prepaid_grant') {
    const source = prepaid!.get(sourceId)!
    const components = source.components.map(component => canRead(actor, 'subscriptions') && canRead(actor, 'invoices') ? component : { ...component, href: undefined })
    return { ...base, totalCents: entry.amountCents, invoice: null, components, prepaid: source.prepaid }
  }
  if (unbilled) {
    const evidence = unbilled.get(sourceId)!.evidence
    const components: ReportComponent[] = evidence.lines.map(line => ({ kind: line.kind, label: line.description,
      amountCents: line.amountCents, lineId: line.lineId, href: line.href }))
    return { ...base, totalCents: entry.amountCents, components, invoice: null, unbilled: evidence }
  }
  if (entry.sourceKind === 'write_off' || entry.sourceKind === 'write_off_recovery') {
    const { writeOff, invoice } = await writeOffTaxSource(env, sourceId)
    return { ...base, totalCents: entry.amountCents, writeOff, invoice: { id: invoice.id, number: invoice.number, customerId: invoice.customer_id, customerName: entry.customerName,
      subscriptionId: invoice.subscription_id, issueDate: invoice.issue_date, dueDate: invoice.due_date, periodStart: invoice.period_start, periodEnd: invoice.period_end,
      currency: invoice.currency, status: invoice.status, totalCents: invoice.total_cents, taxCents: invoice.tax_cents },
    components: [{ kind: entry.sourceKind, label: entry.sourceKind === 'write_off' ? `Tax in the write-off of invoice ${invoice.number}` : `Tax owed again on the recovery of invoice ${invoice.number}`,
      amountCents: entry.amountCents, ...(entry.reporting ? { nativeCurrency: entry.nativeCurrency, nativeAmountCents: entry.nativeAmountCents, reporting: entry.reporting } : {}), href: `/app/invoices/${encodeURIComponent(invoice.id)}#write-offs` }] }
  }
  const credit = entry.creditId ? (await sharedCreditNotes(env,'n.id=? AND n.customer_id=?',sourceId,entry.customerId))[0] : null
  insist(!entry.creditId || credit, 'report_invoice_not_found', 404)
  const invoiceId = credit ? credit.invoice_id : sourceId
  const invoice = await one(env, "SELECT * FROM nc_invoices WHERE id = ? AND customer_id = ? AND status = 'issued'", invoiceId, entry.customerId)
  insist(invoice, 'report_invoice_not_found', 404)
  const href = `/app/invoices/${encodeURIComponent(invoice.id)}`
  let components: ReportComponent[] = [{ kind: credit ? 'credit_note' : 'tax',
    label: credit ? `${credit.number}: ${credit.reason}` : `Original tax on invoice ${invoice.number}`,
    amountCents: entry.amountCents, ...(entry.reporting ? { nativeCurrency: entry.nativeCurrency, nativeAmountCents: entry.nativeAmountCents, reporting: entry.reporting } : {}), href: `${href}#${credit ? 'recv' : 'lines'}` }]
  if(report.metric==='credit-balances'&&credit){
    components=[{kind:'credit_note',label:`Full credit note ${credit.number}`,amountCents:credit.amount_cents,href:`${href}#credit-${credit.id}`},
      {kind:'original_credit_application',label:'Applied to the original invoice',amountCents:-credit.applied_cents,href:`${href}#recv`},
      ...(await all(env,'SELECT a.*,i.number FROM nc_usage_credit_applications a JOIN nc_invoices i ON i.id=a.invoice_id WHERE a.credit_id=? ORDER BY a.applied_at,a.id',credit.id)).map(a=>({kind:'credit_application',label:`Applied to invoice ${a.number}`,amountCents:-a.amount_cents,href:`/app/invoices/${a.invoice_id}#recv`}))]
    insist(components.reduce((n,c)=>n+c.amountCents,0)===entry.amountCents,'credit_balance_source_changed',409)
  }
  const saved = parseJson<Row>(invoice.calculation_json, {})
  return { ...base, totalCents: entry.amountCents, components,
    invoice: { id: invoice.id, number: invoice.number, customerId: invoice.customer_id, customerName: entry.customerName,
      subscriptionId: invoice.subscription_id, issueDate: invoice.issue_date, dueDate: invoice.due_date,
      periodStart: invoice.period_start, periodEnd: invoice.period_end, currency: invoice.currency,
      status: invoice.status, totalCents: invoice.total_cents, taxCents: invoice.tax_cents },
    ...(credit ? { credit: { id: credit.id, number: credit.number, invoiceId: invoice.id, amountCents: credit.amount_cents,
      reason: credit.reason, issuedAt: credit.issued_at, issuedOn: localDate(credit.issued_at, business.timezone), issuedBy: credit.issued_by } }
      : { calculation: { inputs: saved.inputs, fingerprint: saved.fingerprint ?? invoice.source_fingerprint,
        version: saved.version ?? invoice.calc_version, tax: saved.tax } }) }
}

/** The tax a credit saved when it was issued. Older ordinary credits saved none, so theirs stays unknown. */
export function attributedCreditTax(credit: Row): number | null {
  return Number.isSafeInteger(credit.subtotal_cents) && Number.isSafeInteger(credit.tax_cents)
    && credit.subtotal_cents + credit.tax_cents === credit.amount_cents ? credit.tax_cents : null
}
