import { Buffer } from 'node:buffer'
import { canonicalJson, sha256, type SourceBundle } from '../../modules/import-kit/src/d1/index'
import { insist, type Row } from '../core'
import { isDate, zonedStart } from '../dates'
import type { Input } from '../input'
import { kitFile, readCapture, type KitFile, type Preview } from './capture'
import { dashboardBytes, dashboardFiles } from './chargebee-archive'
import { readChargebeeCsv, rejectChargebeeSecrets } from './chargebee-csv'
import { checkChargebeePaymentDetails } from './chargebee-fields'
import { chargebeeSite } from './sources'

const uploads = ['dashboard', 'chargebee_customers', 'customers', 'catalog', 'items', 'item_prices', 'subscriptions', 'staff'] as const
const history = ['manifest', 'invoices', 'credit_notes', 'transactions', 'coupons', 'usages', 'unbilled_charges'] as const
const schemas = { subscriptions: 'subscription', item_prices: 'item_price', items: 'item', customers: 'customer' } as const
const dates = new Set(['started_at', 'start_date', 'activated_at', 'current_term_start', 'current_term_end', 'next_billing_at', 'cancelled_at', 'trial_end'])
const numeric = new Set(['price', 'quantity', 'unit_price', 'amount', 'period', 'billing_period', 'billing_cycles', 'remaining_billing_cycles', 'free_quantity'])
const flags = new Set(['deleted', 'is_taxable', 'taxable', 'metered', 'is_metered', 'has_scheduled_changes', 'charge_once'])

// A dashboard timestamp is a wall clock in the site timezone. At a DST overlap
// two offsets can match, and at a spring-forward gap neither matches.
function dashboardClock(zone: string) {
  const format = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
  const cache = new Map<string, number | null>()
  return (value: string) => {
    if (cache.has(value)) return cache.get(value)
    const date = value.slice(0, 10)
    if (!isDate(date) || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value)) return null
    const naive = Date.parse(value.replace(' ', 'T') + 'Z')
    const midnight = zonedStart(date, zone)
    const offsets = [-86400000, 0, 86400000].map(delta => {
      const instant = midnight + delta
      return Date.parse(format.format(instant).replace(' ', 'T') + 'Z') - instant
    })
    const matches = [...new Set(offsets)].map(offset => naive - offset).filter(ms => Number.isFinite(ms) && format.format(ms) === value)
    const result = matches.length === 1 ? matches[0] / 1000 : null
    cache.set(value, result)
    return result
  }
}

function billingRow(cells: Record<string, string>, kind: string, clock: ReturnType<typeof dashboardClock>) {
  const row: Row = Object.create(null)
  const indexed = new Map<number, Row>()
  const extra: string[] = []
  for (const [column, cell] of Object.entries(cells)) {
    const value = cell.trim()
    if (!value) continue
    const match = /^([a-z_]+)\[([a-z_0-9]+)\](?:\[(\d+)\])?$/.exec(column)
    const group = match?.[1], field = match?.[2], index = match?.[3]
    let target = row
    if (group === 'subscription_items' && kind === 'subscription' && index !== undefined) {
      target = indexed.get(Number(index)) ?? Object.create(null)
      indexed.set(Number(index), target)
    } else if (group === 'billing_address' && kind === 'customer' && index === undefined) {
      target = row.billing_address ??= Object.create(null)
    } else if (group === 'item' && field === 'id' && kind === 'item_price') {
      if (row.item_id && row.item_id !== value) row.importError = 'conflicting item price product references'
      row.item_id = value
      continue
    } else if (group === 'customer' && field === 'id' && kind === 'subscription') {
      if (row.customer_id && row.customer_id !== value) row.importError = 'conflicting subscription customer references'
      row.customer_id = value
      continue
    } else if (group !== kind || index !== undefined || !field) {
      extra.push(column)
      continue
    }
    if (!field) continue
    if (['customer_id', 'item_id'].includes(field) && target[field] && target[field] !== value) row.importError = 'conflicting parent references'
    if (dates.has(field)) {
      target[field] = clock(value)
      if (target[field] == null) row.importError = 'invalid or ambiguous site-local date in ' + column
    } else if (numeric.has(field)) {
      target[field] = /^-?\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : value
    } else if (flags.has(field)) {
      if (!/^(true|false)$/i.test(value)) row.importError = 'invalid boolean in ' + column
      target[field] = value.toLowerCase() === 'true'
    } else target[field] = value
  }
  if (indexed.size) row.subscription_items = [...indexed].sort(([a], [b]) => a - b).map(([, item]) => item)
  if (kind === 'subscription' && ['coupon','discount','tier','contract_term','override','billing_cycles'].some(term =>
    Object.keys(cells).some(key => key.includes(term) && cells[key].trim()))) row.importError = 'discounts, tiers, overrides or finite contract terms need separate review'
  if (extra.length) row.original_columns = extra
  return row
}

export async function readChargebeeDashboard(input: Input, zone: string) {
  input.only(['source', 'site', 'timezone', 'returnTo', 'fingerprint', ...uploads, ...history, ...[...uploads, ...history].flatMap(name => [name, name + '_b64', name + '_name'])], { unique: true })
  const site = input.text('site', { max: 63 })
  insist(chargebeeSite.test(site), 'chargebee_site_required')
  if (input.has('timezone')) insist(input.text('timezone') === zone, 'chargebee_business_timezone_mismatch', 422, { expected: zone })
  const files: Record<string, KitFile> = Object.create(null), hashes: Record<string, string> = Object.create(null)
  const parsed: Record<string, any> = Object.create(null), carry: Record<string, string> = { site, timezone: zone }
  const artifacts: SourceBundle['artifacts'] = []
  const rejected: Preview['rejected'] = [], receipt: NonNullable<Preview['receipt']> = []
  const locations: Record<string, { artifact: string; row: number; hash: string }[]> = Object.create(null)
  const clock = dashboardClock(zone)
  const containers: Record<string, { name: string; sha256: string }> = {}
  let remaining = dashboardBytes
  for (const field of uploads) {
    insist(!input.has(field) || !input.has(field + '_b64'), 'duplicate_capture_file')
    const upload = await kitFile(input, field, true)
    if (!upload) continue
    containers[field] = { name: upload.filename, sha256: sha256(upload.bytes) }
    carry[field + '_b64'] = Buffer.from(upload.bytes).toString('base64')
    carry[field + '_name'] = upload.filename
    for (const member of await dashboardFiles(upload, remaining)) {
      remaining -= member.bytes.length
      const { headers, rows } = readChargebeeCsv(member.bytes)
      rejectChargebeeSecrets(rows)
      const staff = field === 'staff'
      if (staff) insist(['Email', 'Name', 'Role', 'Status'].every(k => headers.includes(k)) && headers.every(k => ['Email', 'Name', 'Role', 'Status', 'Nectar Role'].includes(k)), 'chargebee_staff_headers', 422)
      const schema = Object.entries(schemas).find(([, kind]) => headers.includes(kind + '[id]'))
      const filename = member.filename
      const name = ['dashboard', site, ...(staff ? ['staff'] : []), filename].join('/')
      insist(!receipt.some(r => r.file === filename), 'duplicate_chargebee_csv', 422, { file: filename })
      const hash = sha256(member.bytes)
      artifacts.push({ name, sha256: hash, size: member.bytes.length, original: { status: 'available', base64: Buffer.from(member.bytes).toString('base64') } })
      receipt.push({ file: filename, input: rows.length, carried: 0, notCarried: rows.length })
      if (!staff && !schema) {
        for (const { row } of rows) rejected.push({ location: filename + ' #' + row, reason: 'unsupported Chargebee CSV headers; no native mapping for this file' })
        continue
      }
      const [list, kind] = staff ? ['staff', 'staff'] : schema!
      const sources = locations[list] ??= []
      for (const { row } of rows) sources.push({ artifact: name, row, hash })
      hashes[list] = hash
      files[list] = { ...member, filename: name }
      const table = parsed[list] ??= { list: [] }
      table.list.push(...rows.map(({ cells }) => ({ [kind]: staff ? {
        id: cells.Email.trim().toLowerCase(), name: cells.Name.trim(), role: cells.Role.trim(), status: cells.Status.trim(), nectarRole: cells['Nectar Role']?.trim() ?? '',
      } : billingRow(cells, kind, clock) })))
    }
  }
  insist(artifacts.length, 'chargebee_dashboard_files_required', 422)
  // Bind the site, source field, filename and exact ZIP bytes to review while
  // retaining just the checked CSV members as individually erasable originals.
  const control = Buffer.from(canonicalJson({ site, timezone: zone, containers }))
  artifacts.push({ name: 'dashboard-inputs.json', sha256: sha256(control), size: control.length, original: { status: 'available', base64: control.toString('base64') } })
  const declarations = Object.fromEntries(Object.entries(parsed).map(([key, value]) => [key, { count: value.list.length, has_more: false }]))
  if (history.some(field => input.has(field) || input.has(field + '_b64'))) {
    insist(history.every(field => !input.has(field) || !input.has(field + '_b64')), 'duplicate_capture_file')
    const captured = await readCapture(input, history, ['manifest'])
    const manifest = captured.parsed.manifest
    checkChargebeePaymentDetails(manifest, 'manifest')
    insist(manifest?.source === 'chargebee' && manifest.site === site && (manifest.timezone === undefined || manifest.timezone === zone), 'chargebee_history_manifest_site_or_timezone', 422)
    insist(manifest.files && typeof manifest.files === 'object' && !Array.isArray(manifest.files)
      && Object.keys(manifest.files).every(key => history.some(field => field !== 'manifest' && field === key && captured.files[field])), 'unsupported_capture_files')
    for (const field of history) {
      const file = captured.files[field]
      if (!file) continue
      const name = file.filename
      insist(name && !/[/\\\x00-\x1f]/.test(name) && !artifacts.some(a => a.name.endsWith('/' + name)), 'duplicate_or_invalid_capture_name', 422)
      const artifact = 'dashboard/' + site + '/' + name
      const hash = captured.hashes[field]
      const bytes = file.bytes
      artifacts.push({ name: artifact, sha256: hash, size: bytes.length, original: { status: 'available', base64: captured.carry[field + '_b64'] } })
      if (field === 'manifest') continue
      files[field] = { filename: artifact, bytes }
      hashes[field] = hash
      parsed[field] = captured.parsed[field]
      insist(Array.isArray(parsed[field]?.list), 'not_a_chargebee_list', 400, { file: field })
      declarations[field] = manifest.files[field]
      receipt.push({ file: name, input: parsed[field].list.length, carried: 0, notCarried: parsed[field].list.length })
    }
    Object.assign(carry, captured.carry)
  }
  parsed.manifest = { source: 'chargebee', site, files: declarations }
  return { files, hashes, parsed, carry, artifacts, rejected, receipt, locations }
}
