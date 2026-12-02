// Chargebee Product Catalog 2.0 list captures for a single company's shadow run.
import type { Bindings } from '../../auth.server'
import { canonicalJson, planD1Import, sha256, type D1ImportContext, type Json, type MappingResult, type SourceRecord } from '../../modules/import-kit/src/d1/index'
import { requireBusiness } from '../business'
import { all, insist, type Row } from '../core'
import { periodContaining, zonedStart } from '../dates'
import { decimalText } from '../decimal'
import type { Input } from '../input'
import { readCapture, type Preview } from './capture'
import { readChargebeeDashboard } from './chargebee-dashboard'
import { chargebeeStaffValue } from './chargebee-staff'
import { chargebeeCustomerTerms, checkChargebeePaymentDetails } from './chargebee-fields'
import { chargebeeCredit, chargebeeDate, chargebeeInteger as integer, chargebeeTimestamp as timestamp, chargebeeTransaction } from './chargebee-history'
import { historyReference } from './history-reports'
import { chargebeeCustomerId, chargebeeReference, chargebeeSite, MOVE_SOURCES } from './sources'

const requiredLists = [['customers', 'customer'], ['item_prices', 'item_price'], ['subscriptions', 'subscription'], ['invoices', 'invoice']] as const
const supplementalLists = [
  ['items', 'item'], ['credit_notes', 'credit_note'], ['transactions', 'transaction'], ['coupons', 'coupon'],
  ['unbilled_charges', 'unbilled_charge'], ['usages', 'usage'],
] as const
const lists = [
  requiredLists[0], supplementalLists[0], ...requiredLists.slice(1), ...supplementalLists.slice(1),
]
const requiredFiles = ['manifest', ...requiredLists.map(([file]) => file)] as const
const filesAccepted = ['manifest', ...lists.map(([file]) => file)] as const
const sourceOnlyReasons: Record<string, string> = {
  coupon: 'coupon definitions need a reviewed Nectar discount and redemption mapping',
  unbilled_charge: 'unbilled charges stay with Chargebee until reconciled at cutover',
  usage: 'historical usage needs a stable event ID and an approved Nectar meter mapping',
}
const namespace = 'chargebee'
const text = (value: unknown) => typeof value === 'string' ? value.trim() : ''
const object = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value)
const sourceRef = (value: unknown): value is string => historyReference(value) && value.length <= 125
// Chargebee day-based billing can report the inclusive last second of a term.
const lineEnd = (value: unknown, zone: string) => timestamp(value) ? chargebeeDate(value + 1, zone) : null
const hasFreeQuantity = (row: Row) => (row.free_quantity != null && row.free_quantity !== 0) || row.free_quantity_in_decimal != null
const statuses: Record<string, string> = { paid: 'paid', posted: 'open', payment_due: 'open', not_paid: 'open', voided: 'void' }
const locationOf = (source: SourceRecord) => `${source.location.artifact} #${source.location.row} (${(source.payload as Row).id})`

// Count fields outside the native projection without displaying arbitrary provider keys or values.
const projected = {
  catalog_item: ['id', 'name', 'description', 'status', 'deleted'],
  credit_note: ['id', 'customer_id', 'reference_invoice_id', 'date', 'currency_code', 'status', 'total', 'tax', 'deleted'],
  transaction: ['id', 'customer_id', 'date', 'currency_code', 'status', 'type', 'amount', 'subscription_id', 'deleted'],
  customer: ['id', 'company', 'first_name', 'last_name', 'email', 'billing_address', 'deleted', 'preferred_currency_code', 'taxability', 'exempt_number'],
  address: ['email', 'line1', 'line2', 'line3', 'city', 'state', 'zip', 'country'],
  item_price: ['id', 'name', 'external_name', 'currency_code', 'period_unit', 'period', 'item_type', 'pricing_model', 'is_metered', 'price', 'price_in_decimal', 'is_taxable', 'status', 'deleted'],
  subscription: ['id', 'customer_id', 'status', 'has_scheduled_changes', 'coupons', 'discounts', 'item_tiers',
    'currency_code', 'billing_period', 'billing_period_unit', 'started_at', 'start_date', 'activated_at',
    'current_term_start', 'next_billing_at', 'trial_end', 'current_term_end', 'cancelled_at', 'subscription_items', 'auto_collection', 'deleted'],
  item: ['item_price_id', 'quantity', 'unit_price', 'unit_price_in_decimal', 'billing_cycles', 'charge_on_option', 'charge_on_event', 'charge_once'],
  invoice: ['id', 'customer_id', 'subscription_id', 'status', 'currency_code', 'date', 'due_date', 'total',
    'tax', 'amount_paid', 'amount_due', 'price_type', 'discount', 'line_items', 'deleted'],
  line: ['id', 'entity_id', 'entity_type', 'subscription_id', 'quantity', 'unit_amount', 'amount', 'date_from', 'date_to', 'discount_amount', 'is_prorated'],
} as const

function originalOnlyFields(row: Row, kind: keyof typeof projected, prefix = ''): string[] {
  const fields = Object.keys(row).filter(key => !(projected[kind] as readonly string[]).includes(key))
  if (kind === 'customer') {
    if (text(row.exempt_number) && text(row.taxability).toLowerCase() !== 'exempt') fields.push('exempt_number')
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
    const start = chargebeeDate(line.date_from, zone), end = lineEnd(line.date_to, zone)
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
      proration: line.proration_mode != null ? true : typeof line.is_prorated === 'boolean' ? line.is_prorated : null,
      amount_excluding_tax_cents: line.amount, discount_amount_cents: 0,
      interval_unit: price?.period_unit ?? null, interval_count: price?.period ?? null,
    })
  }
  return lines
}

async function readChargebeeLists(input: Input) {
  input.only(['source', 'fingerprint', 'returnTo', ...filesAccepted.flatMap(name => [name, `${name}_b64`, `${name}_name`])], { unique: true })
  insist(filesAccepted.every(name => !input.has(name) || !input.has(`${name}_b64`)), 'duplicate_capture_file')
  return readCapture(input, filesAccepted, requiredFiles)
}

// Source files can spell the same customer differently. The native projection
// is the common identity claim. Both exact uploads remain in original custody.
function customerProjection(o: Row, external: string, compareByStateCode = false) {
  const name = text(o.company) || [text(o.first_name), text(o.last_name)].filter(Boolean).join(' ') || o.id
  const address = o.billing_address
  const billingEmail = (text(address?.email) || text(o.email)).toLowerCase()
  if (billingEmail && (billingEmail.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(billingEmail))) return 'invalid billing email'
  const terms = chargebeeCustomerTerms(o.preferred_currency_code, o.taxability, o.exempt_number)
  if (typeof terms === 'string') return terms
  const addressText = [address?.line1, address?.line2, address?.line3, address?.city, (compareByStateCode ? address?.state_code : address?.state) || address?.state || address?.state_code, address?.zip, address?.country].map(text).filter(Boolean).join(', ')
  return { externalId: external, name: name.slice(0, 160), billingEmail, address: addressText.slice(0, 400), ...terms, providerRef: external }
}

export async function buildChargebeeShadowImport(env: Bindings, input: Input, context: D1ImportContext) {
  const { timezone: zone } = await requireBusiness(env)
  const dashboard = input.has('site') ? await readChargebeeDashboard(input, zone) : null
  const { files, parsed, hashes, carry, artifacts }: Awaited<ReturnType<typeof readCapture<string>>> = dashboard ?? await readChargebeeLists(input)
  const entities: readonly (readonly [string, string])[] = dashboard ? [...lists, ['staff', 'staff']] : lists
  for (const [name, data] of Object.entries(parsed)) checkChargebeePaymentDetails(data, name)
  const manifest = parsed.manifest
  insist(manifest?.source === namespace, 'invalid_manifest')
  const site = manifest.site
  insist(typeof site === 'string' && chargebeeSite.test(site), 'chargebee_site_required')
  insist(manifest.timezone === undefined || manifest.timezone === zone, 'chargebee_business_timezone_mismatch', 422,
    { expected: zone })
  insist(object(manifest.files) && Object.keys(manifest.files).every(name => entities.some(([file]) => file === name && !!files[file])), 'unsupported_capture_files')
  const externalId = (ref: string) => chargebeeReference(site, ref)
  const targetId = (kind: string, ref: string) => sha256(canonicalJson(['nectar', namespace, site, kind, ref])).slice(0, 32)
  const coverage: Preview['coverage'] = [], records: SourceRecord[] = []
  const attention: Preview['attention'] = []
  const rejected: Preview['rejected'] = [...dashboard?.rejected ?? []]
  const ownedCustomers = await all(env, `SELECT p.target_id AS id,s.source_hash, c.revision, c.address, c.status,
    json_extract(p.record_json,'$.appliedRevision') AS applied_revision FROM ik_provenance p
    JOIN ik_sources s ON s.identity=p.source_identity AND s.job_id=p.job_id JOIN nc_customers c ON c.id=p.target_id
    WHERE p.target_kind='customer' AND p.reversed=0 AND c.provider_ref LIKE 'chargebee:%'`)
  const claims = new Map(ownedCustomers.map(row => [row.id, row]))
  const captured = new Map<string, Map<string, Row>>()
  for (const [file, kind] of entities) {
    if (!files[file]) { captured.set(kind, new Map()); continue }
    const response = parsed[file], declared = manifest.files[file]
    insist(Array.isArray(response?.list), 'not_a_chargebee_list', 400, { file })
    const rows = response.list.map((entry: Row) => entry?.[kind]) as Row[]
    const count = typeof declared?.count === 'number' ? declared.count : null
    coverage.push({ file, manifest: count, found: rows.length, complete: (response.next_offset == null || response.next_offset === '')
      && response.has_more !== true && declared?.has_more === false && count === rows.length })
    const admitted = new Map<string, Row>()
    const firstRows = new Map<string, SourceRecord>()
    for (const [index, row] of rows.entries()) {
      const position = dashboard?.locations[file]?.[index]
      const filename = position?.artifact ?? files[file]!.filename
      const number = position?.row ?? index + 1
      if (!object(row) || !(kind === 'staff' ? typeof row.id === 'string' && row.id.length > 0 && row.id.length <= 200 : sourceRef(row.id))) {
        rejected.push({
          location: `${filename} #${number}`,
          reason: kind === 'usage' ? 'usage has no valid stable source ID' : 'missing or invalid Chargebee source ID',
        })
        continue
      }
      const payload = row as Json
      const source = { namespace, kind, sourceId: `${kind}:${site}:${row.id}`, payload, payloadHash: sha256(canonicalJson(payload)),
        artifactHash: position?.hash ?? hashes[file], location: { artifact: filename, row: number } }
      records.push(source)
      const first = firstRows.get(row.id)
      if (first) {
        insist(first.payloadHash === source.payloadHash, 'invalid_capture_source', 400, { file, reason: `conflicting duplicate source id ${row.id}` })
        rejected.push({ location: locationOf(source), reason: `identical duplicate of row ${first.location.row}; only the first row is considered` })
      } else {
        firstRows.set(row.id, source)
        admitted.set(row.id, row)
      }
      const sidecars = Object.keys(response.list[index]).filter(key => key !== kind)
      if (sidecars.length) attention.push({ location: locationOf(source), reason: `Source objects retained in the original file only: ${sidecars.join(', ')}.` })
    }
    captured.set(kind, admitted)
  }
  for (const record of records) {
    if (record.kind !== 'customer') continue
    const row = record.payload as Row
    if (row.deleted || row.importError) continue
    const value = customerProjection(row, externalId(row.id), true)
    if (typeof value === 'string') continue
    const claim = claims.get(targetId('customer', row.id))
    // Keep pre-upgrade jobs replayable with their original API payload hashes.
    if (!dashboard && claim?.source_hash === record.payloadHash) continue
    record.payload = { id: row.id, customer: value }
    record.payloadHash = sha256(canonicalJson(record.payload))
  }
  const incomplete = coverage.filter(entry => !entry.complete)
  insist(!incomplete.length, 'capture_incomplete', 400, incomplete)

  const customerRows = await all(env, 'SELECT id, external_id FROM nc_customers')
  const customers = new Map(customerRows.map(row => [row.external_id, row]))
  const erased = new Set((await all(env, 'SELECT record_id FROM nc_erased_records')).map(row => row.record_id))
  insist(![...captured.get('customer')!.keys()].some(ref => erased.has(targetId('customer', ref)) || erased.has(chargebeeCustomerId(ref))), 'erased_import_source', 409)
  const legacyIds = new Set(customerRows.map(row => row.id))
  const staffEmails = files.staff ? new Map((await all(env, `SELECT e.email, m.id, m.role, m.name, m.status, o.status AS login_status, o.role AS login_role
    FROM (SELECT email FROM oa_operators UNION SELECT email FROM nc_members) e
    LEFT JOIN oa_operators o ON o.email=e.email LEFT JOIN nc_members m ON m.email=e.email`)).map(row => [row.email, row])) : new Map()
  const products = new Map((await all(env, 'SELECT id, code FROM nc_products')).map(row => [row.code, row.id]))
  const catalogPrices = new Map((await all(env, 'SELECT product_id,id FROM nc_prices WHERE version=1')).map(row => [row.product_id, row.id]))
  const subscriptions = new Map((await all(env, 'SELECT id, external_id FROM nc_subscriptions')).map(row => [row.external_id, row.id]))
  const invoices = new Map((await all(env, "SELECT id, provider_ref FROM nc_incumbent_invoices WHERE provider = 'chargebee'")).map(row => [row.provider_ref, row.id]))

  const create: Preview['create'] = { customer: 0, product: 0, price: 0, subscription: 0, invoice: 0 }
  if (files.credit_notes) create.credit_note = 0
  if (files.transactions) create.history = 0
  const historicalTransactions = files.transactions ? new Set((await all(env, "SELECT id FROM nc_incumbent_history WHERE provider = 'chargebee'")).map(row => row.id)) : new Set()
  const mappedProducts = new Map<string, { id: string; archived: boolean }>()
  const mappedCredits = new Map<string, string>()
  const mappedInvoices = new Map<string, string>()
  const mappedCustomers = new Map<string, string>(), mappedPrices = new Map<string, { id: string; kind: string }>()
  const mappedSubscriptions = new Map<string, { id: string; anchorDay: number }>()
  const plan = await planD1Import({ artifacts, records, diagnostics: [] }, {
    version: MOVE_SOURCES.chargebee,
    map(source): MappingResult {
      const o = captured.get(source.kind)!.get((source.payload as Row).id)!
      const location = locationOf(source)
      const reject = (reason: string) => { rejected.push({ location, reason }); return { effects: [], rejection: reason } }
      const note = (reason: string) => attention.push({ location, reason })
      const id = targetId(source.kind, o.id)
      const external = externalId(o.id)
      if (dashboard && o.importError) return reject(o.importError)
      if (source.kind === 'staff') {
        const value = chargebeeStaffValue(o)
        if (typeof value === 'string') return reject(value)
        const memberId = 'cb-staff-' + id
        const member = staffEmails.get(o.id)
        if (member && member.id !== memberId) return reject('staff email already has a Nectar identity; existing access kept')
        insist(!member || (member.status === 'active' && member.login_status === 'active' && member.login_role === 'member'
          && member.name === value.name && member.role === value.role), 'chargebee_staff_access_changed', 409, { location })
        if (!member) create.staff = (create.staff ?? 0) + 1
        note('Active Nectar role: ' + value.role)
        return { effects: [{ targetKind: 'staff', targetId: memberId, value }] }
      }
      if (o.deleted === true || (source.kind === 'item_price' && o.status === 'deleted')) return reject('deleted in Chargebee')
      if (Object.hasOwn(sourceOnlyReasons, source.kind)) return reject(sourceOnlyReasons[source.kind])
      const kind = source.kind === 'item' ? 'catalog_item' : source.kind as keyof typeof projected
      const retained = originalOnlyFields(o, kind)
      if (dashboard && Array.isArray(o.original_columns)) {
        retained.splice(retained.indexOf('original_columns'), 1, ...o.original_columns)
      }
      if (retained.length) note(`Source fields retained in the original file only: ${retained.join(', ')}.`)
      if (source.kind === 'customer') {
        const existing = customers.get(external)
        if (existing && existing.id !== id) return reject('the Chargebee customer ID conflicts with an existing Nectar customer')
        if (legacyIds.has(chargebeeCustomerId(o.id))) return reject('an unscoped customer CSV already owns this ID; confirm the site and undo the earlier CSV before combining these accounts')
        const value = customerProjection(o, external)
        if (typeof value === 'string') return reject(value)
        const claim = claims.get(id)
        insist(!claim || (claim.revision === claim.applied_revision && claim.status === 'active'), 'chargebee_customer_changed_in_nectar', 409, { location })
        // A matching normalized claim proves that a state code and full state
        // label came from the same address. Keep the first native spelling.
        if (claim?.source_hash === source.payloadHash) value.address = claim.address
        if (!existing) create.customer++
        mappedCustomers.set(o.id, id)
        if (!value.billingEmail) note('no billing email was captured')
        if (value.name.length === 160 || value.address.length === 400) note('check the full name and address in the original file')
        return { effects: [{ targetKind: 'customer', targetId: id, value }] }
      }
      if (source.kind === 'item') {
        if (!['active', 'archived'].includes(o.status)) return reject('unsupported catalog item status')
        const code = `chargebee-${id}`
        if (products.has(code) && products.get(code) !== id) return reject('the catalogue code is already in use')
        if (!products.has(code)) create.product++
        const archived = o.status === 'archived'
        mappedProducts.set(o.id, { id, archived })
        return { effects: [{ targetKind: 'product', targetId: id, value: {
          code, name: text(o.name) || o.id, description: typeof o.description === 'string' ? o.description : '', providerRef: o.id,
          ...(archived ? { status: 'archived' } : {}),
        } }] }
      }
      if (source.kind === 'item_price') {
        if (o.status != null && !['active', 'archived'].includes(o.status)) return reject('unsupported item price status')
        if (o.price_variant_id || o.price_ramp_id) return reject('Chargebee price variants need a reviewed Nectar price mapping')
        if (dashboard && !o.item_type) o.item_type = captured.get('item')?.get(o.item_id)?.type
        if (o.currency_code !== 'USD' || o.period_unit !== 'month' || o.period !== 1)
          return reject('only USD item prices billed every month are supported')
        if (o.is_metered || captured.get('item')?.get(o.item_id)?.metered === true)
          return reject('metered item price needs a reviewed Nectar meter mapping')
        if (!['plan', 'addon'].includes(o.item_type) || !['flat_fee', 'per_unit'].includes(o.pricing_model))
          return reject('only monthly flat-fee and per-unit plan or add-on prices are supported')
        if (hasFreeQuantity(o) || o.billing_cycles != null)
          return reject('free quantities and limited billing cycles need a reviewed price mapping')
        if (o.is_taxable != null && typeof o.is_taxable !== 'boolean') return reject('invalid item price taxability')
        if (!integer(o.price) || o.price >= 100_000_000_000_000 || o.price_in_decimal != null)
          return reject('the item price must be captured in integer cents')
        const capturedProduct = mappedProducts.get(o.item_id)
        if (files.items && !capturedProduct) return reject('item price needs its captured catalog item')
        const archived = o.status === 'archived'
        if (capturedProduct?.archived && !archived) return reject('active item price belongs to an archived catalog item')
        const productId = capturedProduct?.id ?? targetId('product', o.id), code = `chargebee-${productId}`
        if (products.has(code) && products.get(code) !== productId) return reject('the catalogue code is already in use')
        const versionOne = catalogPrices.get(productId)
        if (versionOne && versionOne !== id) return reject('multiple monthly USD prices for one catalog item need a reviewed Nectar price mapping')
        catalogPrices.set(productId, id)
        if (!capturedProduct && !products.has(code)) create.product++
        if (!versionOne) create.price++
        const kind = o.pricing_model === 'flat_fee' ? 'flat' : 'seat'
        mappedPrices.set(o.id, { id, kind })
        const displayName = text(o.external_name) || text(o.name) || o.id
        if (!capturedProduct && displayName.length > 120) note('the product name exceeds Nectar’s limit. The full value is in the original file.')
        return { effects: [
          ...(!capturedProduct ? [{ targetKind: 'product', targetId: productId, value: { code, name: displayName.slice(0, 120), description: '', providerRef: o.id, ...(archived ? { status: 'archived' } : {}) } }] : []),
          { targetKind: 'price', targetId: id, value: { productId, version: 1, kind, unitAmount: decimalText(BigInt(o.price) * 10_000n),
            meterId: null, taxable: o.is_taxable === false ? 0 : 1, nickname: o.id.slice(0, 80), providerRef: o.id, source: namespace, ...(archived ? { status: 'retired' } : {}) } },
        ] }
      }
      if (source.kind === 'subscription') {
        const customerId = mappedCustomers.get(o.customer_id)
        if (!customerId) return reject('subscription needs its captured customer')
        if (dashboard) {
          const planPrice = captured.get('item_price')?.get(o.subscription_items?.[0]?.item_price_id)
          o.currency_code ??= planPrice?.currency_code
          o.billing_period ??= planPrice?.period
          o.billing_period_unit ??= planPrice?.period_unit
        }
        const customerCurrency = captured.get('customer')!.get(o.customer_id)!.preferred_currency_code
        if (customerCurrency && text(customerCurrency).toUpperCase() !== o.currency_code) return reject('subscription currency differs from its customer in Nectar')
        if (o.remaining_billing_cycles != null || o.contract_term) return reject('limited billing cycles and contract terms need separate review')
        if (!['active', 'in_trial', 'non_renewing', 'cancelled'].includes(o.status)) return reject('subscription status is outside the supported shadow terms')
        if (o.has_scheduled_changes || o.coupons?.length || o.discounts?.length || o.item_tiers?.length)
          return reject('scheduled changes, coupons, discounts and tiers need separate review')
        if (o.currency_code !== 'USD' || o.billing_period !== 1 || o.billing_period_unit !== 'month')
          return reject('only monthly USD subscription terms are supported')
        const start = chargebeeDate(o.started_at ?? o.start_date ?? o.activated_at, zone)
        const anchor = chargebeeDate(o.current_term_start ?? o.next_billing_at ?? o.started_at ?? o.start_date ?? o.activated_at, zone)
        const anchorDay = anchor ? Number(anchor.slice(8)) : 0
        const trialEnd = chargebeeDate(o.trial_end, zone)
        const end = o.status === 'non_renewing' ? lineEnd(o.current_term_end, zone) : chargebeeDate(o.cancelled_at, zone)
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
          const amount = BigInt(sourcePrice.price) * BigInt(item.quantity)
          if (hasFreeQuantity(item) || item.quantity_in_decimal != null || item.amount_in_decimal != null || item.metered_quantity != null
            || (item.amount != null && (!integer(item.amount) || BigInt(item.amount) !== amount)))
            return reject('the captured subscription quantity or amount cannot be reproduced at the catalog price')
          fullPeriodCents += amount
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

      if (source.kind === 'credit_note' || source.kind === 'transaction') {
        const customerId = mappedCustomers.get(o.customer_id)
        if (!customerId) return reject(`${source.kind} needs its captured customer`)
        const result = source.kind === 'credit_note'
          ? chargebeeCredit(o, customerId, zone, site, mappedInvoices)
          : chargebeeTransaction(o, customerId, zone, site, mappedInvoices, mappedCredits, captured.get('subscription')!)
        if (typeof result === 'string') return reject(result)
        const targetKind = source.kind === 'credit_note' ? 'credit_note' : 'history'
        const exists = targetKind === 'credit_note' ? invoices.get(result.providerRef) : historicalTransactions.has(id)
        if (targetKind === 'credit_note' && exists && exists !== id) return reject('credit-note reference is already in use')
        if (targetKind === 'credit_note') mappedCredits.set(o.id, customerId)
        if (!exists) create[targetKind]++
        return { effects: [{ targetKind, targetId: id, value: result }] }
      }

      if (o.line_items_next_offset) return reject('invoice has more line items; capture the remaining lines before moving it')
      const status = Object.hasOwn(statuses, o.status) ? statuses[o.status] : null
      const issueDate = chargebeeDate(o.date, zone), dueDate = chargebeeDate(o.due_date, zone)
      if (!status || o.currency_code !== 'USD' || !issueDate || (o.due_date != null && !dueDate)
        || ![o.total, o.tax, o.amount_paid, o.amount_due].every(integer))
        return reject('invoice needs a supported final status, date and USD amounts in integer cents')
      if (o.amount_paid > o.total - o.amount_due || (status === 'paid' && o.amount_due !== 0))
        return reject('invoice paid and outstanding amounts do not reconcile with its status and total')
      if ((o.payment_owner != null && o.payment_owner !== o.customer_id)
        || (Array.isArray(o.line_items) && o.line_items.some((line: Row) => line?.customer_id != null && line.customer_id !== o.customer_id)))
        return reject('consolidated invoice needs a reviewed customer and payment-owner mapping')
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
      mappedInvoices.set(o.id, customerId)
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
  const mappedByFile = new Map<string, number>()
  for (const entry of plan.entries) if (entry.effects.length) {
    const file = entry.source.location.artifact
    mappedByFile.set(file, (mappedByFile.get(file) ?? 0) + 1)
  }
  const receipt = dashboard ? dashboard.receipt.map(row => {
    const artifact = artifacts.find(a => a.name.endsWith('/' + row.file))!
    const carried = mappedByFile.get(artifact.name) ?? 0
    return { ...row, carried, notCarried: row.input - carried }
  }) : entities.filter(([file]) => files[file]).map(([file, kind]) => {
    const input = coverage.find(row => row.file === file)!.found
    const carried = plan.entries.filter(entry => entry.source.kind === kind && entry.effects.length > 0).length
    return { file, input, carried, notCarried: input - carried }
  })
  const preview: Preview = { source: namespace, receipt, fingerprint: plan.fingerprint, counts: plan.counts as unknown as Json, create, mapped, rejected, attention, coverage, carry,
    gaps: [
      'Nectar imports monthly USD flat-fee and per-unit terms. Review rejected records and invoices without a comparable period.',
      'Use a completed month in Billing to compare each item price with its Chargebee invoice.',
      'Fields outside the supported billing facts remain in the owner-only originals. Source tax settings are reviewed through the invoice tax comparison.',
      'Chargebee remains responsible for billing and collection. Imported subscriptions stay in shadow.',
    ] }
  return { plan, preview }
}
