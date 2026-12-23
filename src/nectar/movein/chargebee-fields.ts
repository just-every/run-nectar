// Which captured Chargebee fields have a place in Nectar, and which only the original file keeps.
import type { Row } from '../core'

export const text = (value: unknown) => typeof value === 'string' ? value.trim() : ''
export const object = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value)

// Count fields outside the native projection without displaying arbitrary provider keys or values.
const projected = {
  customer: ['id', 'company', 'first_name', 'last_name', 'email', 'contacts', 'billing_address', 'taxability', 'exempt_number', 'vat_number', 'net_term_days', 'preferred_currency_code', 'promotional_credits', 'refundable_credits', 'excess_payments', 'unbilled_charges', 'balances', 'deleted'],
  address: ['email', 'line1', 'line2', 'line3', 'city', 'state', 'zip', 'country'],
  item_price: ['id', 'name', 'external_name', 'currency_code', 'period_unit', 'period', 'item_type', 'pricing_model', 'is_metered', 'price', 'price_in_decimal'],
  subscription: ['id', 'customer_id', 'status', 'has_scheduled_changes', 'changes_scheduled_at', 'coupons', 'discounts', 'item_tiers', 'contract_term', 'remaining_billing_cycles', 'po_number', 'net_term_days',
    'currency_code', 'billing_period', 'billing_period_unit', 'started_at', 'start_date', 'activated_at',
    'current_term_start', 'next_billing_at', 'trial_end', 'current_term_end', 'cancelled_at', 'subscription_items', 'auto_collection'],
  item: ['item_price_id', 'quantity', 'unit_price', 'unit_price_in_decimal', 'billing_cycles', 'charge_on_option', 'charge_on_event', 'charge_once'],
  invoice: ['id', 'customer_id', 'subscription_id', 'status', 'currency_code', 'date', 'due_date', 'total',
    'tax', 'amount_paid', 'amount_due', 'price_type', 'discount', 'line_items'],
  line: ['id', 'entity_id', 'entity_type', 'subscription_id', 'quantity', 'unit_amount', 'amount', 'date_from', 'date_to', 'discount_amount', 'is_prorated'],
} as const
export type CapturedKind = keyof typeof projected

export function originalOnlyFields(row: Row, kind: CapturedKind, prefix = ''): string[] {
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
