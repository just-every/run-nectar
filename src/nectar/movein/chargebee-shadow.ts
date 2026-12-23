// Chargebee Product Catalog 2.0 list captures for a single company's shadow run.
import type { Bindings } from '../../auth.server'
import { canonicalJson, planD1Import, sha256, type D1ImportContext, type Json, type MappingResult, type SourceRecord, type TargetEffect } from '../../modules/import-kit/src/d1/index'
import { nonMonthlyArrears } from '../billing-calendar'
import { requireBusiness } from '../business'
import { all, insist, type Row } from '../core'
import type { Input } from '../input'
import { duplicateCapturedSource, readCapture, type Preview } from './capture'
import { chargebeeBillingContacts } from './billing-contacts'
import { billingContactNotes, customerMoney, orderAttention, ownFields, subscriptionNotes } from './chargebee-attention'
import { chargebeeBillSettings } from './chargebee-bill-settings'
import { object, originalOnlyFields, text, type CapturedKind } from './chargebee-fields'
import { billsWholePeriod, captureDate, invoiceLines, sourceRef } from './chargebee-invoice'
import { AGREED_PRICE, priceVersions, type PriceVersion } from './chargebee-prices'
import { chargebeeCustomerTax, taxedCustomers } from './chargebee-tax'
import { mapSubscription, type MappedPrice, type MappedSubscription } from './chargebee-subscription'
import { agreedAmounts, cents, chargebeeBillingTerms, dollars, itemPriceRefusal, periodName, supportedCurrency } from './chargebee-terms'
import { chargebeeReference, chargebeeSite, MOVE_SOURCES } from './sources'

const REQUIRED = ['manifest', 'customers', 'item_prices', 'subscriptions', 'invoices'] as const
export const CHARGEBEE_FILES = [...REQUIRED, 'coupons'] as const
const lists = [['customers', 'customer'], ['item_prices', 'item_price'], ['subscriptions', 'subscription'], ['invoices', 'invoice']] as const
const namespace = 'chargebee'
const statuses: Record<string, string> = { paid: 'paid', posted: 'open', payment_due: 'open', not_paid: 'open', voided: 'void' }
const locationOf = (source: SourceRecord) => `${source.location.artifact} #${source.location.row} (${(source.payload as Row).id})`

export async function buildChargebeeShadowImport(env: Bindings, input: Input, context: D1ImportContext) {
  const business = await requireBusiness(env), { timezone: zone, currency: ownCurrency } = business
  input.only(['source', 'fingerprint', 'returnTo', 'untaxed_reference', ...CHARGEBEE_FILES.flatMap(name => [name, `${name}_b64`, `${name}_name`])])
  insist(CHARGEBEE_FILES.every(name => !input.has(name) || !input.has(`${name}_b64`)), 'duplicate_capture_file')
  const untaxedReference = input.text('untaxed_reference', { max: 120, optional: true })
  const { files, parsed, hashes, carry, artifacts } = await readCapture(input, CHARGEBEE_FILES, REQUIRED)
  const manifest = parsed.manifest
  insist(manifest?.source === namespace, 'invalid_manifest')
  const site = manifest.site
  insist(typeof site === 'string' && chargebeeSite.test(site), 'chargebee_site_required')
  insist(object(manifest.files) && Object.keys(manifest.files).every(name => name === 'coupons' || lists.some(([file]) => file === name)), 'unsupported_capture_files')
  const externalId = (ref: string) => chargebeeReference(site, ref)
  const targetId = (kind: string, ref: string) => sha256(canonicalJson(['nectar', namespace, site, kind, ref])).slice(0, 32)
  const coverage: Preview['coverage'] = [], records: SourceRecord[] = []
  const captured = new Map<string, Map<string, Row>>()
  const read = (file: Exclude<typeof CHARGEBEE_FILES[number], 'manifest'>, kind: string) => {
    const response = parsed[file], declared = manifest.files?.[file]
    insist(Array.isArray(response?.list), 'not_a_chargebee_list', 400, { file })
    const rows = response.list.map((entry: Row) => entry?.[kind]) as Row[]
    const count = typeof declared?.count === 'number' ? declared.count : null
    coverage.push({ file, manifest: count, found: rows.length, complete: (response.next_offset == null || response.next_offset === '')
      && response.has_more !== true && declared?.has_more === false && count === rows.length })
    const invalid = duplicateCapturedSource(rows)
    insist(!invalid && rows.every(row => sourceRef(row.id)), 'invalid_capture_source', 400, { file, reason: invalid ?? 'invalid source id' })
    captured.set(kind, new Map(rows.map(row => [row.id, row])))
    return rows
  }
  for (const [file, kind] of lists) {
    for (const [index, row] of read(file, kind).entries()) {
      const payload = row as Json
      records.push({ namespace, kind, sourceId: `${kind}:${site}:${row.id}`, payload, payloadHash: sha256(canonicalJson(payload)),
        artifactHash: hashes[file], location: { artifact: files[file]!.filename, row: index + 1 } })
    }
  }
  // Coupons are read for the subscriptions that hold them; they are not records of their own.
  if (parsed.coupons) read('coupons', 'coupon')
  else insist(!manifest.files.coupons, 'capture_incomplete', 400, { file: 'coupons' })
  const incomplete = coverage.filter(entry => !entry.complete)
  insist(!incomplete.length, 'capture_incomplete', 400, incomplete)

  const customerRows = await all(env, 'SELECT id, external_id FROM nc_customers')
  const customers = new Map(customerRows.map(row => [row.external_id, row]))
  const erased = new Set((await all(env, 'SELECT record_id FROM nc_erased_records')).map(row => row.record_id))
  insist(![...captured.get('customer')!.keys()].some(ref => erased.has(targetId('customer', ref))), 'erased_import_source', 409)
  const products = new Map((await all(env, 'SELECT id, code FROM nc_products')).map(row => [row.code, row.id]))
  const prices = new Set((await all(env, "SELECT id FROM nc_prices WHERE origin = 'import'")).map(row => row.id))
  const subscriptions = new Map((await all(env, 'SELECT id, external_id FROM nc_subscriptions')).map(row => [row.external_id, row.id]))
  const invoices = new Map((await all(env, "SELECT id, provider_ref FROM nc_incumbent_invoices WHERE provider = 'chargebee'")).map(row => [row.provider_ref, row.id]))

  // A customer is billed in the one currency of its running subscriptions, whatever currency Chargebee prefers for a new one.
  const billedIn = new Map<string, Set<string>>()
  for (const sub of captured.get('subscription')!.values()) if (sub.status !== 'cancelled' && supportedCurrency(sub.currency_code))
    billedIn.set(sub.customer_id, (billedIn.get(sub.customer_id) ?? new Set()).add(sub.currency_code))
  const currencyOf = (customer: Row) => {
    const used = [...billedIn.get(customer.id) ?? []], preferred = customer.preferred_currency_code
    return used.length === 1 ? used[0] : supportedCurrency(preferred) ? preferred : ownCurrency
  }
  // Absent for USD, so journal snapshots taken before other currencies moved still match.
  const moneyIn = (currency: string): Record<string, Json> => currency === 'USD' ? {} : { currency }
  const taxed = taxedCustomers(captured.get('invoice')!.values())
  const subscriptionsOf = new Map<string, Row[]>()
  for (const sub of captured.get('subscription')!.values()) subscriptionsOf.set(sub.customer_id, [...subscriptionsOf.get(sub.customer_id) ?? [], sub])
  const agreed = agreedAmounts(captured.get('subscription')!.values(), captured.get('item_price')!)
  const productOf = (o: Row) => { const id = targetId('product', o.id); return { id, code: `chargebee-${id}` } }
  const versionEffect = (o: Row, { id, amount, version }: PriceVersion): TargetEffect => {
    const terms = chargebeeBillingTerms(o.period_unit, o.period)!
    return { targetKind: 'price', targetId: id, value: { productId: productOf(o).id, version, kind: o.pricing_model === 'flat_fee' ? 'flat' : 'seat', unitAmount: dollars(amount),
      meterId: null, taxable: 1, nickname: periodName(terms), providerRef: o.id, ...moneyIn(o.currency_code),
      ...(nonMonthlyArrears(terms) ? { billing: { ...terms } } : {}), source: namespace } }
  }
  const itemPriceEffects = (o: Row, versions: PriceVersion[]): TargetEffect[] => [
    { targetKind: 'product', targetId: productOf(o).id, value: { code: productOf(o).code, name: (text(o.external_name) || text(o.name) || o.id).slice(0, 120), description: '', providerRef: o.id } },
    ...versions.filter(row => !row.later).map(row => versionEffect(o, row)),
  ]
  // Rejected ones, such as a tiered price, never arrive, so they need no versions.
  const versions = await priceVersions(env, records.filter(source => source.kind === 'item_price' && !itemPriceRefusal(source.payload as Row)).map(source => {
    const o = source.payload as Row, amounts = new Map([o.price as number, ...agreed.get(o.id) ?? []].map((amount, index) => [amount, index ? targetId('price', canonicalJson([o.id, amount])) : targetId('item_price', o.id)]))
    return { source, productId: productOf(o).id, amounts, effects: rows => itemPriceEffects(o, rows) }
  }))
  records.splice(0, records.length, ...records.flatMap(source => [source, ...(versions.get(source.sourceId) ?? []).filter(row => source.kind === 'item_price' && row.later).map((row): SourceRecord => {
    const payload = { id: (source.payload as Row).id, unit_price: row.amount }
    return { ...source, kind: AGREED_PRICE, sourceId: `${AGREED_PRICE}:${site}:${payload.id}:${row.amount}`, payload, payloadHash: sha256(canonicalJson(payload)) }
  })]))

  const rejected: Preview['rejected'] = [], attention: Preview['attention'] = [], said: { file: string; location: string; reason: string }[] = [], kept: typeof said = []
  const create = { customer: 0, product: 0, price: 0, subscription: 0, invoice: 0 }
  const mappedCustomers = new Map<string, { id: string; currency: string }>(), mappedPrices = new Map<string, MappedPrice>()
  const mappedSubscriptions = new Map<string, MappedSubscription>()
  const plan = await planD1Import({ artifacts, records, diagnostics: [] }, {
    version: MOVE_SOURCES.chargebee,
    map(source): MappingResult {
      const o = source.payload as Row
      if (source.kind === AGREED_PRICE) return { effects: [versionEffect(captured.get('item_price')!.get(o.id)!, versions.get(`item_price:${site}:${o.id}`)!.find(row => row.amount === o.unit_price)!)] }
      const location = locationOf(source)
      const reject = (reason: string) => { rejected.push({ location, reason }); return { effects: [], rejection: reason } }
      const note = (reason: string) => attention.push({ location, reason })
      const keep = (reason: string) => kept.push({ file: source.location.artifact, location, reason })
      const id = targetId(source.kind, o.id)
      const external = externalId(o.id)
      if (['customer', 'subscription'].includes(source.kind)) for (const reason of ownFields(o)) said.push({ file: source.location.artifact, location, reason })
      const retained = originalOnlyFields(o, source.kind as CapturedKind)
      if (retained.length) keep(`Source fields retained in the original file only: ${retained.join(', ')}.`)
      if (source.kind === 'customer') {
        if (o.deleted) return reject('deleted in Chargebee')
        const existing = customers.get(external)
        if (existing && existing.id !== id) return reject('the Chargebee customer ID conflicts with an existing Nectar customer')
        const name = text(o.company) || [text(o.first_name), text(o.last_name)].filter(Boolean).join(' ') || o.id
        const address = o.billing_address
        const email = (text(address?.email) || text(o.email)).toLowerCase()
        if (email && (email.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return reject('invalid billing email')
        if (!existing) create.customer++
        const currency = currencyOf(o)
        mappedCustomers.set(o.id, { id, currency })
        const addressText = [address?.line1, address?.line2, address?.line3, address?.city, address?.state, address?.zip, address?.country].map(text).filter(Boolean).join(', ')
        const copied = chargebeeBillingContacts(o, email, address => targetId('contact', canonicalJson([o.id, address])))
        const tax = chargebeeCustomerTax(o, business, taxed.get(o.id), untaxedReference), bills = chargebeeBillSettings(o, subscriptionsOf.get(o.id) ?? [], business)
        for (const line of [...customerMoney(o, currency), ...tax.own, ...bills.own, ...billingContactNotes(copied)]) note(`${name.slice(0, 160)} ${line}`)
        for (const reason of [...tax.shared, ...bills.shared]) said.push({ file: source.location.artifact, location, reason })
        if (!email) note('no billing email was captured')
        if (name.length > 160 || addressText.length > 400) note('the name or address exceeds Nectar’s limit. The full value is in the original file.')
        return { effects: [{ targetKind: 'customer', targetId: id, value: {
          externalId: external, name: name.slice(0, 160), billingEmail: email,
          address: addressText.slice(0, 400),
          ...tax.value, ...bills.value, providerRef: external, ...moneyIn(currency),
          ...(copied.contacts.length ? { contacts: copied.contacts.map(contact => ({ ...contact })) } : {}),
        } }] }
      }
      if (source.kind === 'item_price') {
        const refusal = itemPriceRefusal(o)
        if (refusal) return reject(refusal)
        // The capture has price resources, so each one supplies its own catalogue entry.
        const product = productOf(o), mine = versions.get(source.sourceId)!
        if (products.has(product.code) && products.get(product.code) !== product.id) return reject('the catalogue code is already in use')
        if (!products.has(product.code)) create.product++
        create.price += mine.filter(row => !prices.has(row.id)).length
        mappedPrices.set(o.id, { kind: o.pricing_model === 'flat_fee' ? 'flat' : 'seat', currency: o.currency_code, terms: chargebeeBillingTerms(o.period_unit, o.period)!,
          amounts: new Map(mine.map(row => [row.amount, row.id])), list: o.price })
        return { effects: itemPriceEffects(o, mine) }
      }
      if (source.kind === 'subscription') {
        const result = mapSubscription(o, { customers: mappedCustomers, prices: mappedPrices, itemPrices: captured.get('item_price')!, coupons: captured.get('coupon') ?? null,
          zone, targetId, itemRef: (sub, price) => targetId('item', canonicalJson([sub, price])) })
        if (result.reason !== undefined) return reject(result.reason)
        const existing = subscriptions.get(external)
        if (existing && existing !== id) return reject('the Chargebee subscription ID conflicts with an existing Nectar subscription')
        if (!existing) create.subscription++
        mappedSubscriptions.set(o.id, result.mapped)
        for (const reason of subscriptionNotes(o, value => captureDate(value, zone))) note(reason)
        return { effects: [{ targetKind: 'subscription', targetId: id, value: { ...result.value, externalId: external, providerRef: external, source: namespace } as Record<string, Json> }] }
      }

      const status = Object.hasOwn(statuses, o.status) ? statuses[o.status] : null
      const issueDate = captureDate(o.date, zone), dueDate = captureDate(o.due_date, zone)
      if (!status || !supportedCurrency(o.currency_code) || !issueDate || (o.due_date != null && !dueDate)
        || ![o.total, o.tax, o.amount_paid, o.amount_due].every(cents))
        return reject('invoice needs a supported final status, date, currency and amounts in integer cents')
      const customer = mappedCustomers.get(o.customer_id)
      if (!customer) return reject('invoice needs its captured customer')
      if (customer.currency !== o.currency_code) return reject(`its customer is billed in ${customer.currency} here, and this invoice is in ${o.currency_code}`)
      if (o.price_type === 'tax_inclusive' || (o.tax && o.price_type !== 'tax_exclusive')) return reject('invoice comparison needs tax-exclusive lines')
      const lines = invoiceLines(o, captured.get('item_price')!, zone, site)
      if (!lines) return reject('invoice needs complete lines with dates, cent amounts and captured recurring item prices')
      if (lines.reduce((sum, line) => sum + BigInt(line.amount_excluding_tax_cents), BigInt(o.tax)) !== BigInt(o.total))
        return reject('invoice line amounts, discounts and tax do not add up to the captured total')
      const refs = new Set([o.subscription_id, ...o.line_items.map((line: Row) => line.subscription_id)].filter(ref => ref != null))
      if ([...refs].some(ref => !sourceRef(ref) || captured.get('subscription')!.get(ref)?.customer_id !== o.customer_id))
        return reject('invoice subscription references must belong to the captured customer')
      const sub = refs.size === 1 ? mappedSubscriptions.get([...refs][0]) : undefined
      const starts = lines.map(line => line.period_start).sort(), ends = lines.map(line => line.period_end).sort()
      const comparable = !!sub && billsWholePeriod(o, lines, sub, ref => mappedPrices.has(ref), zone)
      if (!comparable) keep('retained as history. Shadow comparison requires a full period of recurring lines for one subscription.')
      const existing = invoices.get(external)
      if (existing && existing !== id) return reject('the original invoice number is already used as a source reference')
      if (!existing) create.invoice++
      return { effects: [{ targetKind: 'invoice', targetId: id, value: {
        provider: namespace, providerRef: external, customerId: customer.id, subscriptionId: sub?.id ?? null,
        number: o.id, status, issueDate, dueDate, currency: o.currency_code.toLowerCase(),
        periodStart: starts[0], periodEnd: ends.at(-1)!, totalCents: o.total, taxCents: o.tax, paidCents: o.amount_paid, remainingCents: o.amount_due,
        lines: JSON.stringify(lines), sourceJson: JSON.stringify({ shadowComparable: comparable }),
      } }] }
    },
  }, context)
  const prior = new Map((await all(env, "SELECT s.identity, s.source_hash, s.effects_hash FROM ik_sources s JOIN json_each(?) ids ON s.identity=ids.value",
    JSON.stringify(plan.entries.map(entry => entry.identity)))).map(row => [row.identity, row]))
  const conflicts = plan.entries.flatMap(entry => {
    const claim = prior.get(entry.identity)
    return claim && (claim.source_hash !== entry.source.payloadHash || claim.effects_hash !== sha256(canonicalJson(entry.effects)))
      ? [{ file: entry.source.location.artifact, row: entry.source.location.row }] : []
  })
  insist(!conflicts.length, 'chargebee_capture_conflicts_with_import', 409, conflicts)
  const mapped = plan.entries.filter(entry => entry.effects.length > 0).map(entry => ({
    location: locationOf(entry.source), targets: entry.effects.map(effect => effect.targetKind), existing: prior.has(entry.identity),
  }))
  const preview: Preview = { source: namespace, fingerprint: plan.fingerprint, counts: plan.counts as unknown as Json, create, mapped, rejected, attention: orderAttention(attention, [...said, ...kept]), coverage, carry,
    gaps: [
      'Nectar imports flat-fee and per-unit terms billed every so many days, weeks, months or years, in USD, CAD, EUR, GBP, AUD and NZD. Rejected subscriptions stay in Chargebee.',
      'GET shadow/check compares each imported subscription with its last Chargebee invoice and shows what it bills first here.',
      'Fields outside the supported billing facts remain in the owner-only originals.',
      'Imported subscriptions bill nothing until the owner starts them here, each from a renewal Chargebee has not billed. Until then, and for every invoice Chargebee has issued, Chargebee bills and collects.',
      'Saved cards and bank mandates stay with Chargebee and its payment gateway. A card in your own Stripe account can go on here once the owner has linked the customer to it: GET shadow/check lists them. Nectar charges none by itself. Everybody else pays each invoice here, by a transfer or, where company and bill are both in US dollars, on a pay page.',
    ] }
  return { plan, preview }
}
