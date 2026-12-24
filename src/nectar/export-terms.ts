// What another biller needs beside an amount: its currency, how often it is
// billed, what comes off it, and how the customer wants to be invoiced.
import type { Bindings } from '../auth.server'
import { canRead, type Actor } from './actor'
import { GRANT_REMAINING_SQL } from './balance'
import { all, parseJson, type Row } from './core'
import { plainMoney } from './decimal'
import { amountCouponTerms } from './promotions'

export const PRICE_TERM_COLUMNS = ['currency', 'billing_interval', 'billing_interval_count', 'billing_timing', 'price_name', 'pricing_model', 'tiers_json', 'package_size', 'product_name', 'billing_anchor_date', 'discounts_json', 'price_provider_ref', 'collection', 'billed_through', 'bill_day', 'trial_payment']
/** Columns of a subscription item's price. One without an interval of its own is on the ordinary monthly bill and names no timing.
 * `billed_through` is the first day of the item that no issued bill covers yet. The bill can be the item's own, the one of its
 * parent account, or the one that billed a plan change. */
export const PRICE_TERM_SQL = `p.currency, COALESCE(b.interval_unit, p.billing_interval) AS interval_unit, COALESCE(b.interval_count, 1) AS interval_count, b.billing_timing, p.nickname, p.pricing_model, p.tiers_json, p.package_size, pr.name AS product_name, s.billing_anchor_date,
  p.provider_ref AS price_provider_ref, s.provider_collection, s.trial_payment,
  NULLIF(MAX(COALESCE((SELECT MAX(l.period_end) FROM nc_invoice_lines l JOIN nc_invoices n ON n.id = l.invoice_id WHERE (n.subscription_id = s.id OR n.id IN (SELECT invoice_id FROM nc_hierarchy_consumed WHERE subscription_id = s.id)) AND n.status = 'issued' AND l.price_id = p.id AND json_extract(l.evidence_json, '$.item') = i.id), ''),
    COALESCE((SELECT MAX(t.service_end) FROM nc_billing_components t JOIN nc_plan_changes x ON x.new_item_id = t.item_id AND x.status = 'approved' WHERE t.subscription_id = s.id AND t.item_id = i.id), '')), '') AS billed_through`
export const priceTerms = (row: Row, discounts: Row[]) => [row.currency, row.interval_unit, row.interval_count, row.billing_timing, row.nickname, row.pricing_model, row.tiers_json, row.package_size, row.product_name, row.billing_anchor_date, JSON.stringify(discounts),
  row.price_provider_ref, row.provider_collection, row.billed_through, row.billing_anchor_date ? Number(row.billing_anchor_date.slice(8)) : row.anchor_day, row.trial_payment]

/** Every approved discount, credit and price override of a subscription, and its coupons of a fixed amount.
 * A fixed credit comes off one bill: once an issued bill has it, `used_on_invoice` names that bill. */
export async function subscriptionDiscounts(env: Bindings, subscription: string): Promise<Row[]> {
  const [amendments, coupons] = await Promise.all([
    all(env, `SELECT a.kind, a.value, a.price_id, a.item_id, a.effective_from, a.effective_to, a.note, CASE WHEN a.kind = 'fixed_credit' THEN (SELECT i.number FROM nc_invoice_lines l JOIN nc_invoices i ON i.id = l.invoice_id
      WHERE i.subscription_id = a.subscription_id AND i.status = 'issued' AND l.kind = 'credit' AND json_extract(l.evidence_json, '$.amendment') = a.id LIMIT 1) END AS used_on_invoice
      FROM nc_amendments a WHERE a.subscription_id = ? AND a.status = 'approved' ORDER BY a.effective_from, a.id`, subscription),
    amountCouponTerms(env, subscription),
  ])
  return [...amendments.map(({ used_on_invoice, ...row }) => used_on_invoice ? { ...row, used_on_invoice } : row), ...coupons]
}

export const CUSTOMER_TERM_COLUMNS = ['currency', 'tax_exempt', 'tax_exempt_ref', 'tax_country', 'tax_number', 'language', 'payment_terms_days', 'purchase_order', 'invoice_settings_json', 'contacts_json', 'stripe_customers_json', 'goodwill_credit']
/** The days to pay are the customer's own, or the company's usual ones. The Stripe customer whose card is charged, and
 * credit not used yet, are for who may read payments. */
export const customerTermSql = (actor: Actor) => `${canRead(actor, 'payments')
  ? `(SELECT json_group_array(json_object('account',b.account_ref,'customer',b.stripe_customer_ref)) FROM nc_stripe_customer_bindings b WHERE b.customer_id=c.id) AS linked, (SELECT COALESCE(SUM(${GRANT_REMAINING_SQL}),0) FROM nc_balance_entries g WHERE g.kind='goodwill' AND g.customer_id=c.id) AS credit`
  : 'NULL AS linked, NULL AS credit'}, c.currency, c.tax_exempt, c.tax_exempt_ref, c.tax_country, c.tax_number, c.language, c.invoice_settings_json,
  COALESCE(json_extract(c.invoice_settings_json, '$.paymentTermsDays'), (SELECT payment_terms_days FROM nc_business WHERE singleton = 1)) AS payment_terms_days, json_extract(c.invoice_settings_json, '$.poNumber') AS purchase_order`
export async function customerTerms(env: Bindings, row: Row) {
  const contacts = await all(env, 'SELECT name, email, role FROM nc_contacts WHERE customer_id = ? ORDER BY role, email, id', row.id)
  return [row.currency, row.tax_exempt ? 'yes' : 'no', row.tax_exempt_ref, row.tax_country, row.tax_number, row.language, row.payment_terms_days, row.purchase_order, JSON.stringify(parseJson(row.invoice_settings_json, {})), JSON.stringify(contacts), row.linked ?? '', row.credit === null ? '' : plainMoney(row.credit)]
}
