import { requireNativeReporting, type BillingCurrency } from './currency'
import type { Bindings } from '../auth.server'
import { requireRead, requireCapability, type Actor } from './actor'
import { requireBusiness } from './business'
import { clockInstant } from './clock'
import { all, insist } from './core'
import { isMonth, localDate } from './dates'
import { plainMoney } from './decimal'
import { REVENUE_POLICY_VERSION } from './revenue-allocation'
import { revenueEntity, revenueInvoice, revenueInvoices, type RevenueEntity, type RevenueInvoiceRecord } from './revenue-records'
import { csvResponse } from './report-csv'
import { notCreditedIn, refundsForRevenue, type RevenueRefunds } from './refund-credits'
import { adjustForClosed, closedPeriods } from './period-close-keys'

export const REVENUE_DEFINITION = 'Revenue excludes tax. Service fees, signed discounts and fixed service credits follow business-local service days; usage follows recorded consumption; one-time fees follow their service date; unused commitments follow settlement or expiry. Actual credit notes are invoice-level contra-revenue in their issue month without changing original tax or line schedules. Signed position equals cumulative net billings minus cumulative recognition: a negative balance is an accrued contract asset; a positive balance is deferred revenue. Opposite invoice positions are shown separately before netting. Native historical schedules are read-only policy-v1 projections from saved originals when no issue-time snapshot exists. Retained Stripe schedules use captured tax-exclusive service consideration: recurring month/year fees allocate equally over anchored service months, with calendar-day splits for partial months; other lines follow saved service days. Imported annual advance invoices therefore carry their original deferred revenue across cutover. Native interval invoices retain their exact service-month schedules. Prepaid purchases remain deferred on their original purchase source until append-only consumption or expiry earns their recorded purchase value. Promotional drawdown reduces service consideration and creates no purchased liability. Finance closes months: a closed month never changes its revenue, roll-forward or journal, and a record that arrives for it later is reported in the earliest open month with its original month shown.'

export interface RevenueContribution {
  period: string
  kind: 'billing' | 'recognition' | 'credit-billing' | 'credit-recognition'
  invoiceId: string
  number: string
  customerId: string
  customerName: string
  lineId: string | null
  creditId: string | null
  amountCents: number
  policy: string
  custody: string
  href: string
  source?: RevenueInvoiceRecord['source']
  recognitionKind?: string
  entityId: string | null
  entityName: string | null
  entityCustody: RevenueEntity['custody']
  /** The saved period of a contribution that arrived after its month closed and is reported in the open month. */
  adjustedFrom?: string
}
export interface RevenueMonth {
  period: string
  openingCents: number
  openingAccruedContractAssetCents: number
  openingDeferredLiabilityCents: number
  billingsCents: number
  creditsCents: number
  netBillingsCents: number
  recognizedCents: number
  closingCents: number
  accruedContractAssetCents: number
  deferredLiabilityCents: number
  closed: boolean
}
export interface RevenueReport extends RevenueRefunds {
  /** The one currency every record uses. Nothing here is converted. */
  currency: BillingCurrency
  policyVersion: string
  historicalPolicyVersion?: string
  definition: string
  from: string
  to: string
  customerId: string | null
  entityId: string | null
  entities: { id: string; name: string }[]
  entityDefinition: string
  months: RevenueMonth[]
  contributions: RevenueContribution[]
  openingCents: number
  netBillingsCents: number
  recognizedCents: number
  closingCents: number
  accruedContractAssetCents: number
  deferredLiabilityCents: number
}

const monthIndex = (period: string) => { const [year, month] = period.split('-').map(Number); return year * 12 + month - 1 }
const monthAt = (index: number) => `${String(Math.floor(index / 12)).padStart(4, '0')}-${String(index % 12 + 1).padStart(2, '0')}`

function filters(url: URL, current: string) {
  for (const key of ['period', 'from', 'to', 'customer', 'entity']) insist(url.searchParams.getAll(key).length <= 1, `invalid_${key}`)
  const period = url.searchParams.get('period'), explicitFrom = url.searchParams.get('from'), explicitTo = url.searchParams.get('to')
  insist(period === null || isMonth(period), 'invalid_period')
  insist(!(period && (explicitFrom || explicitTo)), 'choose_period_or_range')
  const from = explicitFrom ?? period ?? current, to = explicitTo ?? period ?? from
  insist(isMonth(from) && isMonth(to) && from <= to, 'invalid_revenue_range')
  insist(monthIndex(to) - monthIndex(from) < 120, 'revenue_range_exceeds_120_months')
  const customer = url.searchParams.get('customer')
  insist(customer === null || /^[\w-]{1,100}$/.test(customer), 'invalid_customer')
  const selected = url.searchParams.get('entity')
  insist(selected === null || ['all', 'business', 'imported'].includes(selected) || /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(selected), 'invalid_entity')
  return { from, to, customer, entity: selected === 'all' ? null : selected }
}

async function entitySelection(env: Bindings, entity: string | null) {
  const entities = await all<{ id: string; name: string }>(env, 'SELECT id,legal_name AS name FROM nc_billing_entities ORDER BY legal_name,id')
  insist(entity === null || ['business', 'imported'].includes(entity) || entities.some(row => row.id === entity), 'billing_entity_not_found', 404)
  return entities
}

export const REVENUE_ENTITY_DEFINITION = 'Native entity attribution is frozen when the invoice is issued; later customer or entity edits do not reclassify it. Installation business includes native invoices issued without an entity. Imported sources remain entity unassigned because a later customer assignment does not identify their original issuer. Consolidated includes every category exactly once.'

export function revenueQuery(filter: { from: string; to: string; customerId: string | null; entityId: string | null }) {
  const query = new URLSearchParams({ from: filter.from, to: filter.to })
  if (filter.customerId) query.set('customer', filter.customerId)
  if (filter.entityId) query.set('entity', filter.entityId)
  return query
}

function sourceContributions(record: RevenueInvoiceRecord, search = ''): RevenueContribution[] {
  const { invoice, schedules, credits, custody } = record
  const entity = revenueEntity(record)
  const common = { invoiceId: invoice.id, number: invoice.number, customerId: invoice.customer_id, customerName: invoice.customer_name, custody,
    entityId: entity.id, entityName: entity.name, entityCustody: entity.custody, ...(record.source ? { source: record.source } : {}) }
  const rows: RevenueContribution[] = []
  for (const schedule of schedules) {
    const source = { ...common, lineId: schedule.lineId, creditId: null, policy: schedule.policy, href: `/app/revenue/${encodeURIComponent(invoice.id)}${search}#line-${encodeURIComponent(schedule.lineId)}` }
    rows.push({ ...source, period: invoice.issue_date.slice(0, 7), kind: 'billing', amountCents: schedule.amountCents })
    rows.push(...schedule.entries.map(entry => ({ ...source, period: entry.period, kind: 'recognition' as const, recognitionKind: entry.basis.recognitionKind, amountCents: entry.amountCents })))
  }
  for (const credit of credits) {
    const source = { ...common, custody: credit.basis.custody ?? common.custody, number: credit.number, lineId: null, creditId: credit.id, period: credit.period, amountCents: credit.amountCents, policy: credit.basis.method ?? 'invoice-level-contra-revenue', href: `/app/revenue/${invoice.id}${search}#credit-${credit.id}` }
    rows.push({ ...source, kind: 'credit-billing' }, { ...source, kind: 'credit-recognition', amountCents: credit.recognitionCents ?? credit.amountCents })
  }
  return rows
}
const isBilling = (row: RevenueContribution) => row.kind === 'billing' || row.kind === 'credit-billing'
const total = (rows: RevenueContribution[], predicate: (row: RevenueContribution) => boolean) => {
  const value = rows.filter(predicate).reduce((sum, row) => sum + BigInt(row.amountCents), 0n)
  insist(value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER), 'revenue_total_out_of_range', 409)
  return Number(value)
}
function position(rows: RevenueContribution[], before: string) {
  const balances = new Map<string, bigint>()
  for (const row of rows) if (monthIndex(row.period) < monthIndex(before)) balances.set(row.invoiceId, (balances.get(row.invoiceId) ?? 0n) + BigInt(row.amountCents) * (isBilling(row) ? 1n : -1n))
  let accrued = 0n, deferred = 0n
  for (const amount of balances.values()) if (amount < 0n) accrued -= amount; else deferred += amount
  insist(accrued <= BigInt(Number.MAX_SAFE_INTEGER) && deferred <= BigInt(Number.MAX_SAFE_INTEGER), 'revenue_total_out_of_range', 409)
  return { accruedContractAssetCents: Number(accrued), deferredLiabilityCents: Number(deferred), signedCents: Number(deferred - accrued) }
}

/** Typed native contributions for preparation views; no new snapshots or provider writes. */
export async function nativeRevenueContributions(env: Bindings) {
  const records = (await revenueInvoices(env)).filter(record => !record.source && !record.invoice.erased_at)
  const active = new Set((await all(env, 'SELECT id FROM nc_customers WHERE erased_at IS NULL')).map(row => row.id))
  return adjustForClosed(env, records.filter(record => active.has(record.invoice.customer_id)).flatMap(record => sourceContributions(record)), await closedPeriods(env))
}

export async function revenueReport(env: Bindings, actor: Actor, url: URL, options: { nativeActiveOnly?: boolean; firstClose?: boolean } = {}): Promise<RevenueReport> {
  requireRead(actor, 'reports')
  const currency = await requireNativeReporting(env), business = await requireBusiness(env)
  const { from, to, customer, entity } = filters(url, localDate(clockInstant(env), business.timezone).slice(0, 7))
  const entities = await entitySelection(env, entity)
  const search = `?${revenueQuery({ from, to, customerId: customer, entityId: entity })}`
  const closed = await closedPeriods(env)
  let records = await revenueInvoices(env, customer, entity)
  if (options.nativeActiveOnly) {
    const active = new Set((await all(env, 'SELECT id FROM nc_customers WHERE erased_at IS NULL')).map(row => row.id))
    records = records.filter(record => !record.source && active.has(record.invoice.customer_id))
  }
  const rows = await adjustForClosed(env, records.flatMap(record => sourceContributions(record, search)), closed, { from, to })
  if (options.firstClose) {
    // Check the whole consolidated history before trimming it to the requested
    // month. Earlier billing and recognition can cancel to a zero opening.
    const firstPeriod = rows.reduce((first, row) => row.period < first ? row.period : first, from)
    insist(firstPeriod === from, 'period_out_of_order', 409, { firstPeriod })
  }
  const months: RevenueMonth[] = []
  for (let index = monthIndex(from); index <= monthIndex(to); index++) {
    const period = monthAt(index), before = position(rows, period), after = position(rows, monthAt(index + 1))
    const packet = closed.packets.get(period)
    // A later legacy packet may already own the skipped entries. Never quote
    // a conflicting projection as the frozen consolidated balance.
    if (packet && !customer && !entity && !options.nativeActiveOnly) {
      insist(packet.openingCents === before.signedCents && packet.closingCents === after.signedCents,
        'revenue_close_balance_mismatch', 409, { period })
    }
    const billings = total(rows, row => row.period === period && row.kind === 'billing')
    const credits = total(rows, row => row.period === period && row.kind === 'credit-billing')
    const recognized = total(rows, row => row.period === period && !isBilling(row))
    insist(BigInt(before.signedCents) + BigInt(billings) + BigInt(credits) - BigInt(recognized) === BigInt(after.signedCents), 'revenue_rollforward_mismatch', 409)
    months.push({ period, openingCents: before.signedCents, openingAccruedContractAssetCents: before.accruedContractAssetCents, openingDeferredLiabilityCents: before.deferredLiabilityCents, billingsCents: billings, creditsCents: credits, netBillingsCents: billings + credits, recognizedCents: recognized, closingCents: after.signedCents, accruedContractAssetCents: after.accruedContractAssetCents, deferredLiabilityCents: after.deferredLiabilityCents, closed: !!packet })
  }
  const contributions = rows.filter(row => row.period >= from && row.period <= to).sort((a, b) => a.period.localeCompare(b.period) || a.invoiceId.localeCompare(b.invoiceId) || a.kind.localeCompare(b.kind) || (a.lineId ?? a.creditId ?? '').localeCompare(b.lineId ?? b.creditId ?? ''))
  const historicalPolicyVersion = records.find(record => record.source)?.source?.policyVersion
  return { currency, policyVersion: REVENUE_POLICY_VERSION, ...(historicalPolicyVersion ? { historicalPolicyVersion } : {}), definition: REVENUE_DEFINITION, from, to, customerId: customer,
    entityId: entity, entities, entityDefinition: REVENUE_ENTITY_DEFINITION, months, contributions,
    openingCents: months[0].openingCents, netBillingsCents: total(contributions, isBilling), recognizedCents: total(contributions, row => !isBilling(row)),
    closingCents: months.at(-1)!.closingCents, accruedContractAssetCents: months.at(-1)!.accruedContractAssetCents, deferredLiabilityCents: months.at(-1)!.deferredLiabilityCents,
    ...await refundsForRevenue(env, { from, to, customer, entity }, closed, contributions) }
}

export async function revenueSource(env: Bindings, actor: Actor, invoiceId: string, url: URL) {
  requireRead(actor, 'reports')
  const currency = await requireNativeReporting(env)
  const record = await revenueInvoice(env, invoiceId)
  const { from, to, customer, entity } = filters(url, record.invoice.issue_date.slice(0, 7))
  await entitySelection(env, entity)
  insist(!customer || customer === record.invoice.customer_id, 'revenue_invoice_not_found', 404)
  const attribution = revenueEntity(record)
  insist(entity === null || (entity === 'imported' ? attribution.custody === 'imported-unassigned' : entity === 'business' ? attribution.custody === 'installation-business' : attribution.id === entity), 'revenue_invoice_not_found', 404)
  const search = `?${revenueQuery({ from, to, customerId: customer, entityId: entity })}`
  return { currency, policyVersion: record.source?.policyVersion ?? REVENUE_POLICY_VERSION, definition: REVENUE_DEFINITION, custody: record.custody,
    entity: attribution, entityDefinition: REVENUE_ENTITY_DEFINITION,
    ...(record.source ? { source: record.source } : {}),
    invoice: { id: record.invoice.id, number: record.invoice.number, customerId: record.invoice.customer_id, customerName: record.invoice.customer_name, issueDate: record.invoice.issue_date, subtotalCents: record.invoice.subtotal_cents, taxCents: record.invoice.tax_cents, totalCents: record.invoice.total_cents, sourceFingerprint: record.invoice.source_fingerprint },
    schedules: record.schedules, credits: record.credits, contributions: await adjustForClosed(env, sourceContributions(record, search), await closedPeriods(env)) }
}

const csvCell = (value: unknown) => {
  const text = String(value ?? ''), safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}
export async function revenueCsv(env: Bindings, actor: Actor, url: URL) {
  requireCapability(actor, 'export')
  requireRead(actor, 'reports')
  const report = await revenueReport(env, actor, url)
  const rows: unknown[][] = [['row_kind', 'period', 'invoice', 'customer', 'line_id', 'credit_id', 'policy', 'custody', 'opening', 'net_billings', 'recognized', 'closing', 'accrued_contract_assets', 'deferred_liabilities', 'signed_contribution', 'source_path','source_provider','source_reference','entity_id','entity_name','entity_custody','currency']]
  for (const month of report.months) rows.push(['rollforward', month.period, '', '', '', '', REVENUE_POLICY_VERSION, '', ...[month.openingCents, month.netBillingsCents, month.recognizedCents, month.closingCents, month.accruedContractAssetCents, month.deferredLiabilityCents].map(plainMoney), '', '', '', '', report.entityId ?? 'all', '', ''])
  for (const row of report.contributions) rows.push([row.kind, row.period, row.number, row.customerName, row.lineId, row.creditId, row.policy, row.custody, '', '', '', '', '', '', plainMoney(row.amountCents), row.href,row.source?.provider??'nectar',row.source?.providerRef??row.invoiceId,row.entityId,row.entityName,row.entityCustody])
  for (const row of notCreditedIn(report)) rows.push(['refund-not-credited', row.revenuePeriod, row.number, row.customerName, '', '', '', '', '', '', '', '', '', '', '', row.invoiceId ? `/app/invoices/${row.invoiceId}#refund-credits` : '', '', row.reference, '', '', ''])
  for (const row of rows.slice(1)) row.push(report.currency)
  return csvResponse(rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n', 'nectar-revenue')
}
