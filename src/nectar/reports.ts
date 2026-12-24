import { isNormalizedMetric, normalizedReport, normalizedReportSource } from './normalized-reports'
import { reportCurrency, type BillingCurrency } from './currency'
import { processorReportSources, processorReportSource, type ProcessorReportEvidence } from './processor-reports'
import { translateReportAmount, translateReportComponents, reportingTotal, type ReportCurrencyEvidence } from './currency-report-translation'
import { intervalRecurringEntries } from './interval-reports'
import { historicalMrrSeries, type HistoricalMrrMonth } from './movein/history-metrics'
import { historicalContributions, historicalReportSource } from './movein/history-reports'
import { financialReport, financialReportSource, type ReadOnce, type ReportExclusion, type UnbilledReportEvidence } from './financial-reports'
// Issued-invoice and recorded-receipt reports. Every total has the same source contributions and
// signed detail components in the API and the operator pages.
import type { Bindings } from '../auth.server'
import { requireRead, type Actor } from './actor'
import { invoiceRecord } from './billruns'
import { requireBusiness } from './business'
import { all, insist, one, type Row } from './core'
import { clockInstant } from './clock'
import { daysBetween, isMonth, today } from './dates'
import { openInvoices } from './receivables'

export type ReportMetric = 'normalized-mrr' | 'normalized-arr' | 'mrr' | 'billings' | 'ar' | 'collections' | 'credits' | 'tax' | 'unbilled' | 'credit-balances' | 'refunds' | 'settlements'
/** Present on new unbilled reports and their sources. Earlier snapshots keep their original figures. */
export interface UnbilledAmounts {
  currentUsageCents: number
  pendingCorrectionCents: number
}
export interface ReportEntry extends ReportCurrencyEvidence, Partial<UnbilledAmounts> {
  // invoiceId is the report source id; collections use the payment id here
  // for the shared detail route and identify it explicitly with sourceKind.
  sourcePath?: string
  sourceProvider?: string; sourceReference?: string; date?: string
  invoiceId: string; number: string; customerId: string; customerName: string; amountCents: number; href: string
  sourceKind?: 'invoice' | 'payment' | 'customer_balance' | 'credit_note' | 'write_off' | 'write_off_recovery' | 'subscription_period' | 'prepaid_grant' | 'prepaid_refund' | 'invoice_refund' | 'processor_payment' | 'processor_settlement' | 'processor_refund'; paymentId?: string
  processor?: ProcessorReportEvidence
  prepaid?: import('./financial-prepaid').PrepaidReportBalance
  refund?: import('./financial-refunds').PrepaidReportRefund
}
export interface Report extends Partial<UnbilledAmounts> {
  filterOptions?: { plans: { value: string; label: string }[]; segments: { value: string; label: string }[]; entities: { value: string; label: string }[] }
  saas?: import('./saas-metrics').SaasMetrics
  /** Moved-in subscriptions without retained creation events: earlier months are unknown. Those still billed by Stripe count as last captured. */
  knownFrom?: { month: string; stillInStripe: number }
  filters?: { customer: string | null; plan: string | null; segment: string | null; entity: string | null }
  /** The currency of every amount here. Absent where a USD company's records needed no conversion. */
  reportingCurrency?: BillingCurrency
  /** What the unbilled total leaves out. Empty when it leaves out nothing; absent in reports frozen before Nectar recorded it. */
  excluded?: ReportExclusion[]
  metric: ReportMetric; title: string; definition: string; period: string; totalCents: number; entries: ReportEntry[]; series?:HistoricalMrrMonth[]
}
export interface ReportComponent extends ReportCurrencyEvidence { kind: string; label: string; amountCents: number; lineId?: string; href?: string }
export interface ReportPayment {
  id: string; reference: string; number: string; receivedOn: string; method: string; evidence: string
  customerId: string; customerName: string; currency?: string; amountCents: number; recordedAt: number; recordedBy: string
}
export interface ReportInvoice extends ReportEntry {
  normalized?: { policyVersion: string; snapshot: import('./normalized-metrics').NormalizedSnapshot; source: { provider: string; reference: string; href: string }; subscriptionHref: string }
  historical?: {provider:string;reference:string;href:string;original:Row}
  unbilled?: UnbilledReportEvidence
  credit?: {id:string;number:string;invoiceId:string;amountCents:number;reason:string;issuedAt:number;issuedOn:string;issuedBy:string}
  reportingCurrency?: BillingCurrency
  metric: ReportMetric; title: string; definition: string; period: string; totalCents: number; components: ReportComponent[]
  payment?: ReportPayment
  invoice: {
    id: string; number: string; customerId: string; customerName: string; subscriptionId: string | null
    issueDate: string; dueDate: string; periodStart: string; periodEnd: string; currency: string
    status: string; totalCents: number; taxCents: number
  } | null
}

const RECURRING = new Set(['flat', 'seat', 'usage', 'overage', 'metric_usage', 'discount', 'cancellation_credit'])
const BUCKETS = new Set(['current', '1-30', '31-60', '61-90', '90+', 'overdue'])
const DEFINITIONS: Record<Exclude<ReportMetric,'normalized-mrr'|'normalized-arr'|'credits'|'tax'|'unbilled'|'credit-balances'|'refunds'>, { title: string; definition: string }> = {
  mrr: {
    title: 'Billed monthly recurring revenue',
    definition: 'Billed monthly recurring revenue for subscription periods starting in the selected month: issued flat, seat, metered usage, recurring discount and cancellation-credit lines, including actual proration. Excludes late usage, one-time charges, fixed credits, credit notes and tax. Native invoices use the current monthly catalogue; retained Stripe recurring lines contribute over their original service months, including annual fees allocated across twelve months. It is not a normalized current subscription run rate.',
  },
  billings: {
    title: 'Billings',
    definition: 'All original lines and tax on invoices issued in the selected calendar month. Later credit notes and payments do not change billings. Retained Stripe invoices use their original finalized date and source-labelled amounts.',
  },
  ar: {
    title: 'Accounts receivable',
    definition: 'Current positive remaining balances of issued invoices: original lines plus tax, less actual credit notes and payment allocations. Ageing uses the due date and today in the business billing timezone. This is a current balance, not a historical month-end snapshot.',
  },
  collections: {
    title: 'Collections',
    definition: 'Recorded external payments received in the selected month up to today in the business billing timezone, by their received-on date. Includes allocated and unallocated receipts. Allocations show which invoices a receipt pays. Owner-confirmed native card captures and authorized prepaid top-ups contribute their recorded captured amount; manually recorded receipts retain their external evidence custody. Retained successful Stripe charges contribute their original gross received amount. Verified refunds are separate negative cash outflows in the refund report. Processor charge and payment balance transactions contribute their gross amount once, with existing receipts retaining custody. Processor availability and fees appear separately in Settlements; no bank settlement is inferred.',
  },
  settlements: {
    title: 'Processor settlements',
    definition: 'Available processor charge and payment balance transactions, by their available-on date in the business billing timezone. Each contribution is original gross payment less the actual processor fee, with exact native-currency and daily USD valuation evidence. Pending transactions, refunds, disputes, adjustments and payouts are excluded. This is processor balance availability, not confirmation of a bank deposit; gross receipts retain their own Collections custody.',
  },
}

function filters(metric: string, url: URL) {
  insist(Object.hasOwn(DEFINITIONS, metric), 'invalid_metric')
  for (const key of ['period', 'customer', 'bucket']) insist(url.searchParams.getAll(key).length <= 1, `invalid_${key}`)
  const period = url.searchParams.get('period'), customer = url.searchParams.get('customer'), bucket = url.searchParams.get('bucket')
  insist(period === null || isMonth(period), 'invalid_period')
  insist(!url.searchParams.has('from') && !url.searchParams.has('to'), 'report_takes_a_month')
  insist(customer === null || /^[\w-]{1,100}$/.test(customer), 'invalid_customer')
  insist(bucket === null || (metric === 'ar' && BUCKETS.has(bucket)), 'invalid_bucket')
  return { metric: metric as ReportMetric, period, customer, bucket }
}

function inBucket(due: string, day: string, selected: string | null) {
  const days = daysBetween(due, day)
  const bucket = days <= 0 ? 'current' : days <= 30 ? '1-30' : days <= 60 ? '31-60' : days <= 90 ? '61-90' : '90+'
  return !selected || (selected === 'overdue' ? days > 0 : bucket === selected)
}

/** Reads contributions without inventing recurring amounts or allocating AR to individual lines. */
export async function report(env: Bindings, actor: Actor, metric: string, url: URL, once: ReadOnce = read => read()): Promise<Report> {
  requireRead(actor, 'reports')
  if (isNormalizedMetric(metric)) return await normalizedReport(env, actor, metric, url)
  if (['credits','tax','unbilled','credit-balances','refunds'].includes(metric)) return await financialReport(env,actor,metric,url,once)
  return await once(() => billedReport(env, metric, url), `${metric}${url.search}`)
}
async function billedReport(env: Bindings, metric: string, url: URL): Promise<Report> {
  const currency = await reportCurrency(env, metric, url.searchParams.get('customer'))
  const selected = filters(metric, url)
  const business = await requireBusiness(env)
  const day = today(business.timezone, clockInstant(env))
  const month = selected.period ?? day.slice(0, 7)
  let rows: Row[]
  if (selected.metric === 'settlements') {
    rows = []
  } else if (selected.metric === 'ar') {
    rows = (await openInvoices(env, selected.customer ?? undefined))
      .filter(row => inBucket(row.due_date, day, selected.bucket))
      .map(row => ({ ...row, amount_cents: row.balance_cents }))
  } else if (selected.metric === 'collections') {
    rows = await all(env, `SELECT p.id, p.reference AS number, p.customer_id, c.name AS customer_name, p.amount_cents, p.currency, p.received_on
      FROM nc_payments p JOIN nc_customers c ON c.id = p.customer_id
      WHERE substr(p.received_on, 1, 7) = ? AND p.received_on <= ? ${selected.customer ? 'AND p.customer_id = ?' : ''}
      ORDER BY p.received_on, c.name, p.reference`, month, day, ...(selected.customer ? [selected.customer] : []))
  } else {
    const mrr = selected.metric === 'mrr'
    rows = await all(env, `SELECT i.id, i.number, i.customer_id, i.currency, i.issue_date, c.name AS customer_name,
      ${mrr ? 'SUM(l.amount_cents)' : 'COALESCE(SUM(l.amount_cents), 0) + i.tax_cents'} AS amount_cents
      FROM nc_invoices i JOIN nc_customers c ON c.id = i.customer_id
      ${mrr ? 'JOIN' : 'LEFT JOIN'} nc_invoice_lines l ON l.invoice_id = i.id
      ${mrr ? "AND l.kind IN ('flat', 'seat', 'usage', 'overage', 'metric_usage', 'discount', 'cancellation_credit')" : ''}
      WHERE i.status = 'issued' AND substr(i.${mrr ? 'period_start' : 'issue_date'}, 1, 7) = ?
      ${mrr ? "AND i.invoice_kind = 'recurring' AND i.subscription_id IS NOT NULL AND i.billing_key='legacy-monthly-arrears'" : ''}
      ${selected.customer ? 'AND i.customer_id = ?' : ''}
      GROUP BY i.id ORDER BY c.name, i.number`, month, ...(selected.customer ? [selected.customer] : []))
  }
  if(selected.metric==='mrr') {
    const intervals=await intervalRecurringEntries(env,month,selected.customer),grouped=new Map<string,Row>()
    for(const row of intervals){const entry=grouped.get(row.invoice_id)??{id:row.invoice_id,number:row.number,customer_id:row.customer_id,customer_name:row.customer_name,amount_cents:0};entry.amount_cents+=row.amount_cents;grouped.set(row.invoice_id,entry)}
    rows.push(...grouped.values())
  }
  const linkMonth = selected.metric === 'ar' ? day.slice(0, 7) : month
  const query = new URLSearchParams({ period: linkMonth })
  if (selected.customer) query.set('customer', selected.customer)
  if (selected.bucket) query.set('bucket', selected.bucket)
  const entries: ReportEntry[] = await Promise.all(rows.map(async row => ({
    invoiceId: row.id, number: row.number, customerId: row.customer_id, customerName: row.customer_name,
    ...(selected.metric === 'billings' || selected.metric === 'collections'
      ? await translateReportAmount(env, row.currency, row.amount_cents, selected.metric === 'billings' ? row.issue_date : row.received_on, currency)
      : { amountCents: row.amount_cents }), href: `/app/reports/${selected.metric}/${encodeURIComponent(row.id)}?${query}`,
    ...(selected.metric === 'collections' ? { sourceKind: 'payment' as const, paymentId: row.id } : {}),
  })))
  if (selected.metric === 'collections' || selected.metric === 'settlements') {
    const processor = await processorReportSources(env, selected.metric, month, selected.customer, day, business.timezone, currency)
    for (const entry of entries) {
      const evidence = processor.receipts.get(entry.invoiceId)
      if (!evidence) continue
      insist((entry.nativeAmountCents ?? entry.amountCents) === evidence.grossCents && (entry.nativeCurrency ?? currency).toLowerCase() === evidence.currency, 'processor_receipt_source_changed', 409)
      entry.processor = evidence
    }
    entries.push(...processor.entries)
  }
  if (selected.metric !== 'settlements') {
    const historical=await historicalContributions(env,selected.metric,month,selected.customer,day,currency,selected.bucket)
    entries.push(...historical.map(source=>source.entry))
  }
  return { metric: selected.metric, ...DEFINITIONS[selected.metric as keyof typeof DEFINITIONS], period: selected.metric === 'ar' ? day : month,
    totalCents: reportingTotal(entries), entries, ...(currency !== 'USD' || entries.some(entry => entry.reporting) ? { reportingCurrency: currency } : {}), ...(selected.metric==='mrr'?{series:await historicalMrrSeries(env,month,selected.customer)}:{}) }
}

/** Original line and settlement components tie exactly to the selected invoice contribution. */
export async function reportInvoice(env: Bindings, actor: Actor, metric: string, invoiceId: string, url: URL, once: ReadOnce = read => read()): Promise<ReportInvoice> {
  const source = await reportSource(env, actor, metric, invoiceId, url, once), currency = await once(() => reportCurrency(env, metric, url.searchParams.get('customer')), `currency:${metric}${url.search}`)
  return currency === 'USD' ? source : { ...source, reportingCurrency: currency }
}
async function reportSource(env: Bindings, actor: Actor, metric: string, invoiceId: string, url: URL, once: ReadOnce): Promise<ReportInvoice> {
  requireRead(actor, 'reports')
  if (isNormalizedMetric(metric)) return await normalizedReportSource(env, actor, metric, invoiceId, url)
  if (['credits','tax','unbilled','credit-balances','refunds'].includes(metric)) return await financialReportSource(env,actor,metric,invoiceId,url,once)
  const view = await report(env, actor, metric, url, once)
  const entry = view.entries.find(row => row.invoiceId === invoiceId)
  insist(entry, 'report_invoice_not_found', 404)
  if (entry.sourceKind?.startsWith('processor_')) return processorReportSource(view, entry, actor)
  const historical=await historicalReportSource(env,view,invoiceId,url,today((await requireBusiness(env)).timezone, clockInstant(env)),once)
  if(historical)return historical
  if (view.metric === 'collections') {
    const [payment, allocations] = await Promise.all([
      one(env, 'SELECT * FROM nc_payments WHERE id = ? AND customer_id = ?', invoiceId, entry.customerId),
      all(env, `SELECT a.id, a.invoice_id, a.amount_cents, i.number FROM nc_allocations a
        JOIN nc_invoices i ON i.id = a.invoice_id WHERE a.payment_id = ? ORDER BY a.allocated_at, a.id`, invoiceId),
    ])
    insist(payment, 'payment_not_found', 404)
    const nativeComponents: ReportComponent[] = allocations.map(allocation => ({
      kind: 'allocation', label: `Allocated to invoice ${allocation.number}`, amountCents: allocation.amount_cents,
      href: `/app/invoices/${encodeURIComponent(allocation.invoice_id)}#recv`,
    }))
    const unallocated = payment.amount_cents - nativeComponents.reduce((sum, component) => sum + component.amountCents, 0)
    if (unallocated > 0) nativeComponents.push({ kind: 'unallocated', label: 'Unallocated receipt', amountCents: unallocated,
      href: `${entry.href}#payment-evidence` })
    const components = translateReportComponents(entry, nativeComponents)
    return { ...entry, metric: view.metric, title: view.title, definition: view.definition, period: view.period,
      totalCents: reportingTotal(components), components, invoice: null,
      payment: { id: payment.id, reference: payment.reference, number: payment.reference, receivedOn: payment.received_on,
        method: payment.method, evidence: payment.evidence, customerId: payment.customer_id, customerName: entry.customerName,
        amountCents: payment.amount_cents, ...(payment.currency !== 'USD' ? { currency: payment.currency } : {}), recordedAt: payment.recorded_at, recordedBy: payment.recorded_by } }
  }
  const invoice = await once(() => invoiceRecord(env, actor, invoiceId), `invoice:${invoiceId}`)
  const intervalLines=metric==='mrr'&&invoice.billing_key!=='legacy-monthly-arrears'?await intervalRecurringEntries(env,view.period.slice(0,7),invoice.customer_id,invoiceId):null
  const components: ReportComponent[] = (intervalLines?intervalLines.map((row):Row=>({...row,id:row.line_id})):invoice.lines as Row[])
    .filter(line => metric !== 'mrr' || RECURRING.has(line.kind))
    .map(line => ({ kind: line.kind, label: line.description, amountCents: line.amount_cents,
      lineId: line.id, href: `/app/invoices/${encodeURIComponent(invoiceId)}/lines/${encodeURIComponent(line.id)}` }))
  const sourceHref = `/app/invoices/${encodeURIComponent(invoiceId)}`
  if (metric !== 'mrr') components.push({ kind: 'tax', label: 'Invoice tax', amountCents: invoice.tax_cents, href: `${sourceHref}#lines` })
  if (metric === 'ar') {
    for (const credit of invoice.credits as Row[]) components.push({ kind: 'credit_note', label: `${credit.number}: ${credit.reason}`, amountCents: -(credit.applied_cents??credit.amount_cents), href: `${sourceHref}#recv` })
    for (const application of invoice.carriedApplications as Row[]) components.push({kind:'credit_application',label:`Carried credit ${application.number}`,amountCents:-application.amount_cents,href:`${sourceHref}#recv`})
    for (const writeOff of (invoice.writeOffs as Row[]).filter(row => row.status === 'executed')) {
      components.push({ kind: 'write_off', label: `Bad debt write-off: ${writeOff.reason}`, amountCents: -writeOff.amountCents, href: `${sourceHref}#write-offs` })
      for (const recovery of writeOff.recoveries as Row[]) components.push({ kind: 'write_off_recovery', label: `Recovery ${recovery.reference} reinstates receivable`, amountCents: recovery.amountCents, href: `${sourceHref}#write-offs` })
    }
    for (const reversal of invoice.processorReversals as Row[]) components.push({kind:'payment_return',label:'Returned processor payment reinstates receivable',amountCents:reversal.amount_cents,href:`${sourceHref}#recv`})
    for (const allocation of invoice.allocations as Row[]) components.push({ kind: 'allocation', label: `Payment ${allocation.reference} received ${allocation.received_on}`, amountCents: -allocation.amount_cents, href: `${sourceHref}#recv` })
  }
  const translatedComponents = translateReportComponents(entry, components)
  const totalCents = reportingTotal(translatedComponents)
  // A payment may have settled this invoice after the report membership read.
  insist(metric !== 'ar' || totalCents > 0, 'report_invoice_not_found', 404)
  return { ...entry, amountCents: totalCents, metric: view.metric, title: view.title, definition: view.definition, period: view.period,
    totalCents, components: translatedComponents,
    invoice: { id: invoice.id, number: invoice.number, customerId: invoice.customer_id, customerName: invoice.customer_name,
      subscriptionId: invoice.subscription_id, issueDate: invoice.issue_date, dueDate: invoice.due_date,
      periodStart: invoice.period_start, periodEnd: invoice.period_end, currency: invoice.currency,
      status: invoice.status, totalCents: invoice.total_cents, taxCents: invoice.tax_cents } }
}
