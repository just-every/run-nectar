// Flow 2: customers and their billing contacts, each customer keyed by the
// business's own external id (the id their CRM or previous biller uses).
import type { Bindings } from '../auth.server'
import { canRead, requireRead, actorLabel, requireCapability, type Actor } from './actor'
import { all, commit, guard, insist, newId, now, one, stmt, type Audit, type Row } from './core'
import { prepareMetadataRevision, withMetadata } from './metadata'
import { metadataFilter,metadataPredicate } from './metadata-query'
import type { Input } from './input'
import { languageInput } from './locale'
import { invoiceSettingsInput } from './invoice-content'
import { customerEvidenceMatches } from './customer-search'
import { billingCurrency } from './currency'
import { business } from './business'
import { US_STATES, countryCode, taxNumber } from './regions'

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
export const EXTERNAL_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/
export const CUSTOMER_CATEGORY_KEY = 'customer_category'

function taxDestinationState(input: Input, current: string | null = null) {
  if (!input.has('tax_destination_state')) return current
  const state = input.text('tax_destination_state', { max: 7 }).toUpperCase()
  if (state === 'UNKNOWN') return null
  insist(US_STATES.includes(state), 'invalid_tax_destination_state')
  return state
}

export async function customers(env: Bindings, actor: Actor,url?:URL) {
  requireRead(actor, 'customers')
  const filter=metadataPredicate('customer','c.id',url?metadataFilter(url):null)
  const rows=await all(env, `SELECT c.id, c.external_id, c.name, c.billing_email, c.language, c.currency, c.status, c.origin, c.tax_exempt,
    (SELECT COUNT(*) FROM nc_subscriptions s WHERE s.customer_id = c.id) AS subscriptions
    FROM nc_customers c WHERE ${filter.sql} ORDER BY c.name COLLATE NOCASE`,...filter.params)
  return withMetadata(env, 'customer', await filterCustomerSearch(env, actor, rows, url))
}

/** Apply the same role-aware lookup to customer lists and downloads. */
export async function filterCustomerSearch<T extends Row>(env: Bindings, actor: Actor, rows: T[], url?: URL) {
  const search = (url?.searchParams.get('search') ?? '').trim()
  if (!search || !rows.length) return rows
  const text = search.toLowerCase()
  const matches=await all(env,`SELECT m.kind,m.record_id,m.metadata_json FROM nc_metadata_revisions m WHERE m.revision=(SELECT MAX(x.revision) FROM nc_metadata_revisions x WHERE x.kind=m.kind AND x.record_id=m.record_id)`)
  const found=await customerEvidenceMatches(env,search,actor)
  for(const m of matches){
    if (['invoice','credit-note'].includes(m.kind) && !canRead(actor,'invoices') || m.kind==='payment' && (!canRead(actor,'invoices') || !canRead(actor,'payments')) || m.kind==='subscription' && !canRead(actor,'subscriptions') || m.kind==='price' && !canRead(actor,'catalog')) continue
    if(!Object.values(JSON.parse(m.metadata_json)).some(v=>String(v).toLowerCase().includes(text)))continue
    if(m.kind==='customer')found.add(m.record_id)
    else if(m.kind==='price'){for(const r of await all(env,'SELECT DISTINCT s.customer_id FROM nc_items i JOIN nc_subscriptions s ON s.id=i.subscription_id WHERE i.price_id=?',m.record_id))found.add(r.customer_id)}
    else {const table=({'subscription':'nc_subscriptions','invoice':'nc_invoices','payment':'nc_payments','credit-note':'nc_credit_notes'} as Record<string,string>)[m.kind];if(table)for(const r of await all(env,`SELECT customer_id FROM ${table} WHERE id=?`,m.record_id))found.add(r.customer_id)}
  }
  return rows.filter(r=>found.has(r.id)||[r.name,r.external_id,r.billing_email].some(v=>String(v).toLowerCase().includes(text)))
}

export async function requireCustomer(env: Bindings, id: string) {
  const row = await one(env, 'SELECT * FROM nc_customers WHERE id = ?', id)
  insist(row, 'customer_not_found', 404)
  return row
}

/** Checks a new customer record and builds its row, without writing it. */
export async function newCustomer(env: Bindings, input: Input, id: string): Promise<Row> {
  const externalId = input.text('external_id', { max: 80 })
  insist(EXTERNAL_ID.test(externalId), 'invalid_external_id')
  const name = input.text('name', { max: 160 })
  const email = input.text('billing_email', { max: 200 }).toLowerCase()
  insist(EMAIL.test(email), 'invalid_billing_email')
  const address = input.text('address', { max: 400, optional: true })
  const exempt = input.flag('tax_exempt')
  const exemptRef = input.text('tax_exempt_ref', { max: 120, optional: true })
  insist(!exempt || exemptRef, 'exemption_reference_required')
  const { taxCountry, taxId } = customerTaxInput(input)
  const language = languageInput(input.text('language', { max: 35, optional: true }))
  insist(!await one(env, 'SELECT 1 FROM nc_customers WHERE external_id = ?', externalId), 'external_id_in_use', 409)
  const settings = invoiceSettingsInput(input)
  const currency = billingCurrency(input.text('currency', { max: 3, optional: true }), (await business(env))?.currency)
  return { id, external_id: externalId, name, billing_email: email, address, tax_exempt: exempt ? 1 : 0, tax_exempt_ref: exempt ? exemptRef : '',
    tax_country: taxCountry, tax_number: taxId, language, currency, invoice_settings_json: settings, tax_destination_state: taxDestinationState(input) }
}

export function customerStatement(env: Bindings, row: Row) {
  return stmt(env, "INSERT INTO nc_customers (id, external_id, name, billing_email, address, tax_exempt, tax_exempt_ref, tax_country, tax_number, language, currency, invoice_settings_json, tax_destination_state, origin, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'native', ?, ?, ?)",
    row.id, row.external_id, row.name, row.billing_email, row.address, row.tax_exempt, row.tax_exempt_ref, row.tax_country, row.tax_number, row.language, row.currency, row.invoice_settings_json, row.tax_destination_state, newId(), now(), now())
}
export const customerAudit = (actor: Actor, row: Row): Audit =>
  ({ actor: actorLabel(actor), action: 'customer.create', subject: row.id, detail: { externalId: row.external_id, name: row.name, language: row.language, currency: row.currency } })

export async function createCustomer(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'records')
  const row = await newCustomer(env, input, newId()), id = row.id
  const statements = [customerStatement(env, row)]
  const events: Audit[] = [customerAudit(actor, row)]
  const category = input.text('customer_category', { max: 120, optional: true })
  if (category) {
    insist(await one(env, "SELECT 1 FROM nc_business WHERE customer_category_label <> ''"), 'customer_category_disabled', 409)
    const initial = prepareMetadataRevision(env, actor, 'customer', id, 1, { [CUSTOMER_CATEGORY_KEY]: category })
    statements.push(
      guard(env, 'stale', "EXISTS(SELECT 1 FROM nc_business WHERE customer_category_label <> '')"),
      initial.statement,
    )
    events.push(initial.audit)
  }
  await commit(env, statements, events)
  return { id, external_id: row.external_id }
}

/** The customer's tax country and VAT or tax number, as the owner records them. Omitted on an update keeps them. */
function customerTaxInput(input: Input, current?: Row) {
  const countryText = input.text('tax_country', { max: 2, optional: true, fallback: current?.tax_country ?? '' })
  const taxCountry = countryText ? countryCode(countryText, 'invalid_customer_tax_country') : ''
  const taxId = taxNumber(input.text('tax_number', { max: 60, optional: true, fallback: current?.tax_number ?? '' }))
  insist(!taxId || taxCountry, 'customer_tax_country_required')
  return { taxCountry, taxId }
}

export async function updateCustomer(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'records')
  const customer = await requireCustomer(env, input.text('customer', { max: 100 }))
  insist(input.text('revision', { max: 100 }) === customer.revision, 'stale', 409)
  const name = input.text('name', { max: 160 })
  const email = input.text('billing_email', { max: 200 }).toLowerCase()
  insist(EMAIL.test(email), 'invalid_billing_email')
  // Omitted on an update keeps the address, which every bill prints; an empty one clears it.
  const address = input.text('address', { max: 400, optional: true, fallback: customer.address })
  const exempt = input.flag('tax_exempt')
  const exemptRef = input.text('tax_exempt_ref', { max: 120, optional: true })
  insist(!exempt || exemptRef, 'exemption_reference_required')
  const { taxCountry, taxId } = customerTaxInput(input, customer)
  // Omitted on an update keeps the customer's current language.
  const language = languageInput(input.text('language', { max: 35, optional: true }) || customer.language)
  const settings = invoiceSettingsInput(input, customer.invoice_settings_json)
  const currency = billingCurrency(input.text('currency', { max: 3, optional: true }), billingCurrency(customer.currency))
  insist(currency === customer.currency || !await one(env, 'SELECT 1 WHERE EXISTS(SELECT 1 FROM nc_subscriptions WHERE customer_id=?) OR EXISTS(SELECT 1 FROM nc_invoices WHERE customer_id=?) OR EXISTS(SELECT 1 FROM nc_payments WHERE customer_id=?) OR EXISTS(SELECT 1 FROM nc_charges WHERE customer_id=?) OR EXISTS(SELECT 1 FROM nc_balance_requests WHERE customer_id=?) OR EXISTS(SELECT 1 FROM nc_balance_entries WHERE customer_id=?)', customer.id, customer.id, customer.id, customer.id, customer.id, customer.id), 'customer_currency_fixed', 409)
  await commit(env, [
    guard(env, 'stale', 'EXISTS(SELECT 1 FROM nc_customers WHERE id = ? AND revision = ?)', customer.id, customer.revision),
    stmt(env, "UPDATE nc_customers SET name = ?, billing_email = ?, address = ?, tax_exempt = ?, tax_exempt_ref = ?, tax_country = ?, tax_number = ?, language = ?, currency = ?, invoice_settings_json = ?, tax_destination_state = ?, revision = ?, updated_at = ? WHERE id = ?", name, email, address, exempt ? 1 : 0, exempt ? exemptRef : '', taxCountry, taxId, language, currency, settings, taxDestinationState(input, customer.tax_destination_state), newId(), now(), customer.id),
  ], { actor: actorLabel(actor), action: 'customer.update', subject: customer.id, detail: { name, email, exempt, taxCountry, taxId, language, currency } })
  return { id: customer.id }
}

export async function addContact(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'records')
  const customer = await requireCustomer(env, input.text('customer', { max: 100 }))
  const name = input.text('name', { max: 120 })
  const email = input.text('email', { max: 200 }).toLowerCase()
  insist(EMAIL.test(email), 'invalid_email')
  const role = input.text('role', { max: 40, optional: true }) || 'billing'
  insist(!await one(env, 'SELECT 1 FROM nc_contacts WHERE customer_id = ? AND email = ?', customer.id, email), 'contact_exists', 409)
  const id = newId()
  await commit(env, [stmt(env, 'INSERT INTO nc_contacts (id, customer_id, name, email, role, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, customer.id, name, email, role, actorLabel(actor), now())],
    { actor: actorLabel(actor), action: 'contact.add', subject: customer.id, detail: { contact: id, email, role } })
  return { id: customer.id, contact: id }
}
