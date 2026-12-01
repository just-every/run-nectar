// Chargebee Product Catalog 2.0 list captures for a single company's shadow run.
import type { Bindings } from '../../auth.server'
import { canonicalJson, planD1Import, sha256, type D1ImportContext, type Json, type MappingResult, type SourceRecord } from '../../modules/import-kit/src/d1/index'
import { requireBusiness } from '../business'
import { all, insist, type Row } from '../core'
import { isDate, localDate, periodContaining } from '../dates'
import { decimalText } from '../decimal'
import type { Input } from '../input'
import { duplicateCapturedSource, readCapture, type Preview } from './capture'
import { historyReference } from './history-reports'
import { MOVE_SOURCES } from './sources'

export const CHARGEBEE_FILES = ['manifest', 'customers', 'item_prices', 'subscriptions', 'invoices'] as const
const lists = [['customers', 'customer'], ['item_prices', 'item_price'], ['subscriptions', 'subscription'], ['invoices', 'invoice']] as const
const namespace = 'chargebee'
const targetId = (kind: string, ref: string) => sha256(`nectar:chargebee:${kind}:${ref}`).slice(0, 32)
const externalId = (ref: string) => `chargebee:${ref}`
const text = (value: unknown) => typeof value === 'string' ? value.trim() : ''
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const timestamp = (value: unknown): value is number => integer(value) && value <= 253402300799
const captureDate = (value: unknown, zone: string) => {
  const date = timestamp(value) ? localDate(value * 1000, zone) : null
  return isDate(date) ? date : null
}
// Chargebee day-based billing can report the inclusive last second of a term.
const lineEnd = (value: unknown, zone: string) => timestamp(value) ? captureDate(value + 1, zone) : null
const statuses: Record<string, string> = { paid: 'paid', posted: 'open', payment_due: 'open', not_paid: 'open', voided: 'void' }

function invoiceLines(invoice: Row, prices: Map<string, Row>, zone: string) {
  if (!Array.isArray(invoice.line_items) || !invoice.line_items.length) return null
  const seen = new Set<string>()
  const lines: Row[] = []
  for (const line of invoice.line_items) {
    if (!line || !historyReference(line.id) || seen.has(line.id) || !Number.isSafeInteger(line.amount)) return null
    const start = captureDate(line.date_from, zone), end = lineEnd(line.date_to, zone)
    if (!start || !end || end < start) return null
    seen.add(line.id)
    const recurring = ['plan_item_price', 'addon_item_price'].includes(line.entity_type)
    const price = recurring ? prices.get(line.entity_id) : undefined
    if (recurring && (!price || !['day', 'week', 'month', 'year'].includes(price.period_unit) || !integer(price.period) || price.period < 1)) return null
    if (line.discount_amount != null && line.discount_amount !== 0) return null
    lines.push({
      source_id: line.id, price_ref: historyReference(line.entity_id) ? line.entity_id : null,
      subscription_ref: historyReference(line.subscription_id) ? line.subscription_id : null,
      quantity: integer(line.quantity) ? line.quantity : null, amount_cents: line.amount,
      period_start: start, period_end: end, recurring,
      amount_excluding_tax_cents: line.amount, discount_amount_cents: 0,
      interval_unit: price?.period_unit ?? null, interval_count: price?.period ?? null,
    })
  }
  return lines
}

export async function buildChargebeeImport(env: Bindings, input: Input, context: D1ImportContext) {
  const { timezone: zone } = await requireBusiness(env)
  const { files, parsed, hashes, carry, artifacts } = await readCapture(input, CHARGEBEE_FILES, CHARGEBEE_FILES)
  const manifest = parsed.manifest
  insist(manifest?.source === namespace, 'invalid_manifest')
  const coverage: Preview['coverage'] = [], records: SourceRecord[] = []
  const captured = new Map<string, Map<string, Row>>()
  for (const [file, kind] of lists) {
    const response = parsed[file], declared = manifest.files?.[file]
    insist(Array.isArray(response?.list), 'not_a_chargebee_list', 400, { file })
    const rows = response.list.map((entry: Row) => entry?.[kind]) as Row[]
    const count = typeof declared?.count === 'number' ? declared.count : null
    coverage.push({ file, manifest: count, found: rows.length, complete: !response.next_offset && declared?.has_more === false && count === rows.length })
    const invalid = duplicateCapturedSource(rows)
    insist(!invalid && rows.every(row => historyReference(row.id)), 'invalid_capture_source', 400, { file, reason: invalid ?? 'invalid source id' })
    captured.set(kind, new Map(rows.map(row => [row.id, row])))
    for (const [index, row] of rows.entries()) {
      const payload = row as Json
      records.push({ namespace, kind, sourceId: `${kind}:${row.id}`, payload, payloadHash: sha256(canonicalJson(payload)),
        artifactHash: hashes[file], location: { artifact: files[file]!.filename, row: index + 1 } })
    }
  }
  const incomplete = coverage.filter(entry => !entry.complete)
  insist(!incomplete.length, 'capture_incomplete', 400, incomplete)

  const customerRows = await all(env, 'SELECT id, external_id, erased_at FROM nc_customers')
  const customers = new Map(customerRows.map(row => [row.external_id, row]))
  const erased = new Set(customerRows.filter(row => row.erased_at !== null).map(row => row.id))
  insist(![...captured.get('customer')!.keys()].some(ref => erased.has(targetId('customer', ref))), 'erased_import_source', 409)
  const products = new Map((await all(env, 'SELECT id, code FROM nc_products')).map(row => [row.code, row.id]))
  const prices = new Set((await all(env, "SELECT id FROM nc_prices WHERE origin = 'import'")).map(row => row.id))
  const subscriptions = new Map((await all(env, 'SELECT id, external_id FROM nc_subscriptions')).map(row => [row.external_id, row.id]))
  const invoices = new Map((await all(env, 'SELECT id, provider_ref FROM nc_incumbent_invoices')).map(row => [row.provider_ref, row.id]))
  const issuedNumbers = new Set((await all(env, "SELECT number FROM nc_invoices WHERE status = 'issued' UNION SELECT number FROM nc_credit_notes")).map(row => row.number))

  const rejected: Preview['rejected'] = [], attention: Preview['attention'] = []
  const create = { customer: 0, product: 0, price: 0, subscription: 0, invoice: 0 }
  const mappedCustomers = new Map<string, string>(), mappedPrices = new Map<string, { id: string; kind: string }>()
  const mappedSubscriptions = new Map<string, { id: string; anchorDay: number }>()
  const plan = await planD1Import({ artifacts, records, diagnostics: [] }, {
    version: MOVE_SOURCES.chargebee,
    map(source): MappingResult {
      const o = source.payload as Row
      const location = `${source.location.artifact} #${source.location.row} (${o.id})`
      const reject = (reason: string) => { rejected.push({ location, reason }); return { effects: [], rejection: reason } }
      const note = (reason: string) => attention.push({ location, reason })
      const id = targetId(source.kind, o.id)
      const external = externalId(o.id)
      if (source.kind === 'customer') {
        if (o.deleted) return reject('deleted in Chargebee')
        const existing = customers.get(external)
        if (existing && existing.id !== id) return reject('the Chargebee customer ID conflicts with an existing Nectar customer')
        if (!existing) create.customer++
        mappedCustomers.set(o.id, id)
        const name = text(o.company) || [text(o.first_name), text(o.last_name)].filter(Boolean).join(' ') || o.id
        const address = o.billing_address
        const email = (text(address?.email) || text(o.email)).toLowerCase()
        if (!email) note('no billing email was captured')
        return { effects: [{ targetKind: 'customer', targetId: id, value: {
          externalId: external, name: name.slice(0, 160), billingEmail: email,
          address: [address?.line1, address?.line2, address?.city, address?.state, address?.zip, address?.country].map(text).filter(Boolean).join(', ').slice(0, 400),
          taxExempt: 0, taxExemptRef: '', providerRef: o.id,
        } }] }
      }
      if (source.kind === 'item_price') {
        if (o.currency_code !== 'USD' || o.period_unit !== 'month' || o.period !== 1)
          return reject('only USD item prices billed every month are supported')
        if (!['plan', 'addon'].includes(o.item_type) || !['flat_fee', 'per_unit'].includes(o.pricing_model) || o.is_metered)
          return reject('only monthly flat-fee and per-unit plan or add-on prices are supported')
        if (!integer(o.price) || o.price_in_decimal != null)
          return reject('the item price must be captured in integer cents')
        // The capture has price resources, so each one supplies its own catalogue entry.
        const productId = targetId('product', o.id), code = `chargebee-${productId}`
        if (products.has(code) && products.get(code) !== productId) return reject('the catalogue code is already in use')
        if (!products.has(code)) create.product++
        if (!prices.has(id)) create.price++
        const kind = o.pricing_model === 'flat_fee' ? 'flat' : 'seat'
        mappedPrices.set(o.id, { id, kind })
        return { effects: [
          { targetKind: 'product', targetId: productId, value: { code, name: (text(o.external_name) || text(o.name) || o.id).slice(0, 120), description: '', providerRef: o.id } },
          { targetKind: 'price', targetId: id, value: { productId, version: 1, kind, unitAmount: decimalText(BigInt(o.price) * 10_000n),
            meterId: null, taxable: 1, nickname: o.id.slice(0, 80), providerRef: o.id, source: namespace } },
        ] }
      }
      if (source.kind === 'subscription') {
        const customerId = mappedCustomers.get(o.customer_id)
        if (!customerId) return reject('subscription needs its captured customer')
        if (!['active', 'in_trial', 'non_renewing', 'cancelled'].includes(o.status)) return reject('subscription status is outside the supported shadow terms')
        if (o.has_scheduled_changes || o.coupons?.length || o.discounts?.length || o.item_tiers?.length)
          return reject('scheduled changes, coupons, discounts and tiers need separate review')
        if (o.currency_code !== 'USD' || o.billing_period !== 1 || o.billing_period_unit !== 'month')
          return reject('only monthly USD subscription terms are supported')
        const start = captureDate(o.started_at ?? o.start_date ?? o.activated_at, zone)
        const anchor = captureDate(o.current_term_start ?? o.next_billing_at ?? o.started_at, zone)
        const anchorDay = anchor ? Number(anchor.slice(8)) : 0
        const trialEnd = captureDate(o.trial_end, zone)
        const end = o.status === 'non_renewing' ? lineEnd(o.current_term_end, zone) : captureDate(o.cancelled_at, zone)
        if (!start || anchorDay < 1 || anchorDay > 28 || (o.status === 'in_trial' && (!trialEnd || trialEnd <= start))
          || (['cancelled', 'non_renewing'].includes(o.status) && (!end || end <= start)))
          return reject('missing service dates or monthly anchor outside days 1–28')
        if (!Array.isArray(o.subscription_items) || o.subscription_items.length < 1 || o.subscription_items.length > 6)
          return reject('capture between one and six subscription items')
        const items = [], seen = new Set<string>()
        for (const item of o.subscription_items) {
          const ref = item?.item_price_id, price = mappedPrices.get(ref)
          if (!price || seen.has(ref) || !integer(item.quantity) || item.quantity < 1 || (price.kind === 'flat' && item.quantity !== 1))
            return reject('subscription needs distinct supported item prices with valid quantities')
          const sourcePrice = captured.get('item_price')!.get(ref)!
          if ((item.unit_price != null && item.unit_price !== sourcePrice.price) || item.unit_price_in_decimal != null || item.billing_cycles != null)
            return reject('contract price overrides and limited billing cycles need separate review')
          seen.add(ref)
          items.push({ id: targetId('item', canonicalJson([o.id, ref])), priceId: price.id, quantity: item.quantity, from: start, to: null, providerRef: ref })
        }
        const existing = subscriptions.get(external)
        if (existing && existing !== id) return reject('the Chargebee subscription ID conflicts with an existing Nectar subscription')
        if (!existing) create.subscription++
        mappedSubscriptions.set(o.id, { id, anchorDay })
        return { effects: [{ targetKind: 'subscription', targetId: id, value: { customerId, externalId: external,
          anchorDay, startDate: start, trialEnd: trialEnd && trialEnd > start ? trialEnd : null, endDate: end && end > start ? end : null,
          providerRef: o.id, scheduleRef: null, collection: o.auto_collection === 'on' ? 'charge_automatically' : '',
          items: items.sort((a, b) => a.id.localeCompare(b.id)), amendments: [], source: namespace } }] }
      }

      const status = Object.hasOwn(statuses, o.status) ? statuses[o.status] : null
      const issueDate = captureDate(o.date, zone), dueDate = captureDate(o.due_date, zone)
      if (!status || o.currency_code !== 'USD' || !issueDate || ![o.total, o.tax, o.amount_paid, o.amount_due].every(integer))
        return reject('invoice needs a supported final status, date and USD amounts in integer cents')
      const customerId = mappedCustomers.get(o.customer_id)
      if (!customerId) return reject('invoice needs its captured customer')
      if (o.price_type === 'tax_inclusive' || o.discount || (o.tax && o.price_type !== 'tax_exclusive'))
        return reject('invoice comparison needs tax-exclusive lines without discounts')
      const lines = invoiceLines(o, captured.get('item_price')!, zone)
      if (!lines) return reject('invoice needs complete undiscounted lines with dates, cent amounts and captured recurring item prices')
      if (lines.reduce((sum, line) => sum + BigInt(line.amount_cents), BigInt(o.tax)) !== BigInt(o.total))
        return reject('invoice line amounts and tax do not add up to the captured total')
      const refs = new Set([o.subscription_id, ...lines.map(line => line.subscription_ref)].filter(Boolean))
      if ([...refs].some(ref => !historyReference(ref) || captured.get('subscription')!.get(ref)?.customer_id !== o.customer_id))
        return reject('invoice subscription references must belong to the captured customer')
      const sub = refs.size === 1 ? mappedSubscriptions.get([...refs][0]) : undefined
      const starts = lines.map(line => line.period_start).sort(), ends = lines.map(line => line.period_end).sort()
      const period = sub ? periodContaining(sub.anchorDay, starts[0]) : null
      const comparable = status !== 'void' && period && lines.every(line =>
        line.period_start === period.start && line.period_end === period.end && line.recurring && line.quantity > 0
        && mappedPrices.has(line.price_ref))
        && new Set(lines.map(line => line.price_ref)).size === lines.length
      if (!comparable) note('retained as history. Shadow comparison requires a full period of recurring lines for one subscription.')
      const existing = invoices.get(o.id)
      if (existing && existing !== id) return reject('the original invoice number is already used as a source reference')
      if (issuedNumbers.has(o.id)) return reject('the original invoice number is already used for a Nectar document')
      if (!existing) create.invoice++
      return { effects: [{ targetKind: 'invoice', targetId: id, value: {
        provider: namespace, providerRef: o.id, customerId, subscriptionId: sub?.id ?? null,
        number: o.id, status, issueDate, dueDate, currency: 'usd',
        periodStart: starts[0], periodEnd: ends.at(-1)!, totalCents: o.total, taxCents: o.tax, paidCents: o.amount_paid, remainingCents: o.amount_due,
        lines: JSON.stringify(lines), sourceJson: JSON.stringify({ shadowComparable: !!comparable }),
      } }] }
    },
  }, context)
  const preview: Preview = { source: namespace, fingerprint: plan.fingerprint, counts: plan.counts as unknown as Json, create, rejected, attention, coverage, carry,
    gaps: [
      'Nectar imports monthly USD flat-fee and per-unit terms. Review rejected records and invoices without a comparable period.',
      'Use a completed month in Billing to compare each item price with its Chargebee invoice.',
      'Chargebee remains responsible for billing and collection. Imported subscriptions stay in shadow.',
    ] }
  return { plan, preview }
}
