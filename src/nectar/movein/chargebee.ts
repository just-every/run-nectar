import { Buffer } from 'node:buffer'
import type { Bindings } from '../../auth.server'
import { canonicalJson, planD1Import, sha256, type Diagnostic, type SourceRecord, type TargetEffect } from '../../modules/import-kit/src/d1/index'
import { sourceIdentity } from '../../modules/import-kit/src/provenance/identity'
import type { Actor } from '../actor'
import { requireBusiness } from '../business'
import { all, insist } from '../core'
import type { Input } from '../input'
import { chargebeeCustomerTerms } from './chargebee-fields'
import { chargebeeBillingAddress, CHARGEBEE_CUSTOMERS_BYTES, CHARGEBEE_CUSTOMERS_FIELD, originalOnlyChargebeeFields, readChargebeeCustomers, rejectChargebeeSecrets } from './chargebee-csv'
import type { Preview } from './import'
import { billingDestination, importContext, importSources } from './import-context'

import { chargebeeCustomerId, scopedCustomerRefSql, unscopedErasureMarker } from './sources'

const { namespace, mappingVersion } = importSources.chargebee
// Capture references use colons to delimit the site and record kind.
const csvSourceId = (id: string) => id.replaceAll(':', '%3A')
const externalCustomerId = (id: string) => `chargebee:${csvSourceId(id)}`

function customerValue(id: string, cells: Record<string, string>) {
  const get = (field: string) => cells[`customer[${field}]`]?.trim() ?? ''
  const externalId = externalCustomerId(id)
  const name = get('company') || [get('first_name'), get('last_name')].filter(Boolean).join(' ') || id
  const billingEmail = get('email').toLowerCase()
  const address = chargebeeBillingAddress(cells)
  const deleted = get('deleted').toLowerCase()
  if (deleted === 'true') return 'deleted in Chargebee'
  if (deleted && deleted !== 'false') return 'invalid Chargebee deletion flag'
  if (billingEmail && (billingEmail.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(billingEmail))) return 'invalid billing email'
  if (name.length > 160 || address.length > 400) return 'customer name or billing address is too long'
  const terms = chargebeeCustomerTerms(get('preferred_currency_code'), get('taxability'), get('exempt_number'))
  if (typeof terms === 'string') return terms
  return { externalId, name, billingEmail, address, ...terms, providerRef: null }
}

export async function buildChargebeeImport(env: Bindings, actor: Actor, input: Input) {
  await requireBusiness(env)
  const field = CHARGEBEE_CUSTOMERS_FIELD
  input.only(['source', 'fingerprint', 'returnTo', field, `${field}_b64`, `${field}_name`], { unique: true })
  insist(!input.has(field) || !input.has(`${field}_b64`), 'duplicate_capture_file')
  const file = input.has(`${field}_b64`)
    ? readCarriedFile(input, field)
    : (await input.file(CHARGEBEE_CUSTOMERS_FIELD, { maxBytes: CHARGEBEE_CUSTOMERS_BYTES }))!
  insist(/\.csv$/i.test(file.filename), 'chargebee_customers_csv_required', 422)
  const rows = readChargebeeCustomers(file.bytes)
  rejectChargebeeSecrets(rows)
  const base64 = Buffer.from(file.bytes).toString('base64')
  const hash = sha256(file.bytes)
  const artifacts = [{ name: file.filename, sha256: hash, size: file.bytes.length, original: { status: 'available' as const, base64 } }]
  const diagnostics: Diagnostic[] = [], records: SourceRecord[] = []
  const rejected: Preview['rejected'] = [], attention: Preview['attention'] = []
  const location = (row: number) => ({ artifact: file.filename, row })
  const at = (row: number) => `${file.filename} row ${row}`
  const reject = (row: number, reason: string) => {
    rejected.push({ location: at(row), reason })
    diagnostics.push({ severity: 'error', code: 'CHARGEBEE_ROW_REJECTED', message: reason, location: location(row) })
  }

  const groups = new Map<string, typeof rows>()
  for (const entry of rows) {
    const id = entry.cells['customer[id]'].trim()
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,69}$/.test(id)) {
      reject(entry.row, id ? 'invalid customer[id]' : 'missing customer[id]')
      continue
    }
    const group = groups.get(id) ?? []
    group.push(entry)
    groups.set(id, group)
  }
  const scoped = new Set((await all(env, `SELECT ${scopedCustomerRefSql} AS ref FROM nc_customers
    WHERE origin='import' AND provider_ref LIKE 'chargebee:%' AND erased_at IS NULL`)).map(row => row.ref))
  const erasures = [...groups.keys()].flatMap(ref => [chargebeeCustomerId(ref), unscopedErasureMarker(ref)])
  insist(!(await all(env, 'SELECT 1 FROM nc_erased_records WHERE record_id IN (SELECT value FROM json_each(?)) LIMIT 1', JSON.stringify(erasures))).length, 'erased_import_source', 409)
  const keys = JSON.stringify([...groups.keys()].map(id => [chargebeeCustomerId(id), externalCustomerId(id),
    sourceIdentity(billingDestination, namespace, 'customer', csvSourceId(id))]))
  const matches = await all<{ id: string; external_id: string; erased_at: number | null; source_hash: string | null; same_upload: number; edited: number }>(env, `
    SELECT c.id, c.external_id, c.erased_at, s.source_hash,
      c.revision IS NOT (SELECT json_extract(p.record_json, '$.appliedRevision') FROM ik_provenance p
        WHERE p.source_identity=s.identity AND p.target_id=c.id AND p.job_id=s.job_id AND p.reversed=0) AS edited,
      EXISTS(SELECT 1 FROM ik_originals o JOIN ik_jobs j ON j.id = o.job_id
        WHERE o.job_id = s.job_id AND o.kind = 'artifact' AND o.sha256 = ? AND o.name = ? AND j.principal_id = ?) AS same_upload
    FROM json_each(?) AS wanted JOIN nc_customers c ON c.id = json_extract(wanted.value, '$[0]') OR c.external_id = json_extract(wanted.value, '$[1]')
    LEFT JOIN ik_sources s ON s.identity = json_extract(wanted.value, '$[2]')
  `, hash, file.filename, actor.id, keys)
  // Erased native ids are retained with a redacted external id.
  insist(!matches.some(row => row.erased_at !== null), 'erased_import_source', 409)
  const existing = new Map(matches.map(row => [row.external_id, row]))
  // Older undos could remove a customer without its append-only metadata.
  // Reusing that deterministic ID would attach the old edits to the new move.
  const detached = await all<{ id: string }>(env, `SELECT w.value ->> '$[0]' AS id FROM json_each(?) w
    WHERE NOT EXISTS(SELECT 1 FROM nc_customers c WHERE c.id = w.value ->> '$[0]')
    AND EXISTS(SELECT 1 FROM nc_metadata_revisions m WHERE m.kind = 'customer' AND m.record_id = w.value ->> '$[0]')`, keys)
  const detachedIds = new Set(detached.map(row => row.id))

  const effects = new Map<string, TargetEffect>()
  const customersToCreate: NonNullable<Preview['chargebee']>['customersToCreate'] = []
  const originalOnly = new Map<string, number>()
  let duplicateRows = 0
  for (const [id, group] of groups) {
    const [{ row, cells }, ...copies] = group
    const value = customerValue(id, cells)
    if (copies.some(copy => canonicalJson(customerValue(id, copy.cells)) !== canonicalJson(value))) {
      for (const entry of group) reject(entry.row, 'conflicting duplicate customer[id]; no row for this id will move')
      continue
    }
    if (typeof value === 'string') {
      for (const entry of group) reject(entry.row, value)
      continue
    }
    if (scoped.has(id)) {
      for (const entry of group) reject(entry.row, 'this ID already exists in a site-scoped capture; supply the Chargebee site with the CSV')
      continue
    }
    const targetId = chargebeeCustomerId(id)
    if (detachedIds.has(targetId)) {
      for (const entry of group) reject(entry.row, 'an earlier move left customer metadata for this id; review the old move before reusing the id')
      continue
    }
    const payloadHash = sha256(canonicalJson(value))
    const prior = existing.get(value.externalId)
    if (prior && (prior.id !== targetId || prior.source_hash !== payloadHash)) {
      for (const entry of group) reject(entry.row, 'customer id is already in Nectar with different records; existing customer kept')
      continue
    }
    if (!prior) customersToCreate.push({
      location: at(row), externalId: value.externalId, name: value.name, billingEmail: value.billingEmail,
      address: value.address, currency: value.currency ?? 'USD', taxExemptRef: value.taxExemptRef,
    })
    else if (!prior.same_upload && prior.edited) reject(row, 'customer edited in Nectar since the earlier import; existing customer kept')
    else attention.push({ location: at(row), reason: 'already imported; existing customer kept' })
    if (!value.billingEmail) attention.push({ location: at(row), reason: 'billing email is blank; add it before billing' })
    for (const [index, entry] of group.entries()) {
      const fields = originalOnlyChargebeeFields(entry.cells, value.taxExempt)
      for (const field of fields) originalOnly.set(field, (originalOnly.get(field) ?? 0) + 1)
      if (fields.length) attention.push({ location: at(entry.row), reason: `Source columns retained in the original file only: ${fields.join(', ')}.` })
      if (index > 0) {
        duplicateRows++
        attention.push({ location: at(entry.row), reason: `duplicate customer row; matches row ${row}` })
      }
    }
    // Rebuild the original plan on exact replay. Other uploads keep existing
    // customers out of the write plan, including customers since edited in Nectar.
    if (prior && !prior.same_upload) continue
    const sourceId = csvSourceId(id)
    for (const entry of group) records.push({ namespace, kind: 'customer', sourceId, payload: value, payloadHash, artifactHash: hash, location: location(entry.row) })
    effects.set(sourceId, { targetKind: 'customer', targetId, value })
  }
  const context = importContext(env, actor, importSources.chargebee)
  const plan = await planD1Import({ artifacts, records, diagnostics }, {
    version: mappingVersion,
    map: source => ({ effects: [effects.get(source.sourceId)!] }),
  }, context)
  const preview: Preview = {
    fingerprint: plan.fingerprint, counts: plan.counts, create: { customer: customersToCreate.length }, rejected, attention,
    receipt: [{ file: file.filename, input: rows.length, carried: rows.length - rejected.length - duplicateRows, notCarried: rejected.length + duplicateRows }],
    coverage: [{ file: file.filename, manifest: null, found: rows.length, complete: true }],
    gaps: [
      'Catalog, subscriptions, invoice history, and payment methods require a separate move.',
      'Nectar uses the import date for new customers. An empty preferred currency uses USD.',
    ],
    chargebee: { customersToCreate, originalOnly: Array.from(originalOnly, ([field, rows]) => ({ field, rows })) },
    carry: { [`${field}_b64`]: base64, [`${field}_name`]: file.filename },
  }
  return { context, plan, preview }
}

function readCarriedFile(input: Input, field: string) {
  const base64 = input.text(`${field}_b64`, { max: Math.ceil(CHARGEBEE_CUSTOMERS_BYTES / 3) * 4 })
  const bytes = Buffer.from(base64, 'base64')
  insist(bytes.toString('base64') === base64, 'invalid_base64')
  insist(bytes.length > 0 && bytes.length <= CHARGEBEE_CUSTOMERS_BYTES, 'file_size')
  return { filename: input.text(`${field}_name`, { max: 200 }), bytes }
}
