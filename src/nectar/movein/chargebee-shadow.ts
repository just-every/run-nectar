// Chargebee Product Catalog 2.0 list captures for a single company's shadow run.
import type { Bindings } from '../../auth.server'
import { canonicalJson, planD1Import, sha256, type D1ImportContext, type Json, type MappingResult, type SourceRecord } from '../../modules/import-kit/src/d1/index'
import { requireBusiness } from '../business'
import { all, insist, type Row } from '../core'
import { isDate, localDate, periodContaining, zonedStart } from '../dates'
import { decimalText } from '../decimal'
import type { Input } from '../input'
import { duplicateCapturedSource, readCapture, type Preview } from './capture'
import { historyReference } from './history-reports'
import { chargebeeReference, chargebeeSite, MOVE_SOURCES } from './sources'

export const CHARGEBEE_FILES = ['manifest', 'customers', 'item_prices', 'subscriptions', 'invoices'] as const
const lists = [['customers', 'customer'], ['item_prices', 'item_price'], ['subscriptions', 'subscription'], ['invoices', 'invoice']] as const
const namespace = 'chargebee'
const text = (value: unknown) => typeof value === 'string' ? value.trim() : ''
const object = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value)
const sourceRef = (value: unknown): value is string => historyReference(value) && value.length <= 125
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const timestamp = (value: unknown): value is number => integer(value) && value <= 253402300799
const captureDate = (value: unknown, zone: string) => {
  const date = timestamp(value) ? localDate(value * 1000, zone) : null
  return isDate(date) ? date : null
}
// Chargebee day-based billing can report the inclusive last second of a term.
const lineEnd = (value: unknown, zone: string) => timestamp(value) ? captureDate(value + 1, zone) : null
const statuses: Record<string, string> = { paid: 'paid', posted: 'open', payment_due: 'open', not_paid: 'open', voided: 'void' }
const locationOf = (source: SourceRecord) => `${source.location.artifact} #${source.location.row} (${(source.payload as Row).id})`

// Count fields outside the native projection without displaying arbitrary provider keys or values.
const projected = {
  customer: ['id', 'company', 'first_name', 'last_name', 'email', 'billing_address', 'deleted'],
  address: ['email', 'line1', 'line2', 'line3', 'city', 'state', 'zip', 'country'],
  item_price: ['id', 'name', 'external_name', 'currency_code', 'period_unit', 'period', 'item_type', 'pricing_model', 'is_metered', 'price', 'price_in_decimal'],
  subscription: ['id', 'customer_id', 'status', 'has_scheduled_changes', 'coupons', 'discounts', 'item_tiers',
    'currency_code', 'billing_period', 'billing_period_unit', 'started_at', 'start_date', 'activated_at',
    'current_term_start', 'next_billing_at', 'trial_end', 'current_term_end', 'cancelled_at', 'subscription_items', 'auto_collection'],
  item: ['item_price_id', 'quantity', 'unit_price', 'unit_price_in_decimal', 'billing_cycles', 'charge_on_option', 'charge_on_event', 'charge_once'],
  invoice: ['id', 'customer_id', 'subscription_id', 'status', 'currency_code', 'date', 'due_date', 'total',
    'tax', 'amount_paid', 'amount_due', 'price_type', 'discount', 'line_items'],
  line: ['id', 'entity_id', 'entity_type', 'subscription_id', 'quantity', 'unit_amount', 'amount', 'date_from', 'date_to', 'discount_amount', 'is_prorated'],
} as const

function originalOnlyFields(row: Row, kind: keyof typeof projected, prefix = ''): string[] {
  const fields = Object.keys(row).filter(key => !(projected[kind] as readonly string[]).includes(key))
  if (kind === 'customer') {
    if (text(row.company)) fields.push(...['first_name', 'last_name'].filter(key => text(row[key])))
    if (text(row.billing_address?.email) && text(row.email)) fields.push('email')
    if (object(row.billing_address)) fields.push(...originalOnlyFields(row.billing_address, 'address', 'billing_address.'))
  }
  if (kind === 'item_price' && text(row.external_name) && text(row.name)) fields.push('name')
  if (kind === 'subscription' && Array.isArray(row.subscription_items)) {
    fields.push(...row.subscription_items.filter(object).flatMap(item => originalOnlyFields(item, 'item', 'subscription_items[].')))
  }
  if (kind === 'invoice' && Array.isArray(row.line_items)) {
    fields.push(...row.line_items.filter(object).flatMap(line => originalOnlyFields(line, 'line', 'line_items[].')))
  }
  return [...new Set(fields)].map(field => prefix + field)
}

function invoiceLines(invoice: Row, prices: Map<string, Row>, zone: string, site: string) {
  if (!Array.isArray(invoice.line_items) || !invoice.line_items.length) return null
  const seen = new Set<string>()
  const lines: Row[] = []
  for (const line of invoice.line_items) {
    if (!line || !historyReference(line.id) || seen.has(line.id) || !Number.isSafeInteger(line.amount)
      || (line.subscription_id != null && !sourceRef(line.subscription_id))) return null
    const start = captureDate(line.date_from, zone), end = lineEnd(line.date_to, zone)
    if (!start || !end || line.date_to < line.date_from || end < start) return null
    seen.add(line.id)
    const recurring = ['plan_item_price', 'addon_item_price'].includes(line.entity_type)
    const price = recurring ? prices.get(line.entity_id) : undefined
    if (recurring && (!price || !['day', 'week', 'month', 'year'].includes(price.period_unit) || !integer(price.period) || price.period < 1)) return null
    if ((line.discount_amount != null && line.discount_amount !== 0)
      || (line.unit_amount != null && !Number.isSafeInteger(line.unit_amount))) return null
    lines.push({
      source_id: line.id, price_ref: historyReference(line.entity_id) ? line.entity_id : null,
      subscription_ref: line.subscription_id == null ? null : chargebeeReference(site, line.subscription_id),
      quantity: integer(line.quantity) ? line.quantity : null, amount_cents: line.amount, unit_amount_cents: line.unit_amount ?? null,
      period_start: start, period_end: end, recurring,
      proration: typeof line.is_prorated === 'boolean' ? line.is_prorated : null,
      amount_excluding_tax_cents: line.amount, discount_amount_cents: 0,
      interval_unit: price?.period_unit ?? null, interval_count: price?.period ?? null,
    })
  }
  return lines
}

export async function buildChargebeeShadowImport(env: Bindings, input: Input, context: D1ImportContext) {
  const { timezone: zone } = await requireBusiness(env)
  input.only(['source', 'fingerprint', 'returnTo', ...CHARGEBEE_FILES.flatMap(name => [name, `${name}_b64`, `${name}_name`])])
  insist(CHARGEBEE_FILES.every(name => !input.has(name) || !input.has(`${name}_b64`)), 'duplicate_capture_file')
  const { files, parsed, hashes, carry, artifacts } = await readCapture(input, CHARGEBEE_FILES, CHARGEBEE_FILES)
  const manifest = parsed.manifest
  insist(manifest?.source === namespace, 'invalid_manifest')
  const site = manifest.site
  insist(typeof site === 'string' && chargebeeSite.test(site), 'chargebee_site_required')
  insist(object(manifest.files) && Object.keys(manifest.files).every(name => lists.some(([file]) => file === name)), 'unsupported_capture_files')
  const externalId = (ref: string) => chargebeeReference(site, ref)
  const targetId = (kind: string, ref: string) => sha256(canonicalJson(['nectar', namespace, site, kind, ref])).slice(0, 32)
  const coverage: Preview['coverage'] = [], records: SourceRecord[] = []
  const captured = new Map<string, Map<string, Row>>()
  for (const [file, kind] of lists) {
    const response = parsed[file], declared = manifest.files?.[file]
    insist(Array.isArray(response?.list), 'not_a_chargebee_list', 400, { file })
    const rows = response.list.map((entry: Row) => entry?.[kind]) as Row[]
    const count = typeof declared?.count === 'number' ? declared.count : null
    coverage.push({ file, manifest: count, found: rows.length, complete: (response.next_offset == null || response.next_offset === '')
      && response.has_more !== true && declared?.has_more === false && count === rows.length })
    const invalid = duplicateCapturedSource(rows)
    insist(!invalid && rows.every(row => sourceRef(row.id)), 'invalid_capture_source', 400, { file, reason: invalid ?? 'invalid source id' })
    captured.set(kind, new Map(rows.map(row => [row.id, row])))
    for (const [index, row] of rows.entries()) {
      const payload = row as Json
      records.push({ namespace, kind, sourceId: `${kind}:${site}:${row.id}`, payload, payloadHash: sha256(canonicalJson(payload)),
        artifactHash: hashes[file], location: { artifact: files[file]!.filename, row: index + 1 } })
    }
  }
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

  const rejected: Preview['rejected'] = [], attention: Preview['attention'] = []
  const create = { customer: 0, product: 0, price: 0, subscription: 0, invoice: 0 }
  const mappedCustomers = new Map<string, string>(), mappedPrices = new Map<string, { id: string; kind: string }>()
  const mappedSubscriptions = new Map<string, { id: string; anchorDay: number }>()
  const plan = await planD1Import({ artifacts, records, diagnostics: [] }, {
    version: MOVE_SOURCES.chargebee,
    map(source): MappingResult {
      const o = source.payload as Row
      const location = locationOf(source)
      const reject = (reason: string) => { rejected.push({ location, reason }); return { effects: [], rejection: reason } }
      const note = (reason: string) => attention.push({ location, reason })
      const id = targetId(source.kind, o.id)
      const external = externalId(o.id)
      const retained = originalOnlyFields(o, source.kind as keyof typeof projected)
      if (retained.length) note(`Source fields retained in the original file only: ${retained.join(', ')}.`)
      if (source.kind === 'customer') {
        if (o.deleted) return reject('deleted in Chargebee')
        const existing = customers.get(external)
        if (existing && existing.id !== id) return reject('the Chargebee customer ID conflicts with an existing Nectar customer')
        const name = text(o.company) || [text(o.first_name), text(o.last_name)].filter(Boolean).join(' ') || o.id
        const address = o.billing_address
        const email = (text(address?.email) || text(o.email)).toLowerCase()
        if (email && (email.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return reject('invalid billing email')
        if (!existing) create.customer++
        mappedCustomers.set(o.id, id)
        const addressText = [address?.line1, address?.line2, address?.line3, address?.city, address?.state, address?.zip, address?.country].map(text).filter(Boolean).join(', ')
        if (!email) note('no billing email was captured')
        if (name.length > 160 || addressText.length > 400) note('the name or address exceeds Nectar’s limit. The full value is in the original file.')
        return { effects: [{ targetKind: 'customer', targetId: id, value: {
          externalId: external, name: name.slice(0, 160), billingEmail: email,
          address: addressText.slice(0, 400),
          taxExempt: 0, taxExemptRef: '', providerRef: external,
        } }] }
      }
      if (source.kind === 'item_price') {
        if (o.currency_code !== 'USD' || o.period_unit !== 'month' || o.period !== 1)
          return reject('only USD item prices billed every month are supported')
        if (!['plan', 'addon'].includes(o.item_type) || !['flat_fee', 'per_unit'].includes(o.pricing_model) || o.is_metered)
          return reject('only monthly flat-fee and per-unit plan or add-on prices are supported')
        if (!integer(o.price) || o.price >= 100_000_000_000_000 || o.price_in_decimal != null)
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
        const anchor = captureDate(o.current_term_start ?? o.next_billing_at ?? o.started_at ?? o.start_date ?? o.activated_at, zone)
        const anchorDay = anchor ? Number(anchor.slice(8)) : 0
        const trialEnd = captureDate(o.trial_end, zone)
        const end = o.status === 'non_renewing' ? lineEnd(o.current_term_end, zone) : captureDate(o.cancelled_at, zone)
        if (!start || anchorDay < 1 || anchorDay > 28 || (o.status === 'in_trial' && (!trialEnd || trialEnd <= start))
          || (['cancelled', 'non_renewing'].includes(o.status) && (!end || end <= start)))
          return reject('missing service dates or monthly anchor outside days 1–28')
        if (!Array.isArray(o.subscription_items) || o.subscription_items.length < 1 || o.subscription_items.length > 6)
          return reject('capture between one and six subscription items')
        const items = [], seen = new Set<string>()
        let fullPeriodCents = 0n
        for (const item of o.subscription_items) {
          const ref = item?.item_price_id, price = mappedPrices.get(ref)
          if (!price || seen.has(ref) || !integer(item.quantity) || item.quantity < 1 || item.quantity > 1_000_000 || (price.kind === 'flat' && item.quantity !== 1))
            return reject('subscription needs distinct supported item prices with valid quantities')
          const sourcePrice = captured.get('item_price')!.get(ref)!
          if ((item.unit_price != null && item.unit_price !== sourcePrice.price) || item.unit_price_in_decimal != null || item.billing_cycles != null
            || item.charge_once || item.charge_on_event || (item.charge_on_option && item.charge_on_option !== 'on_every_subscription_renewal'))
            return reject('contract price overrides and limited billing cycles need separate review')
          fullPeriodCents += BigInt(sourcePrice.price) * BigInt(item.quantity)
          seen.add(ref)
          items.push({ id: targetId('item', canonicalJson([o.id, ref])), priceId: price.id, quantity: item.quantity, from: start, to: null, providerRef: null })
        }
        if (fullPeriodCents > BigInt(Number.MAX_SAFE_INTEGER)) return reject('subscription charges exceed Nectar’s supported cent range')
        const existing = subscriptions.get(external)
        if (existing && existing !== id) return reject('the Chargebee subscription ID conflicts with an existing Nectar subscription')
        if (!existing) create.subscription++
        mappedSubscriptions.set(o.id, { id, anchorDay })
        return { effects: [{ targetKind: 'subscription', targetId: id, value: { customerId, externalId: external,
          anchorDay, startDate: start, trialEnd: trialEnd && trialEnd > start ? trialEnd : null, endDate: end && end > start ? end : null,
          providerRef: external, scheduleRef: null, collection: o.auto_collection === 'on' ? 'charge_automatically' : '',
          items: items.sort((a, b) => a.id.localeCompare(b.id)), amendments: [], source: namespace } }] }
      }

      const status = Object.hasOwn(statuses, o.status) ? statuses[o.status] : null
      const issueDate = captureDate(o.date, zone), dueDate = captureDate(o.due_date, zone)
      if (!status || o.currency_code !== 'USD' || !issueDate || (o.due_date != null && !dueDate)
        || ![o.total, o.tax, o.amount_paid, o.amount_due].every(integer))
        return reject('invoice needs a supported final status, date and USD amounts in integer cents')
      const customerId = mappedCustomers.get(o.customer_id)
      if (!customerId) return reject('invoice needs its captured customer')
      if (o.price_type === 'tax_inclusive' || o.discount || (o.tax && o.price_type !== 'tax_exclusive'))
        return reject('invoice comparison needs tax-exclusive lines without discounts')
      const lines = invoiceLines(o, captured.get('item_price')!, zone, site)
      if (!lines) return reject('invoice needs complete undiscounted lines with dates, cent amounts and captured recurring item prices')
      if (lines.reduce((sum, line) => sum + BigInt(line.amount_cents), BigInt(o.tax)) !== BigInt(o.total))
        return reject('invoice line amounts and tax do not add up to the captured total')
      const refs = new Set([o.subscription_id, ...o.line_items.map((line: Row) => line.subscription_id)].filter(ref => ref != null))
      if ([...refs].some(ref => !sourceRef(ref) || captured.get('subscription')!.get(ref)?.customer_id !== o.customer_id))
        return reject('invoice subscription references must belong to the captured customer')
      const sub = refs.size === 1 ? mappedSubscriptions.get([...refs][0]) : undefined
      const starts = lines.map(line => line.period_start).sort(), ends = lines.map(line => line.period_end).sort()
      const period = sub ? periodContaining(sub.anchorDay, starts[0]) : null
      const comparable = status !== 'void' && period && lines.every((line, index) => {
        const original = o.line_items[index]
        const end = zonedStart(period.end, zone) / 1000
        return line.period_start === period.start && line.period_end === period.end
          && original.date_from * 1000 === zonedStart(period.start, zone) && [end, end - 1].includes(original.date_to)
          && (o.subscription_id || line.subscription_ref) && line.recurring && !line.proration && line.quantity > 0 && mappedPrices.has(line.price_ref)
      })
        && new Set(lines.map(line => line.price_ref)).size === lines.length
      if (!comparable) note('retained as history. Shadow comparison requires a full period of recurring lines for one subscription.')
      const existing = invoices.get(external)
      if (existing && existing !== id) return reject('the original invoice number is already used as a source reference')
      if (!existing) create.invoice++
      return { effects: [{ targetKind: 'invoice', targetId: id, value: {
        provider: namespace, providerRef: external, customerId, subscriptionId: sub?.id ?? null,
        number: o.id, status, issueDate, dueDate, currency: 'usd',
        periodStart: starts[0], periodEnd: ends.at(-1)!, totalCents: o.total, taxCents: o.tax, paidCents: o.amount_paid, remainingCents: o.amount_due,
        lines: JSON.stringify(lines), sourceJson: JSON.stringify({ shadowComparable: !!comparable }),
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
  const preview: Preview = { source: namespace, fingerprint: plan.fingerprint, counts: plan.counts as unknown as Json, create, mapped, rejected, attention, coverage, carry,
    gaps: [
      'Nectar imports monthly USD flat-fee and per-unit terms. Review rejected records and invoices without a comparable period.',
      'Use a completed month in Billing to compare each item price with its Chargebee invoice.',
      'Fields outside the supported billing facts remain in the owner-only originals. Source tax settings are reviewed through the invoice tax comparison.',
      'Chargebee remains responsible for billing and collection. Imported subscriptions stay in shadow.',
    ] }
  return { plan, preview }
}
