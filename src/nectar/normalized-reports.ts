import type { Bindings } from '../auth.server'
import { canRead, requireRead, type Actor } from './actor'
import { requireBusiness } from './business'
import { all, insist, one, parseJson, readsTogether, type Row } from './core'
import { clockInstant } from './clock'
import { nativeReportingCurrency } from './currency'
import { addDays, addMonths, isMonth, localDate, today } from './dates'
import { ratingInputs } from './inputs'
import { metadataPredicate } from './metadata-query'
import { saasMetrics, type MetricMonth } from './saas-metrics'
import { normalizedSnapshot, NORMALIZED_DEFINITION, NORMALIZED_POLICY, type NormalizedSnapshot } from './normalized-metrics'
import { capturedNormalizedInput, capturedOn, usesCapturedContract } from './movein/normalized-history'
import type { Report, ReportEntry, ReportInvoice } from './reports'

export type NormalizedMetric = 'normalized-mrr' | 'normalized-arr'
export const isNormalizedMetric = (metric: string): metric is NormalizedMetric => metric === 'normalized-mrr' || metric === 'normalized-arr'
const title = (metric: NormalizedMetric) => metric === 'normalized-mrr' ? 'Normalized MRR' : 'Normalized ARR'
const amount = (snapshot: NormalizedSnapshot, metric: NormalizedMetric) => metric === 'normalized-mrr' ? snapshot.mrrCents : snapshot.arrCents
export const monthEnd = (month: string) => addDays(addMonths(`${month}-01`, 1), -1)
interface Source { provider: string; reference: string; href: string; eventCreated?: number; status?: string }
/** Why a month has no figure. `subscription` and `exclusions` repeat the first of `unsupported`. */
export interface UnsupportedMonth {
  subscription?: string; exclusions?: string[]; month: string; currency: string
  unsupported: { subscription: string; currency: string; exclusions: string[] }[]
}
interface Contribution { sub: Row; snapshot: NormalizedSnapshot; source: Source; trial: boolean }

async function sources(env: Bindings, through: string, selected: ReturnType<typeof selection>) {
  const { customer, segment, entity } = selected
  const metadata = metadataPredicate('customer', 'c.id', segment === null ? null : { key: 'segment', value: segment })
  const business = await requireBusiness(env)
  if (customer) insist(await one(env, 'SELECT id FROM nc_customers WHERE id=? AND erased_at IS NULL', customer), 'customer_not_found', 404)
  const [subs, history] = await Promise.all([
    all(env, `SELECT s.*,c.name AS customer_name,c.currency FROM nc_subscriptions s JOIN nc_customers c ON c.id=s.customer_id
      WHERE c.erased_at IS NULL AND s.start_date<? AND (? IS NULL OR s.customer_id=?)
      AND (? IS NULL OR c.billing_entity_id=?) AND ${metadata.sql} ORDER BY s.start_date,s.id`, through, customer, customer, entity, entity, ...metadata.params),
    all(env, `SELECT h.*,c.name AS customer_name FROM nc_incumbent_history h JOIN nc_customers c ON c.id=h.customer_id
      WHERE h.kind='subscription-event' AND c.erased_at IS NULL AND (? IS NULL OR h.customer_id=?)
      AND (? IS NULL OR c.billing_entity_id=?) AND ${metadata.sql} ORDER BY h.occurred_on,h.id`, customer, customer, entity, entity, ...metadata.params),
  ])
  // Ended source subscriptions need not appear in the current subscription list.
  // Their retained creation event is a real historical source, never a new
  // billable subscription or an inference from the present catalogue.
  for (const row of history) {
    if (subs.some(sub => sub.customer_id === row.customer_id && sub.provider_ref === row.subscription_ref)) continue
    const event = parseJson<Row>(row.payload_json, {}), source = event.data?.object
    if (event.type !== 'customer.subscription.created' || !Number.isSafeInteger(source?.start_date)) continue
    const start = localDate(source.start_date * 1000, business.timezone)
    subs.push({ id: `history-${row.id}`, customer_id: row.customer_id, customer_name: row.customer_name,
      provider_ref: row.subscription_ref, start_date: start, anchor_day: Number(start.slice(8)), origin: 'import', cutover_start: null, historical_only: true })
  }
  // Stripe keeps events for 30 days, so a moved company seldom has a creation event
  // for each subscription. The capture then establishes the terms from its own day on.
  const now = today(business.timezone, clockInstant(env))
  const known = new Map(subs.flatMap(sub => { const on = capturedOn(sub, history, business.timezone, now); return on ? [[sub.id, on] as const] : [] }))
  // Read native operands once per subscription, then evaluate all calendar months.
  // The reads go together: one request may make 1,000 queries, however many subscriptions there are.
  const own = subs.filter(s => s.origin !== 'import' || s.cutover_start || known.has(s.id)), together = readsTogether(env)
  const native = new Map<string, Awaited<ReturnType<typeof ratingInputs>>>()
  for (let at = 0; at < own.length; at += 100) await Promise.all(own.slice(at, at + 100).map(async sub => {
    native.set(sub.id, await ratingInputs(together, business, sub.id, { start: addMonths(through, -1), end: through }))
  }))
  const priceAliases = new Map((await all(env, 'SELECT id,provider_ref FROM nc_prices WHERE provider_ref IS NOT NULL')).map(row => [row.id, row.provider_ref]))
  return { business, subs, history, known, native, priceAliases, selected, currency: await nativeReportingCurrency(env) ?? 'USD' as const }
}

async function contributions(data: Awaited<ReturnType<typeof sources>>, month: string): Promise<Contribution[]> {
  const asOf = monthEnd(month), through = addDays(asOf, 1), result: Contribution[] = [], unsupported: UnsupportedMonth['unsupported'] = []
  for (const sub of data.subs) {
    if (sub.start_date > asOf) continue
    const known = data.known.get(sub.id), useSource = usesCapturedContract(sub, asOf) && !(known && known <= asOf)
    const captured = useSource ? capturedNormalizedInput(sub, data.history, through, data.business.timezone) : null
    const input = captured?.input ?? data.native.get(sub.id)!
    insist(input, 'normalized_contract_evidence_required', 409)
    const planPrices = captured?.planPriceIds ?? input.items.filter(item => item.from <= asOf && (!item.to || asOf < item.to)).map(item => item.priceId)
    if (data.selected.plan && !planPrices.some(price => [price, data.priceAliases.get(price)].includes(data.selected.plan!)
      || data.priceAliases.get(data.selected.plan!) === price)) continue
    const snapshot = await normalizedSnapshot(input, asOf, data.currency)
    if (!snapshot.supported) { unsupported.push({ subscription: sub.id, currency: input.currency ?? 'USD', exclusions: snapshot.exclusions }); continue }
    const source: Source = captured?.source ?? { provider: 'nectar', reference: sub.id, href: `/app/subscriptions/${sub.id}` }
    // Zero-rate trials and cancellations remain drillable, with their operands.
    result.push({ sub, snapshot, source, trial: !!input.subscription.trialEnd })
  }
  // One of these leaves the whole month without a figure, so name them all at once.
  insist(!unsupported.length, 'normalized_instrument_unsupported', 409, { subscription: unsupported[0]?.subscription, exclusions: unsupported[0]?.exclusions,
    month, currency: data.currency, unsupported } satisfies UnsupportedMonth)
  return result
}

function entry(record: Contribution, metric: NormalizedMetric, month: string, selected: ReturnType<typeof selection>): ReportEntry {
  const query = selectionQuery(month, selected)
  return { invoiceId: record.sub.id, number: record.sub.external_id ?? record.sub.provider_ref ?? record.sub.id,
    customerId: record.sub.customer_id, customerName: record.sub.customer_name, amountCents: amount(record.snapshot, metric),
    href: `/app/reports/${metric}/${record.sub.id}?${query}`, sourceKind: 'subscription_period',
    sourceProvider: record.source.provider, sourceReference: record.source.reference }
}
function selection(url: URL, current: string) {
  for (const key of ['period', 'customer', 'plan', 'segment', 'entity']) insist(url.searchParams.getAll(key).length <= 1, `invalid_${key}`)
  const month = url.searchParams.get('period') ?? current, customer = url.searchParams.get('customer')
  insist(isMonth(month) && month >= '0001-01' && month <= '9999-11', 'invalid_period')
  insist(!url.searchParams.has('from') && !url.searchParams.has('to'), 'report_takes_a_month')
  insist(!customer || /^[\w-]{1,100}$/.test(customer), 'invalid_customer')
  insist(!url.searchParams.has('bucket'), 'invalid_bucket')
  const plan = url.searchParams.get('plan') || null, segment = url.searchParams.get('segment') || null, entity = url.searchParams.get('entity') || null
  for (const [key, value] of [['plan',plan], ['entity',entity]]) insist(value === null || /^[\w-]{1,100}$/.test(value), `invalid_${key}`)
  insist(segment === null || segment.length > 0 && segment.length <= 500, 'invalid_segment')
  return { month, customer, plan, segment, entity }
}

function selectionQuery(month: string, selected: ReturnType<typeof selection>) {
  const query = new URLSearchParams({ period: month })
  for (const key of ['customer','plan','segment','entity'] as const) if (selected[key] !== null) query.set(key, selected[key]!)
  return query
}
function authorizeFilters(actor: Actor, selected: ReturnType<typeof selection>) {
  // A report-only custom role cannot infer private customer metadata by filtering.
  if (selected.segment !== null) requireRead(actor, 'customers')
}

export async function normalizedReport(env: Bindings, actor: Actor, metric: NormalizedMetric, url: URL): Promise<Report> {
  requireRead(actor, 'reports')
  const business = await requireBusiness(env)
  const selected = selection(url, today(business.timezone, clockInstant(env)).slice(0, 7)), { month } = selected
  authorizeFilters(actor, selected)
  const data = await sources(env, addMonths(`${month}-01`, 1), selected)
  const current = await contributions(data, month)
  const started = data.subs.map(sub => sub.start_date.slice(0, 7)).sort()[0]
  // Months before every subscription's terms are known stay unknown. The first known
  // month only opens the next one: who was new or lost in it cannot be told.
  const from = data.subs.filter(sub => data.known.has(sub.id)).map(sub => data.known.get(sub.id)!.slice(0, 7))
    .concat(started ?? []).sort().at(-1), opens = !!from && from > started!, first = opens ? from : started
  const waiting = data.subs.filter(sub => sub.billing_mode === 'shadow' && data.known.has(sub.id) && !(sub.end_date && sub.end_date <= monthEnd(month)))
  const series: NonNullable<Report['series']> = [], history: MetricMonth[] = []
  if (first) for (let period = first; period <= month; period = addMonths(`${period}-01`, 1).slice(0, 7)) {
    const rows = period === month ? current : await contributions(data, period)
    const amountCents = rows.reduce((sum, row) => sum + amount(row.snapshot, metric), 0)
    insist(Number.isSafeInteger(amountCents), 'normalized_amount_out_of_range', 409)
    series.push({ period, amountCents, sourceCount: rows.length })
    history.push({ period, entries: rows.map(row => entry(row, 'normalized-mrr', period, selected)), trials: rows.filter(row => row.trial).map(row => row.sub.id) })
  }
  const entries = current.map(row => entry(row, metric, month, selected)), totalCents = entries.reduce((sum, row) => sum + row.amountCents, 0)
  insist(Number.isSafeInteger(totalCents), 'normalized_amount_out_of_range', 409)
  const plans = canRead(actor,'catalog') ? await all(env, `SELECT p.id,p.version,p.nickname,pr.name FROM nc_prices p JOIN nc_products pr ON pr.id=p.product_id ORDER BY pr.name,p.version`) : []
  const segments = canRead(actor,'customers') ? await all(env, `SELECT DISTINCT j.value AS label FROM nc_metadata_revisions m
    JOIN nc_customers c ON c.id=m.record_id JOIN json_each(m.metadata_json) j
    WHERE m.kind='customer' AND c.erased_at IS NULL AND j.key='segment' AND j.type='text' AND j.value<>''
    AND m.revision=(SELECT MAX(latest.revision) FROM nc_metadata_revisions latest WHERE latest.kind=m.kind AND latest.record_id=m.record_id) ORDER BY j.value`) : []
  const entities = canRead(actor,'customers') ? await all(env, 'SELECT id,legal_name FROM nc_billing_entities ORDER BY legal_name,id') : []
  const filterOptions = { plans: plans.map(row => ({ value: row.id, label: `${row.name}${row.nickname ? ' — '+row.nickname : ''} (v${row.version})` })),
    segments: segments.map(row => ({ value: row.label, label: row.label })), entities: entities.map(row => ({ value: row.id, label: row.legal_name })) }
  return { filterOptions, metric, title: title(metric), definition: NORMALIZED_DEFINITION, period: month, totalCents, entries, ...(data.currency === 'USD' ? {} : { reportingCurrency: data.currency }), series, saas: opens ? saasMetrics(history.slice(1), history[0]) : saasMetrics(history),
    ...(opens ? { knownFrom: { month: from, stillInStripe: waiting.length } } : {}), filters: { customer: selected.customer, plan: selected.plan, segment: selected.segment, entity: selected.entity } }
}

export async function normalizedReportSource(env: Bindings, actor: Actor, metric: NormalizedMetric, id: string, url: URL): Promise<ReportInvoice> {
  requireRead(actor, 'reports')
  const business = await requireBusiness(env), selected = selection(url, today(business.timezone, clockInstant(env)).slice(0, 7)), { month } = selected
  authorizeFilters(actor, selected)
  const data = await sources(env, addMonths(`${month}-01`, 1), selected)
  const record = (await contributions(data, month)).find(row => row.sub.id === id)
  insist(record, 'report_invoice_not_found', 404)
  const snapshot = record.snapshot
  return { ...entry(record, metric, month, selected), metric, title: title(metric), definition: NORMALIZED_DEFINITION, period: month,
    totalCents: amount(snapshot, metric), invoice: null,
    components: snapshot.components.map(component => ({ kind: 'normalized_contract_item', label: `${component.priceId} × ${component.quantity}; ${component.interval.count} ${component.interval.unit}`,
      amountCents: metric === 'normalized-mrr' ? component.mrrCents : component.arrCents, href: record.source.href })),
    normalized: { policyVersion: NORMALIZED_POLICY, snapshot, source: record.source,
      subscriptionHref: record.sub.historical_only ? record.source.href : `/app/subscriptions/${record.sub.id}` } }
}
