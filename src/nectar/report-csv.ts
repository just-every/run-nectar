import { taxSourceReport } from './tax-source-report'
import type { Bindings } from '../auth.server'
import { requireRead, requireCapability, type Actor } from './actor'
import { report, type Report, type UnbilledAmounts } from './reports'
import { plainMoney } from './decimal'

const cell = (value: unknown) => {
  const text = String(value ?? '')
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}
/** The file's lines, each with its line end. A quoted cell can hold line ends of its own. */
export function reportsCsvLines(reports: Report[]) {
  const native = (report: Report) => report.reportingCurrency && report.reportingCurrency !== 'USD' ? report.reportingCurrency : null
  const translated = reports.some(report => native(report) || report.entries.some(entry => entry.reporting))
  // Money added in the company's own currency was never valued in USD, so its rate columns stay empty.
  const evidence = (r: Report, e: Report['entries'][number]) => native(r) ? [native(r),native(r),plainMoney(e.amountCents),'','','','',plainMoney(e.amountCents),'']
    : ['USD',e.nativeCurrency ?? 'USD',plainMoney(e.nativeAmountCents ?? e.amountCents),e.reporting?.rate ?? '1.00',e.reporting?.source ?? 'USD reporting currency',e.reporting?.rateDate,e.reporting?.rateId,plainMoney(e.reporting?.transactionAmountCents ?? e.amountCents),plainMoney(e.reporting?.transactionReportingAmountCents ?? e.amountCents)]
  const processor = reports.some(report => report.entries.some(entry => entry.processor))
  const processorFields = ['source_kind','processor_account','processor_transaction','processor_source','processor_type','processor_basis','processor_status','processor_currency','processor_gross','processor_fee','processor_net','processor_occurred_at','processor_available_at','processor_payout','processor_invoice','processor_receipt']
  const evidenceFields = ['reporting_currency','native_currency','native_amount','usd_per_unit','rate_source','rate_date','rate_record_id','native_transaction_amount','usd_transaction_amount']
  const rows: unknown[][] = [['report','period','definition','source','customer','amount','source_path','source_provider','source_reference','prepaid_grant_id','prepaid_kind','prepaid_source','prepaid_meter_id','prepaid_remaining_quantity','prepaid_available_quantity','prepaid_paid_liability','prepaid_as_of']]
  if (translated) rows[0].push(...evidenceFields)
  if (processor) rows[0].push(...processorFields)
  const split = reports.some(r => r.currentUsageCents !== undefined)
  if (split) rows[0].push('current_usage', 'pending_corrections')
  const usage = (row: Partial<UnbilledAmounts>) => {
    if (!split) return []
    if (row.currentUsageCents === undefined || row.pendingCorrectionCents === undefined) return ['', '']
    return [plainMoney(row.currentUsageCents), plainMoney(row.pendingCorrectionCents)]
  }
  const own = rows[0].length
  for (const r of reports) {
    rows.push([r.metric,r.period,r.definition,'TOTAL','',plainMoney(r.totalCents),'','','','','','','','','','','', ...(translated ? [native(r) ?? 'USD','','','','','','','',''] : []), ...(processor ? processorFields.map(() => '') : []), ...usage(r)])
    for (const e of r.entries) rows.push([r.metric,r.period,r.definition,e.number,e.customerName,plainMoney(e.amountCents),e.href,e.sourceProvider??'nectar',e.sourceReference??e.invoiceId,
      e.prepaid?.grantId,e.prepaid?.kind,e.prepaid?.source,e.prepaid?.meterId,e.prepaid?.remainingQuantity,e.prepaid?.availableQuantity,e.prepaid?plainMoney(e.prepaid.liabilityCents):'',e.prepaid?.asOf, ...(translated ? evidence(r, e) : []), ...(processor ? [e.sourceKind,e.processor?.accountRef,e.processor?.transactionRef,e.processor?.sourceRef,e.processor?.type,e.processor?.basis,e.processor?.status,e.processor?.currency,e.processor?plainMoney(e.processor.grossCents):'',e.processor?plainMoney(e.processor.feeCents):'',e.processor?plainMoney(e.processor.netCents):'',e.processor?new Date(e.processor.occurredAt).toISOString():'',e.processor?new Date(e.processor.availableAt).toISOString():'',e.processor?.payoutRef,e.processor?.invoiceId,e.processor?.paymentId] : []), ...usage(e)])
  }
  // What a total leaves out follows the figures. Its amount is empty, since it has none, so adding up the column still gives the total.
  const left = reports.flatMap(r => (r.excluded ?? []).map(e => ({ r, e })))
  if (left.length) {
    const facts = ['excluded_reason','excluded_period_start','excluded_period_end','excluded_meter','excluded_usage_records','excluded_quantity','excluded_unit']
    const uncertain = left.some(({ e }) => e.uncertainRecords)
    if (uncertain) facts.push('excluded_uncertain_records')
    rows.forEach((row, index) => row.push(...facts.map(name => index ? '' : name)))
    for (const { r, e } of left) {
      const row = [r.metric,r.period,r.definition,'EXCLUDED',e.customerName,'','','nectar',e.sourceId]
      rows.push([...row, ...Array(own - row.length).fill(''), e.reason,e.periodStart,e.periodEnd,e.meter,e.usageRecords,e.quantity,e.unitLabel,...(uncertain ? [e.uncertainRecords ?? 0] : [])])
    }
  }
  return rows.map(row => row.map(cell).join(',') + '\r\n')
}
export function csvResponse(csv: string, name: string) {
  return new Response(csv, { headers: { 'content-type':'text/csv; charset=utf-8', 'content-disposition':`attachment; filename="${name}.csv"`, 'cache-control':'private, no-store', 'x-content-type-options':'nosniff' } })
}
export async function reportCsv(env: Bindings, actor: Actor, metric: string, url: URL) {
  requireCapability(actor,'export')
  requireRead(actor,'reports')
  if (metric === 'tax-sources') {
    const r = await taxSourceReport(env, actor, url)
    const fields = Object.keys(r.totals) as (keyof typeof r.totals)[]
    const rows: unknown[][] = [['period','definition','source_kind','source','invoice','customer','date','frozen_jurisdiction','base_state','tax_state','currency','source_id','invoice_id','source_amount',...fields,'source_path']]
    rows.push([r.period,r.definition,'total','TOTAL','','','','','','',r.currency,'','','',...fields.map(key => plainMoney(r.totals[key])), ''])
    for (const g of r.groups) rows.push([r.period,r.definition,'jurisdiction','','','','',g.jurisdiction ?? 'Missing declared jurisdiction','','',r.currency,'','','',...fields.map(key => plainMoney(g[key])),''])
    for (const e of r.entries) rows.push([r.period,r.definition,e.kind,e.number,e.invoiceNumber,e.customerName,e.date,e.jurisdiction ?? 'Missing declared jurisdiction',e.baseState,e.taxState,r.currency,e.id,e.invoiceId,plainMoney(e.amountCents),...fields.map(key => plainMoney(e[key])),e.href])
    for (const e of r.unsupported) rows.push([r.period,r.definition,'excluded',e.number,'','','', '',e.reason,'not_covered',e.currency,e.id,'','',...fields.map(() => ''),''])
    return csvResponse(rows.map(row => row.map(cell).join(',')).join('\r\n') + '\r\n', 'nectar-tax-sources')
  }
  return csvResponse(reportsCsvLines([await report(env,actor,metric,url)]).join(''),`nectar-${metric}`)
}
