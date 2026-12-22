// An invented Irish company as Stripe Billing holds it on the morning it moves:
// Fennel Rota, Dublin, EUR with 23% VAT. Small enough to add up by hand; the
// larger company in stripe-company.mjs carries the published object shapes.
export const EURO_MOVE_DAY = '2026-11-03'
export const EURO_ZONE = 'Europe/Dublin'
const CAPTURED = Date.parse('2026-11-03T09:00:00Z') / 1000
const at = day => Date.parse(`${day}T12:00:00Z`) / 1000
const VAT = { id: 'txr_FeVat', object: 'tax_rate', active: true, country: 'IE', display_name: 'VAT', inclusive: false, percentage: 23 }

const PRICES = {
  studio: ['price_FeStudio', 10000, 'month', 'eur', 'exclusive'], seat: ['price_FeSeat', 999, 'month', 'eur', 'exclusive'],
  yearly: ['price_FeYearly', 99000, 'year', 'eur', 'exclusive'], pounds: ['price_FePounds', 8500, 'month', 'gbp', 'exclusive'],
  included: ['price_FeIncluded', 12300, 'month', 'eur', 'inclusive'],
}

// key, name, price, quantity, renews, last billed from, VAT cents, what is different
const CUSTOMERS = [
  ['alder', 'Alder Café Teoranta', 'studio', 1, '2026-11-10', '2026-10-10', 2300],
  ['bramble', 'Bramble Nurseries', 'seat', 3, '2026-11-15', '2026-10-15', 574, { coupon: 500, open: true }],
  ['clover', 'Clover Gärten GmbH', 'studio', 1, '2026-11-12', '2026-10-12', 0, { reverse: true }],
  ['dogwood', 'Dogwood Clinic', 'yearly', 1, '2027-06-08', '2026-06-08', 22770],
  ['elder', 'Elder Pharmacy', 'included', 1, '2026-11-09', '2026-10-09', 2300],
  ['furze', 'Furze Dance School', 'pounds', 1, '2026-11-11', '2026-10-11', 1955],
  ['gorse', 'Gorse Garage', 'studio', 1, '2026-11-20', '2026-10-20', 2300, { leaving: true }],
  ['hazel', 'Hazel Theatre', 'studio', 1, '2026-11-14', '2026-10-31', 0, { trial: true }],
  ['juniper', 'Juniper Kitchens', 'studio', 1, '2026-12-02', '2026-11-02', 2300],
]

const list = (url, data) => ({ object: 'list', url, has_more: false, data })

export function stripeEuroCompany() {
  const products = [{ id: 'prod_FeRota', object: 'product', active: true, name: 'Fennel Rota', description: '', metadata: {} }]
  const prices = Object.values(PRICES).map(([id, cents, interval, currency, behaviour]) => ({ id, object: 'price', active: true, billing_scheme: 'per_unit', created: at('2025-01-06'), currency, livemode: true, metadata: {}, nickname: id.slice(8),
    product: 'prod_FeRota', recurring: { interval, interval_count: 1, meter: null, usage_type: 'licensed' }, tax_behavior: behaviour, type: 'recurring', unit_amount: cents, unit_amount_decimal: String(cents) }))
  const coupons = [{ id: 'FRIENDS5', object: 'coupon', name: '€5 off', amount_off: 500, percent_off: null, currency: 'eur', duration: 'forever', valid: true }]
  const customers = [], subscriptions = [], invoices = [], payments = []
  for (const [key, name, plan, quantity, renews, billed, vat, { coupon = 0, open = false, reverse = false, leaving = false, trial = false } = {}] of CUSTOMERS) {
    const [price, cents, , currency] = PRICES[plan], customer = `cus_Fe_${key}`, subscription = `sub_Fe_${key}`, invoice = `in_Fe_${key}`
    const included = plan === 'included', gross = trial ? 0 : cents * quantity, total = gross - coupon + (included ? 0 : vat), send = open
    const start = trial ? at(billed) : at(`2026-${billed.slice(5)}`)
    customers.push({ id: customer, object: 'customer', address: { line1: '1 Main Street', line2: null, city: reverse ? 'Köln' : 'Galway', state: null, postal_code: null, country: reverse ? 'DE' : 'IE' }, balance: 0, created: start - 60, currency, discount: null,
      email: `${key}@fennel.example`, invoice_settings: { custom_fields: null, default_payment_method: `pm_Fe_${key}` }, livemode: true, metadata: {}, name, tax_exempt: reverse ? 'reverse' : 'none' })
    const discount = coupon ? { id: `di_Fe_${key}`, object: 'discount', end: null, source: { coupon: 'FRIENDS5', type: 'coupon' }, start, subscription } : null
    subscriptions.push({ id: subscription, object: 'subscription', automatic_tax: { enabled: false }, billing_cycle_anchor: trial ? at(renews) : start, cancel_at: leaving ? at(renews) : null, cancel_at_period_end: leaving, canceled_at: null, ended_at: null,
      collection_method: send ? 'send_invoice' : 'charge_automatically', created: start, currency, customer, default_payment_method: null, default_tax_rates: reverse ? [] : [VAT], discounts: discount ? [discount] : [], latest_invoice: invoice, livemode: true, metadata: {}, pause_collection: null, schedule: null,
      items: list('/v1/subscription_items', [{ id: `si_Fe_${key}`, object: 'subscription_item', current_period_start: at(billed), current_period_end: at(renews), discounts: [], price: prices.find(row => row.id === price), quantity, tax_rates: [] }]),
      start_date: start, status: trial ? 'trialing' : 'active', trial_start: trial ? start : null, trial_end: trial ? at(renews) : null, trial_settings: { end_behavior: { missing_payment_method: 'cancel' } } })
    const finalized = at(billed) + 3600, intent = !open && total ? `pi_Fe_${key}` : null
    invoices.push({ id: invoice, object: 'invoice', amount_due: total, amount_paid: open ? 0 : total, amount_remaining: open ? total : 0, billing_reason: 'subscription_cycle', collection_method: send ? 'send_invoice' : 'charge_automatically', created: at(billed), currency, customer,
      due_date: send ? at('2026-11-14') : null, livemode: true, metadata: {}, number: `FE-${key.toUpperCase()}-1`, parent: { subscription_details: { subscription }, type: 'subscription_details' }, period_start: at(billed), period_end: at(renews),
      status: open ? 'open' : 'paid', status_transitions: { finalized_at: finalized, paid_at: open ? null : finalized }, subtotal: gross, total, total_discount_amounts: coupon ? [{ amount: coupon, discount: discount.id }] : [],
      total_taxes: reverse || trial ? [] : [{ amount: vat, tax_behavior: included ? 'inclusive' : 'exclusive', tax_rate_details: { tax_rate: VAT.id }, type: 'tax_rate_details' }],
      lines: list(`/v1/invoices/${invoice}/lines`, [{ id: `il_Fe_${key}`, object: 'line_item', amount: gross, currency, description: name, discount_amounts: coupon ? [{ amount: coupon, discount: discount.id }] : [], period: { start: at(billed), end: at(renews) }, quantity,
        parent: { subscription_item_details: { proration: false, subscription, subscription_item: `si_Fe_${key}` }, type: 'subscription_item_details' }, pricing: { price_details: { price, product: 'prod_FeRota' }, type: 'price_details' } }]),
      payments: list('/v1/invoice_payments', intent ? [{ id: `inpay_Fe_${key}`, object: 'invoice_payment', payment: { payment_intent: intent, type: 'payment_intent' }, status: 'paid' }] : []) })
    if (intent) payments.push({ id: `ch_Fe_${key}`, object: 'charge', amount: total, amount_refunded: 0, created: finalized, currency, customer, livemode: true, payment_intent: intent, status: 'succeeded' })
  }
  return { customers: list('/v1/customers', customers), products: list('/v1/products', products), prices: list('/v1/prices', prices), coupons: list('/v1/coupons', coupons), subscriptions: list('/v1/subscriptions', subscriptions),
    invoices: list('/v1/invoices', invoices), payments: list('/v1/charges', payments) }
}

export const euroManifest = files => ({ source: 'stripe', captured_at: new Date(CAPTURED * 1000).toISOString(), files: Object.fromEntries(Object.entries(files).map(([name, value]) => [name, { count: value.data.length, has_more: false }])) })
