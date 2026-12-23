// What another biller needs beside an amount: its currency, how often it is
// billed, what comes off it, and how the customer wants to be invoiced.
import type { Bindings } from '../auth.server'
import { all, parseJson, type Row } from './core'

export const PRICE_TERM_COLUMNS = ['currency', 'billing_interval', 'billing_interval_count', 'billing_timing', 'price_name', 'pricing_model', 'tiers_json', 'package_size', 'discounts_json']
/** Columns of a subscription item's price. One without an interval of its own is on the ordinary monthly bill and names no timing. */
export const PRICE_TERM_SQL = `p.currency, COALESCE(b.interval_unit, p.billing_interval) AS interval_unit, COALESCE(b.interval_count, 1) AS interval_count, b.billing_timing, p.nickname, p.pricing_model, p.tiers_json, p.package_size`
export const priceTerms = (row: Row, discounts: Row[]) => [row.currency, row.interval_unit, row.interval_count, row.billing_timing, row.nickname, row.pricing_model, row.tiers_json, row.package_size, JSON.stringify(discounts)]

/** Every approved discount, credit and price override of a subscription, and its coupons of a fixed amount. */
export async function subscriptionDiscounts(env: Bindings, subscription: string): Promise<Row[]> {
  const [amendments, coupons] = await Promise.all([
    all(env, "SELECT kind, value, price_id, item_id, effective_from, effective_to, note FROM nc_amendments WHERE subscription_id = ? AND status = 'approved' ORDER BY effective_from, id", subscription),
    all(env, "SELECT 'coupon_amount' AS kind, value, duration, months, price_ids_json, effective_from, note FROM nc_coupon_amount_terms WHERE subscription_id = ? ORDER BY effective_from, id", subscription),
  ])
  return [...amendments, ...coupons]
}

export const CUSTOMER_TERM_COLUMNS = ['currency', 'tax_exempt', 'tax_exempt_ref', 'tax_country', 'tax_number', 'language', 'invoice_settings_json', 'contacts_json']
export const CUSTOMER_TERM_SQL = 'c.currency, c.tax_exempt, c.tax_exempt_ref, c.tax_country, c.tax_number, c.language, c.invoice_settings_json'
export async function customerTerms(env: Bindings, row: Row) {
  const contacts = await all(env, 'SELECT name, email, role FROM nc_contacts WHERE customer_id = ? ORDER BY role, email, id', row.id)
  return [row.currency, row.tax_exempt ? 'yes' : 'no', row.tax_exempt_ref, row.tax_country, row.tax_number, row.language, JSON.stringify(parseJson(row.invoice_settings_json, {})), JSON.stringify(contacts)]
}
