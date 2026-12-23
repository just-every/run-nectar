// An invented maker's Paddle Billing lists, in the shapes of Paddle's API version 1: amounts are strings in cents,
// a subscription carries its price and product, and a sale to a private person abroad has the tax inside its price.
const id = (kind, key) => `${kind}_01${key.padEnd(24, '0').slice(0, 24)}`
export const MOVE_AT = '2026-10-02T18:00:00Z', ZONE = 'America/Los_Angeles'

const product = { id: id('pro', 'team'), name: 'Birch Notes Team', type: 'standard', tax_category: 'standard', status: 'active', description: 'Shared notes, per seat' }
const price = (key, interval, amount) => ({ id: id('pri', key), product_id: product.id, name: `Team ${key}`, description: `Team ${key}`, type: 'standard', billing_cycle: { interval, frequency: 1 }, trial_period: null, tax_mode: 'account_setting',
  unit_price: { amount: String(amount), currency_code: 'USD' }, unit_price_overrides: [{ country_codes: ['DE'], unit_price: { amount: '1100', currency_code: 'EUR' } }], quantity: { minimum: 1, maximum: 200 }, status: 'active' })
const monthly = price('monthly', 'month', 1200), yearly = price('yearly', 'year', 12000)
const discount = { id: id('dsc', 'friend'), status: 'active', description: 'Friends, 20% for a year', code: 'FRIEND20', type: 'percentage', amount: '20', currency_code: null, recur: true, maximum_recurring_intervals: 12, restrict_to: null }

// next: the instant Paddle bills again. began: the first bill. The last period runs from the renewal before.
const companies = [
  { key: 'alder', name: 'Alder Press', seats: 4, began: '2025-05-28T17:20:11Z', last: '2026-09-28T17:20:11Z', next: '2026-10-28T17:20:11Z', tax: 384 },
  { key: 'harbor', name: 'Harbor Row', seats: 7, began: '2026-02-06T04:30:00Z', last: '2026-09-06T04:30:00Z', next: '2026-10-06T04:30:00Z' },
  { key: 'dove', name: 'Dovetail', seats: 6, began: '2026-03-31T20:00:00Z', last: '2026-09-30T20:00:00Z', next: '2026-10-31T20:00:00Z' },
  { key: 'umber', name: 'Umber Press', seats: 40, price: yearly, began: '2024-10-15T16:00:00Z', last: '2025-10-15T16:00:00Z', next: '2026-10-15T16:00:00Z', po: 'UUP-2271', open: true },
  { key: 'iron', name: 'Ironwood', seats: 12, began: '2026-04-09T17:00:00Z', last: '2026-09-09T17:00:00Z', next: '2026-10-09T17:00:00Z', off: 20 },
  { key: 'salt', name: 'Saltbox', seats: 3, began: '2026-09-20T16:00:00Z', last: '2026-09-20T16:00:00Z', next: '2026-10-20T16:00:00Z', trial: true },
  { key: 'mill', name: 'Millrace', seats: 2, began: '2026-04-11T15:00:00Z', last: '2026-09-11T15:00:00Z', next: '2026-10-11T15:00:00Z', leaves: true },
  { key: 'zurich', name: null, seats: 1, country: 'CH', began: '2026-05-12T15:00:00Z', last: '2026-09-12T15:00:00Z', next: '2026-10-12T15:00:00Z', inside: 90 },
  { key: 'berlin', name: null, seats: 1, country: 'DE', currency: 'EUR', began: '2026-05-13T15:00:00Z', last: '2026-09-13T15:00:00Z', next: '2026-10-13T15:00:00Z' },
]

export function paddleCompany() {
  const data = { customers: [], addresses: [], businesses: [], subscriptions: [], transactions: [], discounts: [discount] }, next = {}
  for (const c of companies) {
    const [customer_id, address_id, subscription_id, currency_code] = [id('ctm', c.key), id('add', c.key), id('sub', c.key), c.currency ?? 'USD'], business_id = c.name ? id('biz', c.key) : null, plan = c.price ?? monthly
    data.customers.push({ id: customer_id, name: null, email: `accounts@${c.key}.example.test`, status: 'active', locale: 'en', custom_data: null })
    data.addresses.push({ id: address_id, customer_id, first_line: c.po ? '300 College Road' : null, second_line: null, city: c.po ? 'Columbus' : null, region: c.country ? null : 'OH', postal_code: '43210', country_code: c.country ?? 'US', status: 'active' })
    if (c.name) data.businesses.push({ id: business_id, customer_id, name: c.name, tax_identifier: null, company_number: null, status: 'active' })
    const ends = { starts_at: c.last, ends_at: c.next }
    data.subscriptions.push({ id: subscription_id, status: c.trial ? 'trialing' : 'active', customer_id, address_id, business_id, currency_code, started_at: c.began, first_billed_at: c.trial ? null : c.began, created_at: c.began, next_billed_at: c.leaves ? null : c.next, canceled_at: null, paused_at: null,
      collection_mode: c.po ? 'manual' : 'automatic', billing_details: c.po ? { purchase_order_number: c.po, payment_terms: { interval: 'day', frequency: 30 } } : null, billing_cycle: plan.billing_cycle, current_billing_period: ends,
      scheduled_change: c.leaves ? { action: 'cancel', effective_at: c.next, resume_at: null } : null, discount: c.off ? { id: discount.id, starts_at: c.began, ends_at: '2027-04-09T17:00:00Z', type: 'percentage' } : null,
      items: [{ status: 'active', quantity: c.seats, recurring: true, price: plan, product, trial_dates: null }] })
    const gross = Number(plan.unit_price.amount) * c.seats, off = gross * (c.off ?? 0) / 100, tax = c.tax ?? c.inside ?? 0, subtotal = gross - (c.inside ?? 0), total = gross - off + (c.tax ?? 0)
    next[subscription_id] = { total: c.leaves ? null : gross - off, at: c.next }
    if (c.trial) continue
    const totals = { subtotal: String(subtotal), discount: String(off), tax: String(tax), total: String(total) }
    data.transactions.push({ id: id('txn', c.key), status: c.open ? 'billed' : 'completed', customer_id, address_id, business_id, subscription_id, currency_code, origin: 'subscription_recurring', invoice_number: `5521-1${data.transactions.length}`, collection_mode: c.po ? 'manual' : 'automatic', billed_at: c.last, created_at: c.last, billing_period: ends,
      items: [{ price_id: plan.id, price: plan, quantity: c.seats, proration: null }],
      details: { totals: { ...totals, grand_total: String(total), balance: c.open ? String(total) : '0', currency_code }, line_items: [{ id: id('txnitm', c.key), price_id: plan.id, quantity: c.seats, proration: null, totals, product }] } })
  }
  return { data, next }
}
export const paddleList = rows => ({ data: rows, meta: { request_id: 'test', pagination: { per_page: 200, has_more: false, estimated_total: rows.length } } })
export const paddleManifest = data => ({ source: 'paddle', files: Object.fromEntries(Object.entries(data).map(([name, rows]) => [name, { count: rows.length, has_more: false }])) })
