// Maps owner-captured Stripe Billing lists to the shared move-in targets.
import type { Bindings } from '../../auth.server'
import { planD1Import, canonicalJson, sha256, type D1ImportContext, type SourceRecord, type Json, type TargetEffect } from '../../modules/import-kit/src/d1/index'
import { sourceIdentity } from '../../modules/import-kit/src/provenance/identity'
import { requireBusiness } from '../business'
import { NectarError, all, insist, one, type Row } from '../core'
import { decimalText, micros } from '../decimal'
import { daysBetween, localDate } from '../dates'
import { intervalBoundary, nonMonthlyArrears, type BillingTerms } from '../billing-calendar'
import type { Input } from '../input'
import { nextMonth } from '../period-close-keys'
import { duplicateCapturedSource, readCapture, type Preview } from './capture'
import { KINDS } from './target'
import { HISTORY_FILES, stripeCreditEvidence, stripeHistoryValue, stripeInvoiceEvidence, type HistorySourceKind } from './history'

const namespace = 'stripe'
export const STRIPE_FILES = ['manifest', 'customers', 'products', 'prices', 'coupons', 'meters', 'subscriptions', 'invoices', 'credit_notes', ...HISTORY_FILES] as const
type FileName = typeof STRIPE_FILES[number]
const REQUIRED: FileName[] = ['manifest', 'customers', 'products', 'prices', 'subscriptions']
const MAX_ITEMS = 6

const hex = (text: string) => sha256(text).slice(0, 32)
export const targetIds = {
  customer: (id: string) => hex(`nectar:stripe:customer:${id}`), product: (id: string) => hex(`nectar:stripe:product:${id}`), meter: (id: string) => hex(`nectar:stripe:meter:${id}`),
  price: (id: string) => hex(`nectar:stripe:price:${id}`), subscription: (id: string) => hex(`nectar:stripe:subscription:${id}`), invoice: (id: string) => hex(`nectar:stripe:invoice:${id}`),
  item: (id: string) => hex(`nectar:stripe:item:${id}`), amendment: (id: string) => hex(`nectar:stripe:discount:${id}`),
}

/** Stripe bills a licensed price at the start of each period and a metered one after it. */
export function stripeBillingTerms(price: Row): BillingTerms | null {
  const { interval, interval_count: every, usage_type: usage } = price.recurring ?? {}
  const unit = interval === 'year' ? 'month' : interval, count = (every ?? 1) * (interval === 'year' ? 12 : 1)
  if (!['day', 'week', 'month'].includes(unit) || !Number.isSafeInteger(count) || count < 1 || count > 1200) return null
  return { unit, count, timing: usage === 'metered' ? 'arrears' : 'advance' }
}
/** The first billing boundary at or after a moment. Stripe and Paddle step their cycle in UTC, clamped to the month's last day. */
export function boundaryFrom(anchor: number, anchorDate: string, terms: BillingTerms, moment: number) {
  const at = (index: number) => {
    if (terms.unit !== 'month') return anchor + index * terms.count * (terms.unit === 'week' ? 7 : 1) * 86_400
    const from = new Date(anchor * 1000), month = from.getUTCMonth() + terms.count * index
    const last = new Date(Date.UTC(from.getUTCFullYear(), month + 1, 0)).getUTCDate()
    return Date.UTC(from.getUTCFullYear(), month, Math.min(from.getUTCDate(), last), from.getUTCHours(), from.getUTCMinutes(), from.getUTCSeconds()) / 1000
  }
  let index = Math.floor((moment - anchor) / (terms.count * { day: 1, week: 7, month: 31 }[terms.unit] * 86_400)) - 1
  while (at(index) < moment) index++
  return { index, at: at(index), date: intervalBoundary(anchorDate, terms, index) }
}

/** Stripe stores amounts in cents; unit_amount_decimal may carry up to twelve decimals of a cent. */
function dollarsFromCents(decimalCents: string): string | null {
  if (!/^\d{1,12}(\.\d{1,12})?$/.test(decimalCents)) return null
  const [whole, fraction = ''] = decimalCents.split('.')
  if (fraction.length > 4 && /[1-9]/.test(fraction.slice(4))) return null
  return decimalText(micros(`${whole}.${fraction.slice(0, 4) || '0'}`) / 100n)
}

const listOf = (json: any, file: string): any[] => {
  if (Array.isArray(json)) return json
  if (json && json.object === 'list' && Array.isArray(json.data)) return json.data
  throw new NectarError('not_a_stripe_list', 400, { file })
}
const idOf = (value: any): string => typeof value === 'string' ? value : typeof value?.id === 'string' ? value.id : ''

export async function buildStripeImport(env: Bindings, input: Input, context: D1ImportContext) {
  const { destination, mappingVersion } = context
  // A company moves in its own currency; anything Stripe holds in another one stays there.
  const business = await requireBusiness(env), zone = business.timezone, currency = business.currency.toLowerCase()
  // Absent for USD, so journal snapshots taken before other currencies moved still match.
  const moneyIn: Record<string, Json> = currency === 'usd' ? {} : { currency: business.currency }
  // One tax position for customers Stripe charges no tax: a person words it, every such customer carries it.
  const untaxedReference = input.text('untaxed_reference', { max: 120, optional: true })
  const { files, carry, artifacts, parsed, hashes } = await readCapture(input, STRIPE_FILES, REQUIRED)
  const records: SourceRecord[] = []
  const manifest = parsed.manifest
  insist(manifest && typeof manifest === 'object' && manifest.source === 'stripe', 'invalid_manifest')
  const lists = {} as Record<FileName, any[]>
  const coverage: Preview['coverage'] = []
  for (const name of STRIPE_FILES.filter(n => n !== 'manifest')) {
    if (!parsed[name]) continue
    lists[name] = listOf(parsed[name], name)
    const declared = manifest.files?.[name]
    const hasMore = parsed[name]?.has_more === true || declared?.has_more === true
    coverage.push({ file: name, manifest: typeof declared?.count === 'number' ? declared.count : null, found: lists[name].length, complete: !hasMore && declared?.count === lists[name].length })
    const invalid = duplicateCapturedSource(lists[name])
    insist(!invalid, 'invalid_capture_source', 400, { file: name, reason: invalid })
  }
  insist(!manifest.files?.credit_notes?.count || !!parsed.credit_notes, 'capture_incomplete')
  for (const name of HISTORY_FILES) insist(!manifest.files?.[name] || !!parsed[name], 'capture_incomplete', 400, { file: name })
  const incomplete = coverage.filter(entry => !entry.complete)
  if (incomplete.length) throw new NectarError('capture_incomplete', 400, incomplete)

  const record = (kind: string, object: any, file: FileName, index: number) => {
    const payload = object as Json
    records.push({ namespace, kind, sourceId: `${kind}:${object.id}`, payload, payloadHash: sha256(canonicalJson(payload)), artifactHash: hashes[file], location: { artifact: files[file]!.filename, row: index + 1 } })
  }
  // Order matters: everything an entity refers to is planned before it.
  for (const [index, meter] of (lists.meters ?? []).entries()) record('meter', meter, 'meters', index)
  for (const [index, item] of lists.products.entries()) record('product', item, 'products', index)
  for (const [index, item] of [...lists.prices.entries()].sort((a, b) => (a[1].created ?? 0) - (b[1].created ?? 0) || String(a[1].id).localeCompare(String(b[1].id)))) record('price', item, 'prices', index)
  for (const [index, item] of lists.customers.entries()) record('customer', item, 'customers', index)
  for (const [index, item] of lists.subscriptions.entries()) record('subscription', item, 'subscriptions', index)
  for (const [index, item] of (lists.invoices ?? []).entries()) record('invoice', item, 'invoices', index)
  for (const [index, item] of (lists.credit_notes ?? []).entries()) record('credit_note', item, 'credit_notes', index)
  for (const [file, kind] of [['payments','payment'],['refunds','refund'],['disputes','dispute'],['subscription_events','subscription_event']] as const)
    for (const [index, item] of (lists[file] ?? []).entries()) record(kind, item, file, index)

  // The kit keeps every record it has read, refused ones too, and takes no second content for one. A customer, subscription or
  // bill that changed in Stripe since is therefore read as a later version, so that one refused before can move now.
  const read = async (rows: SourceRecord[]) => new Map((await all(env, 'SELECT s.identity, s.source_hash, s.effects_hash FROM ik_sources s JOIN json_each(?) ids ON s.identity = ids.value',
    JSON.stringify(rows.map(row => sourceIdentity(destination, namespace, row.kind, row.sourceId))))).map(row => [row.identity, row]))
  const first = await read(records)
  for (const row of records) {
    const before = first.get(sourceIdentity(destination, namespace, row.kind, row.sourceId))
    if (before && before.source_hash !== row.payloadHash && !['meter', 'product', 'price'].includes(row.kind)) row.sourceId += `@${row.payloadHash.slice(0, 16)}`
  }

  // Erased imported identities cannot be revived by replaying their uploaded capture.
  const erasedCustomers = new Set((await all(env, 'SELECT id FROM nc_customers WHERE erased_at IS NOT NULL')).map(row => row.id))
  // A customer who signed up on Nectar's own link is known in Stripe by that signup.
  const signups = lists.customers.map(customer => customer.metadata?.nectar_payment_link_attempt).filter(id => typeof id === 'string')
  insist(!lists.customers.some(customer => erasedCustomers.has(targetIds.customer(customer.id)))
    && !(signups.length && await one(env, 'SELECT 1 FROM nc_erased_records WHERE record_id IN (SELECT value FROM json_each(?))', JSON.stringify(signups))), 'erased_import_source', 409)

  // What already exists in Nectar.
  const nativeCustomers = new Map((await all(env, "SELECT id, external_id, origin, currency FROM nc_customers")).map(row => [row.external_id, row]))
  // One linked to its Stripe customer here, as every signup on a payment link is, is the same customer.
  for (const row of await all(env, "SELECT b.stripe_customer_ref AS ref, c.id, c.external_id, c.origin, c.currency FROM nc_stripe_customer_bindings b JOIN nc_customers c ON c.id = b.customer_id WHERE c.origin = 'native' AND c.erased_at IS NULL")) if (!nativeCustomers.has(row.ref)) nativeCustomers.set(row.ref, row)
  const nativeProducts = new Set((await all(env, "SELECT code FROM nc_products WHERE origin = 'native'")).map(row => row.code))
  const nativeMeters = new Map((await all(env, 'SELECT id, code, origin FROM nc_meters')).map(row => [row.code, row]))
  const claimed = new Map((await all(env, 'SELECT target_kind, target_id, record_json FROM ik_provenance WHERE destination = ? AND reversed = 0', destination)).map(row => [`${row.target_kind}:${row.target_id}`, JSON.parse(row.record_json).sourceIdentity as string]))
  const conflict = (kind: string, id: string, source: SourceRecord) => { const owner = claimed.get(`${kind}:${id}`); return owner !== undefined && owner !== sourceIdentity(destination, namespace, source.kind, source.sourceId) }
  const existing = new Set<string>()
  for (const [kind, target] of Object.entries(KINDS)) for (const id of await target.ids(env.DB as never)) existing.add(`${kind}:${id}`)
  // A bill that arrived while its subscription stayed in Stripe is kept without one, so a later move of that subscription agrees with it.
  const billOf = new Map((await all(env, "SELECT id, subscription_id FROM nc_incumbent_invoices WHERE provider = 'stripe' AND document_kind = 'invoice'")).map(row => [row.id, row.subscription_id as string | null]))

  const kept = 'already imported, and different in Stripe since. What is here stays as it is; make the same change here if it matters'
  const rejected: Preview['rejected'] = [], attention: Preview['attention'] = []
  const create: Record<string, number> = { meter: 0, product: 0, price: 0, customer: 0, subscription: 0, invoice: 0 }
  if (lists.credit_notes) create.credit_note = 0
  if (HISTORY_FILES.some(name => lists[name])) create.history = 0
  const at = (source: SourceRecord) => `${source.location.artifact} #${source.location.row} (${(source.payload as Row).id})`
  const reject = (source: SourceRecord, reason: string) => { rejected.push({ location: at(source), reason }); return { effects: [], rejection: reason } }
  const note = (source: SourceRecord, reason: string) => attention.push({ location: at(source), reason })
  const effect = (targetKind: string, targetId: string, value: Record<string, Json>): TargetEffect => ({ targetKind, targetId, value })
  const dateOf = (unix: unknown) => typeof unix === 'number' && Number.isFinite(unix) ? localDate(unix * 1000, zone) : null

  // Pre-pass: which prices and customers will map, so subscriptions can refer to them.
  const meters = new Map<string, { id: string; code: string; unit: string }>()
  for (const m of lists.meters ?? []) if (typeof m?.event_name === 'string') meters.set(m.id, { id: nativeMeters.get(m.event_name.toLowerCase())?.origin === 'native' ? nativeMeters.get(m.event_name.toLowerCase())!.id : targetIds.meter(m.id), code: m.event_name.toLowerCase(), unit: String(m.display_name ?? m.event_name) })
  const products = new Map(lists.products.map(p => [p.id, p]))
  // A book that moves in parts names its seat prices, so that every part reads a price the same way.
  const seatPrices: unknown = manifest.seat_prices ?? []
  insist(Array.isArray(seatPrices), 'invalid_manifest', 400, { field: 'seat_prices', reason: 'must be a list of price ids' })
  const unknownSeats = seatPrices.filter(id => !lists.prices.some(price => price.id === id))
  insist(!unknownSeats.length, 'invalid_manifest', 400, { field: 'seat_prices', reason: 'not in prices.json', prices: unknownSeats })
  const quantityOver1 = new Set<string>(seatPrices)
  for (const s of lists.subscriptions) for (const item of s?.items?.data ?? []) if ((item.quantity ?? 1) !== 1) quantityOver1.add(idOf(item.price))
  const priceVersion = new Map<string, number>(), versions = new Map<string, number>()
  const priceOk = (p: any) => p && p.currency === currency && !!stripeBillingTerms(p) && (p.billing_scheme ?? 'per_unit') === 'per_unit' && dollarsFromCents(String(p.unit_amount_decimal ?? p.unit_amount ?? '')) !== null && products.has(idOf(p.product)) && !nativeProducts.has(String(idOf(p.product)).toLowerCase()) && (p.recurring?.usage_type !== 'metered' || meters.has(p.recurring?.meter))
  for (const p of [...lists.prices].sort((a, b) => (a.created ?? 0) - (b.created ?? 0) || String(a.id).localeCompare(String(b.id)))) {
    if (!priceOk(p)) continue
    const product = idOf(p.product), version = (versions.get(product) ?? 0) + 1
    versions.set(product, version); priceVersion.set(p.id, version)
  }
  const customerTarget = (stripeId: string) => {
    const native = nativeCustomers.get(stripeId)
    if (native && native.origin === 'native') return native.id
    return lists.customers.some(c => c.id === stripeId && !c.deleted) ? targetIds.customer(stripeId) : null
  }
  const historyContext = { customers: lists.customers, invoices: lists.invoices ?? [], subscriptions: lists.subscriptions, subscriptionEvents: lists.subscription_events ?? [], payments: lists.payments ?? [], prices: lists.prices, customerTarget, zone, currency }
  const coupons = new Map((lists.coupons ?? []).map(coupon => [coupon.id, coupon]))
  const priceById = new Map(lists.prices.map(price => [price.id, price])), customerById = new Map(lists.customers.map(customer => [customer.id, customer]))
  // Stripe charges tax by the rates on a subscription and its items, or by automatic tax.
  const taxed = (s: Row) => !!(s.default_tax_rates?.length || s.automatic_tax?.enabled || (s.items?.data ?? []).some((item: Row) => item.tax_rates?.length))
  const taxedCustomers = new Set<string>(), billedCustomers = new Set<string>()
  for (const s of lists.subscriptions) {
    if (['canceled', 'incomplete', 'incomplete_expired'].includes(s?.status)) continue
    billedCustomers.add(idOf(s.customer))
    if (taxed(s)) taxedCustomers.add(idOf(s.customer))
  }
  const mappedSubscriptions = new Set<string>(), mappedInvoices = new Set<string>()

  const plan = await planD1Import({ artifacts, records, diagnostics: [] }, {
    version: mappingVersion,
    map(source) {
      const o = source.payload as any
      if (['payment','refund','dispute','subscription_event'].includes(source.kind)) {
        // Charges Nectar made itself are in its own books already, not history of the biller before it.
        const charge = source.kind === 'payment' ? o : ['refund','dispute'].includes(source.kind) ? (typeof o.charge === 'object' && o.charge) || (lists.payments ?? []).find(row => row.id === o.charge) : null
        if (charge?.metadata?.nectar_native_collection_key) return { effects: [], unmapped: [{ reason: 'charged by Nectar itself' }] }
        const captured = stripeHistoryValue(source.kind as HistorySourceKind, o, historyContext)
        if (captured.reason !== undefined) return reject(source, captured.reason)
        const id = hex(`nectar:stripe:history:${source.kind}:${o.id}`)
        if (conflict('history', id, source)) return reject(source, kept)
        if (!existing.has(`history:${id}`)) create.history++
        return { effects: [effect('history', id, { ...captured.value })] }
      }
      if (source.kind === 'meter') {
        if (typeof o.event_name !== 'string' || !/^[a-z0-9][a-z0-9_.-]{0,59}$/i.test(o.event_name)) return reject(source, 'meter has no usable event_name')
        const code = o.event_name.toLowerCase()
        if (nativeMeters.get(code)?.origin === 'native') { note(source, `uses the existing Nectar meter "${code}"`); return { effects: [], unmapped: [{ reason: 'existing native meter' }] } }
        const id = targetIds.meter(o.id)
        if (conflict('meter', id, source)) return reject(source, kept)
        if (o.default_aggregation?.formula && o.default_aggregation.formula !== 'sum') note(source, `aggregation "${o.default_aggregation.formula}" is not sum; Nectar sums event quantities`)
        if (!existing.has(`meter:${id}`)) create.meter++
        return { effects: [effect('meter', id, { code, name: String(o.display_name ?? code).slice(0, 120), unitLabel: String(o.display_name ?? 'units').slice(0, 40), providerRef: o.id })] }
      }
      if (source.kind === 'product') {
        const code = String(o.id).toLowerCase()
        if (nativeProducts.has(code)) return reject(source, `a Nectar product with code ${code} already exists`)
        const id = targetIds.product(o.id)
        if (conflict('product', id, source)) return reject(source, kept)
        if (o.active === false) note(source, 'inactive in Stripe; imported so history keeps its name')
        if (!existing.has(`product:${id}`)) create.product++
        return { effects: [effect('product', id, { code, name: String(o.name ?? code).slice(0, 120), description: String(o.description ?? '').slice(0, 500), providerRef: o.id })] }
      }
      if (source.kind === 'price') {
        if (o.currency !== currency) return reject(source, `currency ${o.currency} is not ${business.currency}, the currency this company moves in; it stays in Stripe`)
        if (o.type === 'one_time' || !o.recurring) return reject(source, 'one-time prices are not subscription prices')
        const terms = stripeBillingTerms(o)
        if (!terms) return reject(source, `billed every ${o.recurring.interval_count ?? 1} ${o.recurring.interval}, which Nectar has no billing interval for`)
        if ((o.billing_scheme ?? 'per_unit') !== 'per_unit') return reject(source, 'tiered pricing is not in the first release')
        const amount = dollarsFromCents(String(o.unit_amount_decimal ?? o.unit_amount ?? ''))
        if (amount === null) return reject(source, 'unit amount is missing or finer than Nectar’s six decimals')
        const product = idOf(o.product)
        if (!products.has(product)) return reject(source, `product ${product} is not in products.json`)
        if (nativeProducts.has(product.toLowerCase())) return reject(source, 'its product was not imported')
        const metered = o.recurring.usage_type === 'metered'
        if (metered && !meters.has(o.recurring.meter)) return reject(source, 'metered price without a meter in meters.json')
        const id = targetIds.price(o.id)
        if (conflict('price', id, source)) return reject(source, kept)
        const chosenKind = o.metadata?.nectar_kind === 'flat' || o.metadata?.nectar_kind === 'seat' || seatPrices.includes(o.id)
        const kind = metered ? 'unit' : o.metadata?.nectar_kind === 'flat' || o.metadata?.nectar_kind === 'seat' ? o.metadata.nectar_kind : quantityOver1.has(o.id) ? 'seat' : 'flat'
        if (kind === 'seat' && !chosenKind) note(source, 'somebody pays for more than one, so every customer on this price gets a bill that counts seats. The amounts stay the same')
        if (o.tax_behavior && o.tax_behavior !== 'unspecified') note(source, `Stripe tax behavior "${o.tax_behavior}"; Nectar applies its own declared tax policy`)
        if (!existing.has(`price:${id}`)) create.price++
        return { effects: [effect('price', id, { productId: targetIds.product(product), version: priceVersion.get(o.id)!, kind, unitAmount: amount, meterId: metered ? meters.get(o.recurring.meter)!.id : null, taxable: 1, nickname: String(o.nickname ?? o.lookup_key ?? '').slice(0, 80), providerRef: o.id, ...moneyIn, ...(nonMonthlyArrears(terms) ? { billing: { ...terms } } : {}) })] }
      }
      if (source.kind === 'customer') {
        const native = nativeCustomers.get(o.id)
        if (native && native.origin === 'native') { note(source, 'already in Nectar with this external id; history attaches to it'); return { effects: [], unmapped: [{ reason: 'existing native customer' }] } }
        if (o.deleted) return reject(source, 'deleted in Stripe')
        const id = targetIds.customer(o.id)
        if (conflict('customer', id, source)) return reject(source, kept)
        const email = String(o.email ?? '').toLowerCase()
        if (!email) note(source, 'no email in Stripe; add a billing email before issuing invoices')
        const name = String(o.name || o.description || o.id).slice(0, 160)
        if (!o.name) note(source, `no name in Stripe; "${name}" would stand on the invoices here. Set the customer's name before issuing invoices`)
        const address = o.address ? [o.address.line1, o.address.line2, o.address.city, o.address.state, o.address.postal_code, o.address.country].filter(Boolean).join(', ') : ''
        const exempt = o.tax_exempt === 'exempt' || o.tax_exempt === 'reverse'
        const untaxed = !exempt && !['undeclared', 'no_tax'].includes(business.tax_mode) && billedCustomers.has(o.id) && !taxedCustomers.has(o.id)
        if (untaxed) note(source, untaxedReference ? `Stripe charges no tax; imported as exempt under "${untaxedReference}"` : 'Stripe charges no tax here, and Nectar would add its declared rate. If that is right, preview again with untaxed_reference: the reason, in your words, why these customers are not taxed')
        if (Number.isSafeInteger(o.balance) && o.balance !== 0) note(source, o.balance < 0
          ? `holds ${(-o.balance / 100).toFixed(2)} ${String(o.currency ?? '').toUpperCase()} of credit in Stripe; it is not moved. Grant the same credit in Nectar with balance.prepare, for a person to approve, and clear it in Stripe the same day`
          : `owes ${(o.balance / 100).toFixed(2)} ${String(o.currency ?? '').toUpperCase()} on the Stripe customer balance, to be added to the next Stripe invoice; it is not moved. Collect it in Stripe, or add it here as a charge`)
        const said = [...Object.entries(o.metadata ?? {}), ...(o.invoice_settings?.custom_fields ?? []).map((field: Row) => [field.name, field.value])]
        if (said.length) note(source, `not carried into Nectar, read and act on it: ${said.map(([key, value]) => `${key}: ${value}`).join('; ').slice(0, 400)}`)
        if (o.currency && o.currency !== currency) note(source, `Stripe bills this customer in ${String(o.currency).toUpperCase()}; those records stay in Stripe, and it is recorded here in ${business.currency}`)
        if (exempt) note(source, `Stripe tax_exempt "${o.tax_exempt}" imported as an exemption; keep the certificate on file${o.tax_exempt === 'reverse' && business.tax_reverse_charge ? '. For invoices here to say reverse charge, enter its country and VAT number and remove the exemption' : ''}`)
        if (!existing.has(`customer:${id}`)) create.customer++
        return { effects: [effect('customer', id, { externalId: o.id, name, billingEmail: email, address: address.slice(0, 400), taxExempt: exempt || untaxed && untaxedReference ? 1 : 0, taxExemptRef: exempt ? `stripe:${o.tax_exempt}` : untaxed ? untaxedReference : '', providerRef: o.id, ...moneyIn })] }
      }
      if (source.kind === 'subscription') {
        if (['incomplete', 'incomplete_expired', 'paused'].includes(o.status)) return reject(source, `status "${o.status}" has no billing to move; resolve it in Stripe first`)
        const customerId = customerTarget(idOf(o.customer))
        if (!customerId) return reject(source, `customer ${idOf(o.customer)} is not in customers.json`)
        const start = dateOf(o.start_date)
        if (!dateOf(o.billing_cycle_anchor) || !start) return reject(source, 'missing start_date or billing_cycle_anchor')
        if (o.pause_collection) return reject(source, `collection is paused in Stripe (${o.pause_collection.behavior}${o.pause_collection.resumes_at ? `, until ${dateOf(o.pause_collection.resumes_at)}` : ', with no end date'}); it stays in Stripe. Resume it there, then capture again to move it`)
        const items = o.items?.data ?? []
        if (!items.length || items.length > MAX_ITEMS) return reject(source, `has ${items.length} items; the kit moves 1–${MAX_ITEMS} items per subscription`)
        const mapped = []
        for (const item of items) {
          const priceId = idOf(item.price)
          if (!priceVersion.has(priceId)) return reject(source, `price ${priceId} was not imported; historical evidence is retained but unsupported billing terms are not installed`)
          mapped.push({ id: targetIds.item(item.id), priceId: targetIds.price(priceId), quantity: item.quantity ?? 1, from: start, to: null, providerRef: item.id })
        }
        const native = nativeCustomers.get(idOf(o.customer))
        if (native?.origin === 'native' && native.currency !== business.currency) return reject(source, `its customer is already in Nectar and billed in ${native.currency}, not ${business.currency}`)
        // Nectar adds tax to a price. A price that already includes it would be taxed twice, and a trial has no invoice to show it.
        const rates = (item: Row): Row[] => item.tax_rates?.length ? item.tax_rates : o.default_tax_rates ?? []
        if (taxed(o) && !['exempt', 'reverse'].includes(customerById.get(idOf(o.customer))?.tax_exempt) && items.some((item: Row) => priceById.get(idOf(item.price))?.tax_behavior === 'inclusive' || rates(item).some(rate => rate.inclusive))) return reject(source, 'its price already includes tax, and Nectar adds tax on top; it stays in Stripe until it has a price without tax')
        const cadences = items.map((item: Row) => stripeBillingTerms(priceById.get(idOf(item.price))!)!)
        if (new Set(cadences.map((terms: BillingTerms) => `${terms.unit}:${terms.count}`)).size > 1) return reject(source, 'its items renew at different intervals; split it in Stripe first')
        const terms: BillingTerms = cadences[0]
        // 1 March 03:00 UTC is 28 February in America, yet Stripe goes on to 31 March there, not the 28th: the next renewal then tells the day.
        const next = boundaryFrom(o.billing_cycle_anchor, dateOf(o.billing_cycle_anchor)!, terms, o.billing_cycle_anchor + 1)
        const cycle = Math.abs(daysBetween(next.date, dateOf(next.at)!)) > 1 ? next.at : o.billing_cycle_anchor, anchor = dateOf(cycle)!, anchorDay = Number(anchor.slice(8))
        const renews = o.current_period_end ?? Math.max(...items.map((item: Row) => item.current_period_end ?? 0))
        const end = o.status === 'canceled' ? dateOf(o.ended_at ?? o.canceled_at) : o.cancel_at ? dateOf(o.cancel_at) : o.cancel_at_period_end && renews ? dateOf(renews) : null
        if (o.cancel_at_period_end && !end) return reject(source, 'it is set to cancel at the end of its period, and the capture does not say when that is')
        if (end && end <= start) return reject(source, 'it was canceled on the day it started, so there is nothing left to bill')
        const trialEnd = o.trial_end && dateOf(o.trial_end)! > start ? dateOf(o.trial_end) : null
        // A trial has no bill whose tax the cutover check could compare, so its rate is compared here.
        const owner = customerById.get(idOf(o.customer))
        if (o.status === 'trialing' && !['exempt', 'reverse'].includes(owner?.tax_exempt)) {
          const spared = untaxedReference && !taxedCustomers.has(idOf(o.customer))
          const declared = spared || ['undeclared', 'no_tax'].includes(business.tax_mode) ? 0 : Number(business.tax_rate)
          const charged = items.map((item: Row) => rates(item).length ? rates(item).reduce((sum, rate) => sum + Number(rate.percentage), 0) : o.automatic_tax?.enabled ? NaN : 0)
          if (charged.some((rate: number) => !(Math.abs(rate - declared) < 1e-9))) return reject(source, `its trial has no bill to compare, and ${charged.some(Number.isNaN) ? 'Stripe works out its tax itself' : `Stripe will tax it at ${[...new Set(charged)].join('% and ')}%`}, while Nectar would charge ${declared}%. Declare the tax this company charges before you import, give untaxed_reference if none is due, or leave it in Stripe`)
        }
        const amendments = [], amountCoupons = []
        const discountScopes: { discount: Row; item: Row | null }[] = []
        const addDiscounts = (owner: Row, item: Row | null) => {
          const seen = new Set<string>()
          for (const discount of [owner.discount, ...(Array.isArray(owner.discounts) ? owner.discounts : [])]) {
            if (!discount) continue
            const key = typeof discount === 'string' ? discount : String(discount.id ?? canonicalJson(discount))
            if (seen.has(key)) continue
            seen.add(key)
            discountScopes.push({ discount: typeof discount === 'string' ? { id: discount } : discount, item })
          }
        }
        addDiscounts(o, null)
        for (const item of items) addDiscounts(item, item)
        // Stripe applies a customer's own discount only where the subscription has none.
        const inherited = !discountScopes.length && customerById.get(idOf(o.customer))?.discount
        if (inherited) discountScopes.push({ discount: { ...inherited, id: `${o.id}:${inherited.id}` }, item: null })
        for (const { discount, item } of discountScopes) {
          const named = discount.coupon ?? discount.source?.coupon, coupon = coupons.get(idOf(named)) ?? (typeof named === 'string' ? undefined : named)
          // A discount left behind would raise the customer's price, so what cannot be read or kept stays in Stripe.
          if (!coupon) return reject(source, named ? `its discount uses coupon ${named}, whose terms are not in this capture; add coupons.json (GET /v1/coupons with expand[]=data.applies_to)` : `discount ${discount.id} is only named; capture subscriptions with expand[]=data.discounts`)
          if (!['forever', 'repeating', 'once'].includes(coupon.duration) || !(coupon.percent_off || Number.isSafeInteger(coupon.amount_off) && coupon.currency === currency)) return reject(source, `coupon ${coupon.id} has terms Nectar cannot apply; the customer would lose the discount`)
          const starts = typeof discount.start === 'number' ? discount.start : o.start_date
          // Stripe discounts whole invoices raised while the discount runs, so its dates move to billing boundaries.
          // A trial bills nothing, so its discount first applies to the bill that ends it.
          const inTrial = !!trialEnd && starts < o.trial_end, applies = boundaryFrom(cycle, anchor, terms, inTrial ? o.trial_end : starts), aligned = starts <= o.start_date ? dateOf(starts)! : applies.date
          const ends = discount.end ? boundaryFrom(cycle, anchor, terms, discount.end) : null
          const to = ends ? ends.date : coupon.duration === 'once' ? intervalBoundary(anchor, terms, applies.index + 1) : null
          if (to && to <= (inTrial ? applies.date : aligned)) continue
          // Nectar counts an amount coupon by months, so it cannot follow every bill of a shorter interval.
          if (coupon.amount_off && terms.unit !== 'month' && coupon.duration !== 'once') return reject(source, `coupon ${coupon.id} takes an amount off every ${terms.unit}ly bill, which Nectar cannot apply; the customer would lose the discount`.replace('dayly', 'daily'))
          const products = coupon.applies_to?.products
          const covered = (item ? [item] : items).filter((candidate: Row) => !Array.isArray(products) || products.includes(idOf(priceById.get(idOf(candidate.price))?.product)))
          // Unrestricted subscription discounts keep their original journal
          // shape and identity. Every narrower discount binds an exact item.
          const scoped = item !== null || Array.isArray(products), reference = String(discount.id ?? `${o.id}:${coupon.id}`), label = `Stripe coupon ${coupon.name ?? coupon.id}`
          if (coupon.percent_off) for (const itemId of scoped ? covered.map((candidate: Row) => targetIds.item(candidate.id)) : [null]) amendments.push({
            id: targetIds.amendment(`${reference}${itemId ? `:item:${itemId}` : ''}`),
            ...(itemId ? { itemId } : {}), kind: 'discount_percent', value: decimalText(micros(String(coupon.percent_off))),
            from: aligned, to, note: label, status: 'approved',
          })
          else if (covered.length) amountCoupons.push({
            id: targetIds.amendment(reference), ref: `stripe:${discount.id ?? coupon.id}`, value: dollarsFromCents(String(coupon.amount_off))!, duration: coupon.duration, months: coupon.duration !== 'repeating' ? null : ends ? (ends.index - applies.index) * terms.count : coupon.duration_in_months,
            from: inTrial || coupon.duration === 'repeating' ? applies.date : aligned, priceIds: JSON.stringify(scoped ? [...new Set(covered.map((candidate: Row) => targetIds.price(idOf(candidate.price))))].sort() : []), note: label,
          })
        }
        // Stripe's own rule for a trial that ends with no way to pay: only "cancel" stops it.
        const customer = customerById.get(idOf(o.customer)), payable = o.default_payment_method ?? o.default_source ?? customer?.invoice_settings?.default_payment_method ?? customer?.default_source
        const trialPayment = o.status !== 'trialing' ? null : payable ? 'card' : o.trial_settings?.end_behavior?.missing_payment_method === 'cancel' ? 'none' : null
        if (o.schedule) note(source, `Stripe subscription schedule ${idOf(o.schedule)} is recorded, not executed; schedule its future phases as changes in Nectar`)
        if (o.collection_method === 'send_invoice' && Number.isSafeInteger(o.days_until_due) && o.days_until_due !== business.payment_terms_days)
          note(source, `Stripe gives this customer ${o.days_until_due} days to pay an invoice; here it would have your usual ${business.payment_terms_days}. Set the customer's payment terms before issuing invoices`)
        if (o.default_tax_rates?.length) note(source, 'Stripe tax rates are not moved; Nectar applies its declared tax policy')
        const billingAnchorDate = anchorDay > 28 || terms.unit !== 'month' || terms.count !== 1 ? anchor : null
        const id = targetIds.subscription(o.id)
        if (conflict('subscription', id, source)) return reject(source, kept)
        if (!existing.has(`subscription:${id}`)) create.subscription++
        mappedSubscriptions.add(o.id)
        return { effects: [effect('subscription', id, { customerId, externalId: o.id, anchorDay: Math.min(anchorDay, 28), startDate: start, trialEnd, endDate: end && end > start ? end : null, providerRef: o.id, scheduleRef: o.schedule ? idOf(o.schedule) : null, collection: String(o.collection_method ?? ''), ...(billingAnchorDate ? { billingAnchorDate } : {}), ...(trialPayment ? { trialPayment } : {}), items: mapped.sort((a, b) => a.id.localeCompare(b.id)), amendments: amendments.sort((a, b) => a.id.localeCompare(b.id)), ...(amountCoupons.length ? { amountCoupons: amountCoupons.sort((a, b) => a.id.localeCompare(b.id)) } : {}) })] }
      }
      // Credit notes retain exact source numbers and amounts as read-only custody.
      // They never create a Nectar credit or change native/imported balances.
      if (source.kind === 'credit_note') {
        const customerId = customerTarget(idOf(o.customer))
        const invoice = (lists.invoices ?? []).find(i => i.id === idOf(o.invoice) && i.status !== 'draft' && idOf(i.customer) === idOf(o.customer))
        if (!customerId || !invoice || !mappedInvoices.has(invoice.id) && !existing.has(`invoice:${targetIds.invoice(invoice.id)}`)) return reject(source, 'credit note needs its captured invoice and matching customer')
        if (!['issued','void'].includes(o.status) || typeof o.number !== 'string' || !o.number || !Number.isSafeInteger(o.total) || o.total < 0 || o.currency !== currency) return reject(source, 'unsupported credit-note status, number, currency or amount')
        const evidence = stripeCreditEvidence(o, historyContext)
        if (evidence.reason !== undefined) return reject(source, evidence.reason)
        const id = hex(`nectar:stripe:credit_note:${o.id}`)
        if (conflict('credit_note', id, source)) return reject(source, kept)
        if (!existing.has(`credit_note:${id}`)) create.credit_note++
        return { effects: [effect('credit_note', id, { provider:'stripe', providerRef:o.id, customerId, subscriptionId:null, number:o.number, status:o.status, periodStart:dateOf(o.created), periodEnd:null, totalCents:o.total, paidCents:0, remainingCents:0, lines:JSON.stringify({ invoice:idOf(o.invoice) }), ...evidence.value })] }
      }
      // Invoices: read-only history for shadow comparison.
      if (o.status === 'draft') return reject(source, 'draft invoices are not history; they are skipped')
      const customerId = customerTarget(idOf(o.customer))
      if (!customerId) return reject(source, `customer ${idOf(o.customer)} is not in customers.json`)
      const subscriptionStripe = idOf(o.subscription ?? o.parent?.subscription_details?.subscription)
      const capturedSubscription = lists.subscriptions.find(s => s.id === subscriptionStripe)
      if (capturedSubscription && idOf(capturedSubscription.customer) !== idOf(o.customer)) return reject(source, 'invoice subscription belongs to a different captured customer')
      const movedTo = subscriptionStripe && (mappedSubscriptions.has(subscriptionStripe) || existing.has(`subscription:${targetIds.subscription(subscriptionStripe)}`)) ? targetIds.subscription(subscriptionStripe) : null
      const earlier = billOf.get(targetIds.invoice(o.id)), subscriptionId = earlier === undefined ? movedTo : earlier
      if (movedTo && earlier === null) note(source, 'came with an earlier move, before its subscription did, and stays as it is; the check cannot compare the first bill here with it')
      const evidence = stripeInvoiceEvidence(o, historyContext)
      if (evidence.reason !== undefined) return reject(source, evidence.reason)
      const { lines, discountCents: discount, ...original } = evidence.value
      // Stripe reports discounts on the invoice, not as lines: keep them as one discount line for comparison.
      if (discount && lines.length) lines.push({ description: 'Discounts', amount_cents: -discount, quantity: null, price_ref: null, kind: 'discount', period_start: lines[0].period_start, period_end: lines[0].period_end, proration: false })
      const id = targetIds.invoice(o.id)
      if (conflict('invoice', id, source)) return reject(source, kept)
      if (!existing.has(`invoice:${id}`)) create.invoice++
      mappedInvoices.add(o.id)
      return { effects: [effect('invoice', id, { provider: 'stripe', providerRef: o.id, customerId, subscriptionId, number: String(o.number ?? ''), status: String(o.status), periodStart: dateOf(o.period_start), periodEnd: dateOf(o.period_end), totalCents: Number(o.total ?? 0), paidCents: Number(o.amount_paid ?? 0), remainingCents: Number(o.amount_remaining ?? 0), lines: JSON.stringify(lines), ...original })] }
    },
  }, context)

  const prior = await read(records)
  const conflicts = plan.entries.flatMap(({ identity, source, effects }) => {
    const before = prior.get(identity)
    if (!before || before.source_hash === source.payloadHash && before.effects_hash === sha256(canonicalJson(effects))) return []
    return [{ record: at(source), reason: before.source_hash !== source.payloadHash ? 'changed in Stripe since it was imported' : 'reads differently beside the other records of this capture' }]
  })
  insist(!conflicts.length, 'stripe_capture_conflicts_with_import', 409, conflicts)

  const [{ through }] = await all(env, 'SELECT MAX(period) AS through FROM nc_period_closes'), open = through && nextMonth(through)
  const preview: Preview = {
    source: namespace, fingerprint: plan.fingerprint, counts: plan.counts as unknown as Json, create, rejected, attention, coverage,
    gaps: [
      'Stripe keeps card details; they are not part of this move. Check what can start here also names how each customer can pay a bill from here.',
      'Moved-in subscriptions are in shadow: Nectar rates them and compares with Stripe, but issues nothing until the owner starts it here at a cutover date. Check what is ready after applying.',
      ...(open && create.invoice ? [`Months before ${open} are closed and stay as they are. Whatever the new invoices bill or earn before ${open} is reported in ${open}.`] : []),
      ...(lists.invoices ? [] : ['No invoices.json: without Stripe invoices there is nothing to compare shadow drafts against.']),
      ...(lists.credit_notes ? [] : ['No credit_notes.json: imported credit-note numbering is not captured.']),
      ...HISTORY_FILES.filter(name => !lists[name]).map(name => `No ${name}.json: that historical record kind is not captured.`),
      'Keep billing in Stripe until you start a subscription here. Check what can start here compares its last Stripe bill first; no bill run is needed for that.',
    ],
    carry,
  }
  return { plan, preview }
}
