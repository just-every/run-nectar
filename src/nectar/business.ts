// Flow 1: the business's billing identity, default currency, billing timezone and
// declared tax policy. A tax policy is a declaration the owner reviews; until
// it is reviewed, no invoice can be finalised (unknown tax is never zero).
import type { Bindings } from '../auth.server'
import { actorLabel, requireCapability, requireOwner, type Actor } from './actor'
import { API_FIELDS } from './api-fields'
import { commit, guard, insist, now, one, parseJson, stmt } from './core'
import { canonicalDecimal, micros } from './decimal'
import { EU_VAT_COUNTRIES, REGION_LISTS, US_STATES, countryCode, taxNumber } from './regions'
import { validTimeZone } from './dates'
import { billingCurrency, type BillingCurrency } from './currency'
import { preparePolicyChange } from './policy-changes'
import type { Input } from './input'
import { brandingInput, invoiceBranding } from './invoice-branding'
import { invoiceFields, invoiceFieldInput } from './invoice-content'

export interface Business {
  invoice_branding_json: string; legal_name: string; address: string; address_country: string; address_region: string; billing_email: string; currency: BillingCurrency; timezone: string; invoice_prefix: string
  invoice_number_width: number; next_invoice_number: number; next_credit_number: number; credit_prefix: string | null; credit_number_width: number; payment_terms_days: number; invoice_fields_json: string
  tax_jurisdiction: string; tax_mode: 'undeclared' | 'no_tax' | 'flat_rate'; tax_rate: string; tax_note: string
  tax_country: string; tax_label: '' | 'VAT' | 'GST' | 'Sales tax'; tax_registration: string; tax_reverse_charge: number
  tax_reviewed_by: string | null; tax_reviewed_at: number | null; revision: number; updated_at: number
  customer_category_label: string
}


export async function business(env: Bindings): Promise<Business | null> {
  return await one<Business>(env, 'SELECT * FROM nc_business WHERE singleton = 1')
}

export async function requireBusiness(env: Bindings): Promise<Business> {
  const found = await business(env)
  insist(found, 'business_not_configured', 409)
  return found
}

export const taxReady = (b: Business) => b.tax_mode !== 'undeclared' && !!b.tax_reviewed_at

export async function businessView(env: Bindings, actor: Actor) {
  requireCapability(actor, 'read')
  const found = await business(env)
  return found ? { ...found, taxReady: taxReady(found) } : null
}

/** Saves identity and timezone. The timezone sets period boundaries, so it is fixed once an invoice is issued. */
export async function configureBusiness(env: Bindings, actor: Actor, input: Input) {
  requireOwner(actor)
  const current = await business(env)
  // A misspelt field must not pass for saved: these are the seller and the payment details on every
  // bill. What GET business returned may be sent back whole.
  input.only([...Object.keys(API_FIELDS['business.configure']), 'returnTo', ...Object.keys(current ?? {}), 'taxReady'])
  const legalName = input.text('legal_name', { max: 160 })
  const timezone = input.text('timezone', { max: 60 })
  insist(validTimeZone(timezone), 'invalid_timezone')
  const typedPrefix = input.text('invoice_prefix', { max: 39 }).toUpperCase()
  // Numbering adds its own dash. A series already running keeps its exact prefix.
  const prefix = typedPrefix === current?.invoice_prefix ? typedPrefix : typedPrefix.replace(/-+$/, '')
  insist(/^[A-Z0-9-]{1,39}$/.test(prefix), 'invalid_invoice_prefix')
  const terms = input.integer('payment_terms_days', { min: 0, max: 120 })!
  const email = input.text('billing_email', { max: 200, optional: true }).toLowerCase()
  insist(!email || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 'invalid_billing_email')
  const currency = billingCurrency(input.text('currency', { max: 3, optional: true }), current?.currency)
  const address = input.text('address', { max: 400, optional: true })
  const countryText = input.text('address_country', { max: 2, optional: true, fallback: current?.address_country })
  const country = countryText ? countryCode(countryText) : ''
  const regionText = input.text('address_region', { max: 80, optional: true, fallback: current?.address_region })
  const listed = REGION_LISTS[country]
  // A region saved before 0.1.5 may be free text (Queensland): it stays as it is until the owner changes it.
  const unchanged = !!current && country === current.address_country && regionText.toUpperCase() === current.address_region.toUpperCase()
  // A new listed region is its code (QLD, CA); elsewhere the region is the owner's own words, or none.
  const region = unchanged ? current.address_region : listed ? regionText.toUpperCase() : regionText
  insist(!region || country, 'address_country_required')
  if (country && !unchanged) {
    insist(!listed || (region && input.has('address_region')), 'address_region_required')
    insist(!listed || !region || listed.includes(region), 'invalid_address_region')
  }
  if (country && country !== current?.address_country) insist(input.has('currency'), 'workspace_currency_required')
  const branding = await brandingInput(input, current?.invoice_branding_json), brandingJson = JSON.stringify(branding)
  // Customers send money to these details, so the audit trail says when they were set, changed or removed. It holds no account number.
  const remitTo = invoiceBranding(parseJson(current?.invoice_branding_json, {})).remitTo
  const paymentDetails = branding.remitTo === remitTo ? {} : { paymentDetails: !branding.remitTo ? 'removed' : remitTo ? 'changed' : 'added' }
  const invoiceFieldsJson = input.has('invoice_fields') ? JSON.stringify(invoiceFields(input.json('invoice_fields'))) : input.flag('invoice_fields_edit') ? JSON.stringify(invoiceFieldInput(input)) : current?.invoice_fields_json ?? '{}'
  const categoryLabel = input.has('customer_category_label') || input.flag('customer_category_edit')
    ? input.text('customer_category_label', { max: 60, optional: true })
    : current?.customer_category_label ?? ''
  const audit = { actor: actorLabel(actor), action: 'business.configure', subject: 'business', detail: { legalName, country, region, currency, timezone, prefix, terms, categoryLabel, ...paymentDetails } }
  if (!current) {
    await commit(env, [stmt(env, 'INSERT INTO nc_business (singleton, legal_name, address, address_country, address_region, billing_email, currency, timezone, invoice_prefix, credit_prefix, payment_terms_days, invoice_fields_json, invoice_branding_json, customer_category_label, updated_at) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', legalName, address, country, region, email, currency, timezone, prefix, `${prefix}-CN-`, terms, invoiceFieldsJson, brandingJson, categoryLabel, now())], audit)
    return await business(env)
  }
  const revision = input.integer('revision', { min: 1, max: 1_000_000 })
  insist(revision === current.revision, 'stale', 409)
  insist(timezone === current.timezone || !await one(env, "SELECT 1 FROM nc_invoices WHERE status = 'issued' LIMIT 1"), 'timezone_fixed_after_first_invoice', 409)
  // Receivables and ageing total in the workspace currency, so it is fixed once an invoice is issued, as the timezone is.
  insist(currency === current.currency || !await one(env, "SELECT 1 FROM nc_invoices WHERE status = 'issued' LIMIT 1"), 'currency_fixed_after_first_invoice', 409)
  await commit(env, [
    guard(env, 'stale', 'EXISTS(SELECT 1 FROM nc_business WHERE singleton = 1 AND revision = ?)', current.revision),
    guard(env, 'timezone_fixed_after_first_invoice', "? = (SELECT timezone FROM nc_business) OR NOT EXISTS(SELECT 1 FROM nc_invoices WHERE status = 'issued')", timezone),
    guard(env, 'currency_fixed_after_first_invoice', "? = (SELECT currency FROM nc_business) OR NOT EXISTS(SELECT 1 FROM nc_invoices WHERE status = 'issued')", currency),
    stmt(env, 'UPDATE nc_business SET legal_name = ?, address = ?, address_country = ?, address_region = ?, billing_email = ?, currency = ?, timezone = ?, invoice_prefix = ?, payment_terms_days = ?, invoice_fields_json = ?, invoice_branding_json = ?, customer_category_label = ?, revision = revision + 1, updated_at = ? WHERE singleton = 1', legalName, address, country, region, email, currency, timezone, prefix, terms, invoiceFieldsJson, brandingJson, categoryLabel, now()),
  ], audit)
  return await business(env)
}

/** The tax policy the owner saved, in plain words another tool's offer can be compared with. */
export function savedTaxPolicy(b: Business) {
  if (b.tax_mode === 'undeclared') return null
  const charges = b.tax_mode === 'flat_rate'
  return { charges_tax: charges, name: charges ? b.tax_label || (b.tax_jurisdiction === 'AU' ? 'GST' : 'Sales tax') : null, rate: charges ? b.tax_rate : null,
    country: b.tax_country || (b.tax_jurisdiction === 'AU' ? 'AU' : 'US'), state: US_STATES.includes(b.tax_jurisdiction) ? b.tax_jurisdiction : null }
}

/** Prepares a tax policy change. Applying it clears the review before finalising. A policy is one owner-declared rate on
 * tax-exclusive lines (US sales tax for one state, or VAT or GST for a country), or no tax; Nectar determines nothing. */
export async function declareTax(env: Bindings, actor: Actor, input: Input) {
  requireOwner(actor)
  await requireBusiness(env)
  const jurisdictionText = input.text('tax_jurisdiction', { max: 2, optional: true }).toUpperCase()
  const countryText = input.text('tax_country', { max: 2, optional: true })
  // Before tax_country, a declaration named AU or a US state: keep reading those as they were.
  const country = countryText ? countryCode(countryText, 'invalid_tax_jurisdiction') : jurisdictionText === 'AU' ? 'AU' : US_STATES.includes(jurisdictionText) ? 'US' : ''
  insist(country, 'invalid_tax_jurisdiction')
  const jurisdiction = country === 'US' ? jurisdictionText : country
  insist(country !== 'US' || US_STATES.includes(jurisdiction), 'invalid_tax_jurisdiction')
  insist(country === 'US' || !jurisdictionText || jurisdictionText === country, 'invalid_tax_jurisdiction')
  const profile = input.text('tax_mode', { max: 20 })
  insist(profile === 'no_tax' || (country === 'US' ? profile === 'flat_rate' : profile === 'gst' || profile === 'vat'), 'invalid_tax_mode')
  const mode = profile === 'no_tax' ? 'no_tax' : 'flat_rate'
  const label = mode === 'no_tax' ? '' : profile === 'vat' ? 'VAT' : profile === 'gst' ? 'GST' : 'Sales tax'
  const rate = mode === 'flat_rate' ? canonicalDecimal(input.text('tax_rate', { max: 12 }), 'tax_rate') : '0.00'
  insist(mode === 'no_tax' || (micros(rate) > 0n && micros(rate) < 100n * 1_000_000n), 'invalid_tax_rate')
  const registration = taxNumber(input.text('tax_registration', { max: 60, optional: true }))
  const reverseCharge = input.flag('tax_reverse_charge')
  insist(!reverseCharge || (label === 'VAT' && EU_VAT_COUNTRIES.includes(country)), 'reverse_charge_requires_eu_vat')
  insist(!reverseCharge || registration, 'reverse_charge_requires_registration')
  const note = input.text('tax_note', { max: 1000 })
  return await preparePolicyChange(env, actor, 'tax', { country, jurisdiction, mode, label, rate, registration, reverseCharge, note })
}

/** The owner confirms the declared policy has been reviewed (for example with their accountant). */
export async function reviewTax(env: Bindings, actor: Actor, input: Input) {
  requireOwner(actor)
  const current = await requireBusiness(env)
  insist(current.tax_mode !== 'undeclared', 'tax_not_declared', 409)
  const revision = input.integer('revision', { min: 1, max: 1_000_000 })
  insist(revision === current.revision, 'stale', 409)
  await commit(env, [
    guard(env, 'stale', 'EXISTS(SELECT 1 FROM nc_business WHERE singleton = 1 AND revision = ?)', current.revision),
    stmt(env, 'UPDATE nc_business SET tax_reviewed_by = ?, tax_reviewed_at = ?, revision = revision + 1, updated_at = ? WHERE singleton = 1', actorLabel(actor), now(), now()),
  ], { actor: actorLabel(actor), action: 'tax.review', subject: 'business', detail: { country: current.tax_country, jurisdiction: current.tax_jurisdiction, mode: current.tax_mode, label: current.tax_label, rate: current.tax_rate, registration: current.tax_registration, reverseCharge: !!current.tax_reverse_charge } })
  return await business(env)
}
