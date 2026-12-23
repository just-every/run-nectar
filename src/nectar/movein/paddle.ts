// Maps Paddle Billing lists the owner captured to the shared move-in targets. Paddle is the seller
// of record: only customers whose subscription can be billed here come over, and nothing of the rest is kept.
import type { Bindings } from '../../auth.server'
import { canonicalJson, planD1Import, sha256, type D1ImportContext, type Json, type MappingResult, type SourceRecord } from '../../modules/import-kit/src/d1/index'
import { nonMonthlyArrears } from '../billing-calendar'
import { requireBusiness } from '../business'
import { all, insist, type Row } from '../core'
import { decimalText } from '../decimal'
import type { Input } from '../input'
import { duplicateCapturedSource, readCapture, type Preview } from './capture'
import { paddleInvoice, taxInsidePrice } from './paddle-invoice'
import { priceVersions, soldPrices, targetId } from './paddle-prices'
import { paddleTerms, type PaddleItem, type PaddleTerms } from './paddle-terms'
import { paddleReference } from './sources'

export const PADDLE_FILES = ['manifest', 'customers', 'addresses', 'businesses', 'subscriptions', 'transactions', 'discounts'] as const
type FileName = typeof PADDLE_FILES[number]
const REQUIRED = PADDLE_FILES.filter(name => name !== 'discounts')
const namespace = 'paddle'
const text = (value: unknown) => typeof value === 'string' ? value.trim() : ''

export async function buildPaddleImport(env: Bindings, input: Input, context: D1ImportContext) {
  const { timezone: zone, currency } = await requireBusiness(env)
  const { files, parsed, hashes, carry, artifacts } = await readCapture(input, PADDLE_FILES, REQUIRED)
  insist(parsed.manifest?.source === namespace, 'invalid_manifest')
  const coverage: Preview['coverage'] = [], lists = {} as Record<FileName, Row[]>
  for (const file of PADDLE_FILES.filter(name => name !== 'manifest')) {
    const declared = parsed.manifest.files?.[file]
    if (!parsed[file]) { insist(!declared, 'capture_incomplete', 400, { file }); lists[file] = []; continue }
    insist(Array.isArray(parsed[file].data), 'not_a_paddle_list', 400, { file })
    lists[file] = parsed[file].data
    const count = typeof declared?.count === 'number' ? declared.count : null
    coverage.push({ file, manifest: count, found: lists[file].length, complete: declared?.has_more === false && parsed[file].meta?.pagination?.has_more !== true && count === lists[file].length })
    const invalid = duplicateCapturedSource(lists[file])
    insist(!invalid, 'invalid_capture_source', 400, { file, reason: invalid })
  }
  const incomplete = coverage.filter(entry => !entry.complete)
  insist(!incomplete.length, 'capture_incomplete', 400, incomplete)

  const index = (rows: Row[]) => new Map(rows.map(row => [row.id as string, row]))
  const customers = index(lists.customers), addresses = index(lists.addresses), businesses = index(lists.businesses), discounts = index(lists.discounts)
  const read = new Map(lists.subscriptions.map(sub => [sub.id as string, customers.has(sub.customer_id) ? paddleTerms(sub, addresses.get(sub.address_id), discounts, currency, zone) : `customer ${sub.customer_id} is not in customers.json`]))
  const moves = (sub: Row) => typeof read.get(sub.id) !== 'string'
  const moving = new Map<string, Row[]>()
  for (const sub of lists.subscriptions.filter(moves)) moving.set(sub.customer_id, [...moving.get(sub.customer_id) ?? [], sub])
  const items = lists.subscriptions.filter(moves).flatMap(sub => (read.get(sub.id) as PaddleTerms).items)
  const seats = new Set(items.filter(item => item.quantity > 1).map(item => item.price.id))

  const erased = new Set((await all(env, 'SELECT record_id FROM nc_erased_records')).map(row => row.record_id))
  insist(![...moving.keys()].some(ref => erased.has(targetId('customer', ref))), 'erased_import_source', 409)
  const held = new Set((await all(env, "SELECT id FROM nc_customers UNION ALL SELECT id FROM nc_products UNION ALL SELECT id FROM nc_prices UNION ALL SELECT id FROM nc_subscriptions UNION ALL SELECT id FROM nc_incumbent_invoices")).map(row => row.id))
  const native = new Set((await all(env, "SELECT external_id AS ref FROM nc_customers WHERE origin = 'native' UNION ALL SELECT external_id FROM nc_subscriptions WHERE origin = 'native' UNION ALL SELECT code FROM nc_products WHERE origin = 'native'")).map(row => row.ref))

  const records: SourceRecord[] = []
  const record = (kind: string, sourceId: string, payload: Json, file: FileName, row: number) => records.push({ namespace, kind, sourceId, payload, payloadHash: sha256(canonicalJson(payload)), artifactHash: hashes[file], location: { artifact: files[file]!.filename, row: row + 1 } })
  // Paddle nests each price and its product in the subscription, so those are read from there, once each, and
  // only the parts a bill depends on: Paddle touches the rest, and a later batch must still match an earlier one.
  const sold = await soldPrices(env), prices = new Map<string, PaddleItem>(), products = new Set<string>()
  for (const [row, sub] of lists.subscriptions.entries()) if (moves(sub)) for (const { key, price, product, ...item } of (read.get(sub.id) as PaddleTerms).items) {
    if (!products.has(product.id)) { products.add(product.id); record('product', product.id, { id: product.id, name: text(product.name), description: text(product.description) }, 'subscriptions', row) }
    if (!prices.has(key)) {
      prices.set(key, { key, price, product, ...item })
      record('price', key, { id: price.id, name: text(price.name), description: text(price.description), billing_cycle: price.billing_cycle }, 'subscriptions', row)
    }
  }
  const versions = priceVersions([...prices.values()], sold)
  // A price keeps the kind it came over with. One that Paddle sells by number is a price per seat, whoever moves first.
  const kindOf = (item: PaddleItem) => sold.held.get(targetId('price', item.key))?.kind ?? (item.price.quantity?.maximum === 1 && !seats.has(item.price.id) ? 'flat' : 'seat')
  for (const [row, customer] of lists.customers.entries()) record('customer', customer.id, customer as Json, 'customers', row)
  for (const [row, sub] of lists.subscriptions.entries()) record('subscription', sub.id, sub as Json, 'subscriptions', row)
  for (const [row, transaction] of lists.transactions.entries()) if (moving.has(transaction.customer_id)) record('invoice', transaction.id, transaction as Json, 'transactions', row)
  const left = lists.transactions.filter(row => !moving.has(row.customer_id)).length

  const rejected: Preview['rejected'] = left ? [{ location: files.transactions!.filename, reason: `${left} transactions belong to customers who stay at Paddle; none was read` }] : []
  const attention: Preview['attention'] = [], create: Record<string, number> = { product: 0, price: 0, customer: 0, subscription: 0, invoice: 0 }
  const plan = await planD1Import({ artifacts, records, diagnostics: [] }, {
    version: context.mappingVersion,
    map(source): MappingResult {
      const o = source.payload as Row, location = `${source.location.artifact} #${source.location.row} (${source.sourceId})`, id = targetId(source.kind, source.sourceId)
      const reject = (reason: string) => { rejected.push({ location, reason }); return { effects: [], rejection: reason } }
      const note = (reason: string) => attention.push({ location, reason })
      const effect = (value: Record<string, Json>): MappingResult => { if (!held.has(id)) create[source.kind]++; return { effects: [{ targetKind: source.kind, targetId: id, value }] } }
      if (source.kind === 'product') {
        const code = o.id.toLowerCase()
        if (native.has(code)) return reject(`a Nectar product with code ${code} already exists`)
        return effect({ code, name: (text(o.name) || code).slice(0, 120), description: text(o.description).slice(0, 500), providerRef: o.id })
      }
      if (source.kind === 'price') {
        const item = prices.get(source.sourceId)!, terms = (read.get(lists.subscriptions[source.location.row! - 1].id) as PaddleTerms).terms
        return effect({ productId: targetId('product', item.product.id), version: versions.get(item.key)!, kind: kindOf(item), unitAmount: decimalText(BigInt(item.amount) * 10_000n), meterId: null, taxable: 1,
          nickname: (text(o.name) || text(o.description)).slice(0, 80), providerRef: o.id, source: namespace, ...(currency === 'USD' ? {} : { currency }), ...(nonMonthlyArrears(terms) ? { billing: { ...terms } } : {}) })
      }
      if (source.kind === 'customer') {
        const subs = moving.get(o.id)
        if (!subs) return reject('no subscription of this customer can move, so the customer stays at Paddle')
        if (native.has(o.id)) return reject('a Nectar customer already has this Customer ID')
        const business = businesses.get(subs[0].business_id), address = addresses.get(subs[0].address_id), email = text(o.email).toLowerCase()
        const place = [address?.first_line, address?.second_line, address?.city, address?.region, address?.postal_code, address?.country_code].map(text).filter(Boolean).join(', ')
        if (!text(address?.first_line)) note('Paddle holds no street address. Ask the customer before the first bill, which goes out in your name')
        if (text(business?.tax_identifier)) note(`its tax number at Paddle is ${business!.tax_identifier}; enter it on the customer if your bills must show it`)
        for (const sub of subs) if (text(sub.billing_details?.purchase_order_number)) note(`its bills carry order number ${sub.billing_details.purchase_order_number}; enter it on the customer, with its payment terms`)
        return effect({ externalId: o.id, name: (text(business?.name) || text(o.name) || email || o.id).slice(0, 160), billingEmail: email, address: place.slice(0, 400), taxExempt: 0, taxExemptRef: '', providerRef: paddleReference(o.id), ...(currency === 'USD' ? {} : { currency }) })
      }
      if (source.kind === 'subscription') {
        const terms = read.get(o.id)!
        if (typeof terms === 'string') return reject(terms)
        if (native.has(o.id)) return reject('a Nectar subscription already has this ID')
        const single = terms.items.find(item => item.quantity > 1 && kindOf(item) === 'flat')
        if (single) return reject(`price ${single.price.id} came over earlier as one price, not a price per seat, and this customer has ${single.quantity}`)
        const day = Number(terms.anchor.slice(8)), { discount } = terms, itemId = (key: string) => targetId('item', `${o.id}:${key}`)
        if (terms.end && terms.end <= terms.start) return reject('it ends on the day it started, so there is nothing left to bill')
        if (o.status === 'past_due') note('its last payment failed at Paddle. That bill stays there; settle it before you stop the subscription at Paddle')
        const last = lists.transactions.filter(row => row.subscription_id === o.id && row.billed_at).sort((a, b) => b.billed_at.localeCompare(a.billed_at))[0]
        if (last && taxInsidePrice(last, terms.items)) note('its price at Paddle has tax inside it. It comes over but cannot start here until you agree a price without tax; the check after the move holds it')
        if (o.status === 'trialing') note('it is on trial, so there is no bill to compare its price with')
        return effect({ customerId: targetId('customer', o.customer_id), externalId: o.id, anchorDay: Math.min(day, 28), startDate: terms.start, trialEnd: terms.trialEnd, endDate: terms.end, providerRef: o.id, scheduleRef: null,
          collection: o.collection_mode === 'manual' ? 'send_invoice' : 'charge_automatically', source: namespace,
          ...(day > 28 || terms.terms.unit !== 'month' || terms.terms.count !== 1 ? { billingAnchorDate: terms.anchor } : {}),
          items: terms.items.map(item => ({ id: itemId(item.key), priceId: targetId('price', item.key), quantity: item.quantity, from: terms.start, to: null, providerRef: null })).sort((a, b) => a.id.localeCompare(b.id)),
          amendments: discount ? (discount.itemKeys ?? [null]).map(key => ({ id: targetId('discount', `${discount.ref}:${key ?? ''}`), ...(key ? { itemId: itemId(key) } : {}), kind: 'discount_percent', value: discount.percent, from: discount.from, to: discount.to, note: discount.label, status: 'approved' })).sort((a, b) => a.id.localeCompare(b.id)) : [] })
      }
      const invoice = paddleInvoice(o, currency, zone)
      if (typeof invoice === 'string') return reject(invoice)
      const mine = lists.subscriptions.find(sub => sub.id === o.subscription_id)
      return effect({ provider: namespace, providerRef: o.id, customerId: targetId('customer', o.customer_id), subscriptionId: mine && moves(mine) ? targetId('subscription', mine.id) : null, ...invoice })
    },
  }, context)
  const preview: Preview = { source: namespace, fingerprint: plan.fingerprint, counts: plan.counts as unknown as Json, create, rejected, attention, coverage, carry,
    gaps: [
      'Paddle sold in its own name and dealt with sales tax and VAT. From its first bill here your company is the seller and owes that tax itself. Nectar adds at most one rate you declare; it does not work out, report or pay tax.',
      'Cards, PayPal and wallets stay at Paddle. Every customer has to give you a new way to pay, or pay your bill by bank transfer.',
      'Moved-in subscriptions bill nothing until the owner starts them here. Paddle goes on billing until you cancel each one there, at the end of its period.',
      'Refunds, credits, one-time purchases, licence keys and customers who stay are not part of this move. Keep Paddle’s own export of them.',
    ] }
  return { plan, preview }
}
