// An invented software company as Stripe Billing holds it on the morning it
// moves: Tidewell Rota, New York, 220 billed customers. Deterministic: the same
// lists every run. `node tests/fixtures/stripe-company.mjs DIR` writes the files.
//
// Shapes are Stripe's published API objects (version 2026-12-16.endive in
// https://github.com/stripe/openapi) as its list endpoints return them:
//   customers      https://docs.stripe.com/api/customers/list
//   products       https://docs.stripe.com/api/products/list
//   prices         https://docs.stripe.com/api/prices/list
//   coupons        https://docs.stripe.com/api/coupons/list        expand[]=data.applies_to
//   subscriptions  https://docs.stripe.com/api/subscriptions/list  status=all, expand[]=data.discounts
//   invoices       https://docs.stripe.com/api/invoices/list       expand[]=data.payments
//   credit_notes   https://docs.stripe.com/api/credit_notes/list
//   payments       https://docs.stripe.com/api/charges/list
//   refunds        https://docs.stripe.com/api/refunds/list
//   disputes       https://docs.stripe.com/api/disputes/list
// Left out, as Stripe leaves it out: a discount names its coupon by id only
// (discount.source.coupon), so the coupon's terms are in coupons.json alone;
// a customer's balance is one number without its history; no card is exported.
import { mkdir, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

export const MOVE_DAY = '2026-11-03'
export const ZONE = 'America/New_York'
const CAPTURED = Date.parse('2026-11-03T14:00:00Z') / 1000
const DAY = 86_400

const unix = text => Date.parse(text) / 1000
/** Stripe steps a billing cycle in UTC from its anchor, clamping to the month's last day. */
function cycle(anchor, months, index) {
  const at = new Date(anchor * 1000), month = at.getUTCMonth() + months * index
  const last = new Date(Date.UTC(at.getUTCFullYear(), month + 1, 0)).getUTCDate()
  return Date.UTC(at.getUTCFullYear(), month, Math.min(at.getUTCDate(), last), at.getUTCHours(), at.getUTCMinutes(), at.getUTCSeconds()) / 1000
}

const PLANS = { solo: 'Solo', team: 'Team', studio: 'Studio', network: 'Network' }
// id, plan, cents, months, created, still sold, nickname
const PRICES = [
  ['price_TrSolo12', 'solo', 1200, 1, '2022-02-01', false, 'Solo 2022'], ['price_TrSolo19', 'solo', 1900, 1, '2025-01-15', true, 'Solo'],
  ['price_TrSoloY190', 'solo', 19000, 12, '2025-01-15', true, 'Solo yearly'],
  ['price_TrTeam7', 'team', 700, 1, '2022-02-01', false, 'Team seat 2022'], ['price_TrTeam9', 'team', 900, 1, '2024-06-01', true, 'Team seat'],
  ['price_TrTeamY90', 'team', 9000, 12, '2024-06-01', true, 'Team seat yearly'],
  ['price_TrStudio99', 'studio', 9900, 1, '2022-02-01', false, 'Studio 2022'], ['price_TrStudio149', 'studio', 14900, 1, '2025-01-15', true, 'Studio'],
  ['price_TrStudioY1490', 'studio', 149000, 12, '2025-01-15', true, 'Studio yearly'],
  ['price_TrNetwork600', 'network', 60000, 1, '2023-03-01', true, 'Network'], ['price_TrNetworkY6480', 'network', 648000, 12, '2023-03-01', true, 'Network yearly'],
]
const COUPONS = {
  EARLY20: { name: 'Early customer', percent_off: 20, duration: 'forever' },
  AUTUMN50: { name: 'Autumn half price', percent_off: 50, duration: 'repeating', duration_in_months: 3 },
  FRIEND15: { name: '$15 off, for good', amount_off: 1500, currency: 'usd', duration: 'forever' },
  STUDIO10: { name: 'Studio partner', percent_off: 10, duration: 'forever', products: ['prod_TrStudio'] },
  CHARITY30: { name: 'Registered charity', percent_off: 30, duration: 'forever' },
}
const RATES = { ny: { display_name: 'Sales tax', percentage: 8, country: 'US', state: 'NY', jurisdiction: 'New York', tax_type: 'sales_tax' },
  gb: { display_name: 'VAT', percentage: 20, country: 'GB', state: null, jurisdiction: 'United Kingdom', tax_type: 'vat' } }

const FIRST = ['Amber', 'Birch', 'Cobalt', 'Dune', 'Elm', 'Fern', 'Granite', 'Hazel', 'Iris', 'Juniper', 'Kestrel', 'Linden', 'Maple', 'Nettle', 'Ochre', 'Pebble', 'Quill', 'Russet', 'Sorrel', 'Thistle', 'Umber', 'Violet', 'Willow', 'Yarrow']
const SECOND = ['Bakery', 'Clinic', 'Dance School', 'Garage', 'Kitchens', 'Leisure', 'Nursery', 'Pharmacy', 'Security', 'Theatre']
const ACCENTED = ['Zoë Łukasiewicz Café', 'Peluquería Ñandú', 'Crèche Les Étoiles', 'Bäckerei Größer', 'Çağlar & Søn', '東京ベーカリー']

/** `customers` counts the billed ones before five trials; `from` starts the invoice history, and `settled` makes every customer older than it. */
export function stripeCompany({ customers: count = 215, from: HISTORY_FROM = unix('2025-11-01T00:00:00Z'), settled = false } = {}) {
  let seed = 20261103
  const random = () => { seed = seed * 1103515245 + 12345 & 0x7fffffff; return seed / 0x7fffffff }
  const below = n => Math.floor(random() * n)
  const list = (url, data) => ({ object: 'list', url, has_more: false, data })
  const id = (kind, n) => `${kind}_Tr${String(n).padStart(5, '0')}`

  const products = Object.entries(PLANS).map(([key, name]) => ({ id: `prod_Tr${key[0].toUpperCase()}${key.slice(1)}`, object: 'product', active: true, created: unix('2022-02-01T15:00:00Z'), default_price: null,
    description: `Tidewell Rota ${name}`, images: [], livemode: true, marketing_features: [], metadata: {}, name, package_dimensions: null, shippable: null, statement_descriptor: null, tax_code: null, unit_label: key === 'team' ? 'seat' : null, updated: unix('2025-01-15T15:00:00Z'), url: null }))
  const product = key => products[Object.keys(PLANS).indexOf(key)].id
  const price = ([priceId, plan, cents, months, created, active, nickname], more = {}) => ({ id: priceId, object: 'price', active, billing_scheme: 'per_unit', created: unix(`${created}T15:00:00Z`), currency: 'usd', custom_unit_amount: null,
    livemode: true, lookup_key: null, metadata: {}, nickname, product: product(plan), recurring: { interval: months === 12 ? 'year' : 'month', interval_count: 1, meter: null, usage_type: 'licensed' },
    tax_behavior: 'exclusive', tiers_mode: null, transform_quantity: null, type: 'recurring', unit_amount: cents, unit_amount_decimal: String(cents), ...more })
  const prices = [...PRICES.map(row => price(row)),
    // Two old rows nobody is billed on: a pound price from a trial market and a one-off set-up fee.
    price(['price_TrSoloGBP', 'solo', 1500, 1, '2022-09-01', false, 'Solo UK test'], { currency: 'gbp' }),
    price(['price_TrSetup', 'network', 50000, 1, '2023-03-01', false, 'Set-up'], { recurring: null, type: 'one_time' })]
  const coupons = Object.entries(COUPONS).map(([couponId, { products: only, ...c }]) => ({ id: couponId, object: 'coupon', amount_off: null, applies_to: { products: only ?? [] }, created: unix('2022-02-01T15:00:00Z'), currency: null, duration_in_months: null, livemode: true,
    max_redemptions: null, metadata: {}, percent_off: null, redeem_by: null, times_redeemed: 0, valid: true, ...c })).map(c => { if (!c.applies_to.products.length) delete c.applies_to; return c })
  const taxRates = Object.fromEntries(Object.entries(RATES).map(([key, r]) => [key, { id: `txr_Tr${key}`, object: 'tax_rate', active: true, created: unix('2022-02-01T15:00:00Z'), description: null, effective_percentage: r.percentage, flat_amount: null, inclusive: false, jurisdiction_level: r.state ? 'state' : 'country', livemode: true, metadata: {}, rate_type: 'percentage', ...r }]))

  const customers = [], subscriptions = [], invoices = [], creditNotes = [], charges = [], refunds = [], disputes = [], next = []
  let serial = 0
  function customer(name, created, more = {}) {
    const n = customers.length + 1, place = more.place ?? 'ny'
    delete more.place
    const address = { ny: { city: 'Buffalo', country: 'US', line1: `${n} Elmwood Avenue`, line2: null, postal_code: '14222', state: 'NY' }, gb: { city: 'Leeds', country: 'GB', line1: `${n} Kirkgate`, line2: null, postal_code: 'LS1 6BY', state: null },
      tx: { city: 'Austin', country: 'US', line1: `${n} Guadalupe Street`, line2: 'Suite 4', postal_code: '78701', state: 'TX' }, de: { city: 'Köln', country: 'DE', line1: `Straße ${n}`, line2: null, postal_code: '50667', state: null } }[place]
    const row = { id: id('cus', n), object: 'customer', address, balance: 0, created, currency: 'usd', customer_account: null, default_source: null, delinquent: false, description: null, discount: null, email: `billing${n}@customer-${n}.example`,
      invoice_prefix: `TR${String(n).padStart(4, '0')}`, invoice_settings: { custom_fields: null, default_payment_method: id('pm', n), footer: null, rendering_options: null }, livemode: true, metadata: {}, name, next_invoice_sequence: 1, phone: null, preferred_locales: [], shipping: null, tax_exempt: 'none', test_clock: null, ...more }
    customers.push(row)
    return Object.assign(Object.create({ place }), row, { row })
  }

  /** One subscription and every invoice Stripe raised for it since HISTORY_FROM. */
  function subscribe(who, { price: priceId, quantity = 1, start, anchor = start, trialEnd = null, coupon = null, couponStart = start, collection = 'charge_automatically', tax = null, unpaid = 0, more = {}, stopped = null }) {
    const n = subscriptions.length + 1, plan = PRICES.find(row => row[0] === priceId), [, planKey, cents, months, , , nickname] = plan, sub = id('sub', n)
    const priceRow = prices.find(row => row.id === priceId), terms = coupon && COUPONS[coupon], rate = tax && taxRates[tax]
    const discountEnd = terms?.duration === 'repeating' ? cycle(couponStart, terms.duration_in_months, 1) : null
    const discount = coupon && { id: id('di', n), object: 'discount', checkout_session: null, customer: who.id, customer_account: null, end: discountEnd, invoice: null, invoice_item: null, promotion_code: null, source: { coupon, type: 'coupon' }, start: couponStart, subscription: sub, subscription_item: null }
    let index = 0
    while (cycle(anchor, months, index + 1) <= CAPTURED) index++
    const trialing = trialEnd && trialEnd > CAPTURED
    const periodStart = trialing ? start : cycle(anchor, months, index), periodEnd = trialing ? trialEnd : cycle(anchor, months, index + 1)
    const amounts = (from, subtotal = cents * quantity) => {
      const live = terms && from >= couponStart && (!discountEnd || from < discountEnd) || who.discount && !coupon
      const c = terms ?? COUPONS[who.discount?.source.coupon]
      const off = !live ? 0 : c.percent_off ? Math.round(subtotal * c.percent_off / 100) : Math.min(c.amount_off, subtotal)
      const taxCents = rate && who.tax_exempt === 'none' ? Math.round((subtotal - off) * rate.percentage / 100) : 0
      return { subtotal, off, taxCents, total: subtotal - off + taxCents }
    }
    const raise = (from, to, reason, { free = false, status = 'paid', due = null } = {}) => {
      const a = free ? { subtotal: 0, off: 0, taxCents: 0, total: 0 } : amounts(from), inv = id('in', ++serial), at = from + 3600, paid = status === 'paid', send = collection === 'send_invoice'
      const taxes = rate && !free ? [{ amount: a.taxCents, tax_behavior: 'exclusive', tax_rate_details: { tax_rate: rate.id }, taxability_reason: who.tax_exempt === 'none' ? 'not_available' : who.tax_exempt === 'reverse' ? 'reverse_charge' : 'customer_exempt', taxable_amount: who.tax_exempt === 'none' ? a.subtotal - a.off : 0, type: 'tax_rate_details' }] : []
      const discountId = a.off ? discount?.id ?? who.discount.id : null
      const pay = paid && a.total ? id('pi', serial) : null
      invoices.push({ id: inv, object: 'invoice', account_country: 'US', account_name: 'Tidewell Rota Inc.', account_tax_ids: null, amount_due: a.total, amount_overpaid: 0, amount_paid: paid ? a.total : 0, amount_paid_off_stripe: 0, amount_remaining: paid ? 0 : a.total, amount_shipping: 0, application: null,
        attempt_count: a.total ? paid ? 1 : send ? 0 : 3 : 0, attempted: !send || paid, auto_advance: !paid, automatic_tax: { disabled_reason: null, enabled: false, liability: null, provider: null, status: null }, automatically_finalizes_at: null, billing_reason: reason, collection_method: collection, created: from, currency: 'usd', custom_fields: who.invoice_settings.custom_fields,
        customer: who.id, customer_account: null, customer_address: who.address, customer_email: who.email, customer_name: who.name, customer_phone: null, customer_shipping: null, customer_tax_exempt: who.tax_exempt, customer_tax_ids: [], default_payment_method: null, default_source: null, default_tax_rates: rate ? [rate] : [], description: null, discounts: discountId ? [discountId] : [],
        due_date: send ? at + 30 * DAY : null, effective_at: at, ending_balance: 0, footer: null, from_invoice: null, hosted_invoice_url: `https://invoice.example/${inv}`, invoice_pdf: `https://invoice.example/${inv}/pdf`, issuer: { type: 'self' }, last_finalization_error: null, latest_revision: null,
        lines: list(`/v1/invoices/${inv}/lines`, [{ id: id('il', serial), object: 'line_item', amount: a.subtotal, currency: 'usd', description: free ? `Trial period for ${PLANS[planKey]}` : `${quantity} × ${PLANS[planKey]} (at $${(cents / 100).toFixed(2)} / ${months === 12 ? 'year' : 'month'})`, discount_amounts: discountId ? [{ amount: a.off, discount: discountId }] : [], discountable: true, discounts: [], invoice: inv, livemode: true, metadata: {},
          parent: { invoice_item_details: null, subscription_item_details: { invoice_item: null, proration: false, proration_details: { credited_items: null }, subscription: sub, subscription_item: id('si', n) }, type: 'subscription_item_details' }, period: { start: from, end: to }, pretax_credit_amounts: [], pricing: { price_details: { price: priceId, product: product(planKey) }, type: 'price_details', unit_amount_decimal: String(free ? 0 : cents) }, quantity, quantity_decimal: String(quantity), subscription: sub, subtotal: a.subtotal, taxes }]),
        livemode: true, metadata: {}, next_payment_attempt: paid || send ? null : CAPTURED + 2 * DAY, number: `${who.invoice_prefix}-${String(who.row.next_invoice_sequence++).padStart(4, '0')}`, on_behalf_of: null, parent: { quote_details: null, subscription_details: { metadata: {}, subscription: sub }, type: 'subscription_details' }, payment_settings: { default_mandate: null, payment_method_options: null, payment_method_types: null },
        payments: list('/v1/invoice_payments', pay ? [{ id: id('inpay', serial), object: 'invoice_payment', amount_paid: a.total, amount_requested: a.total, created: at, currency: 'usd', invoice: inv, is_default: true, livemode: true, payment: { payment_intent: pay, type: 'payment_intent' }, status: 'paid', status_transitions: { canceled_at: null, paid_at: at } }] : []),
        period_end: from, period_start: reason === 'subscription_create' ? from : from - 30 * DAY, post_payment_credit_notes_amount: 0, pre_payment_credit_notes_amount: 0, receipt_number: null, rendering: null, shipping_cost: null, shipping_details: null, starting_balance: 0, statement_descriptor: null, status, status_transitions: { finalized_at: at, marked_uncollectible_at: null, paid_at: paid ? at : null, voided_at: null },
        subtotal: a.subtotal, subtotal_excluding_tax: a.subtotal, test_clock: null, total: a.total, total_discount_amounts: discountId ? [{ amount: a.off, discount: discountId }] : [], total_excluding_tax: a.subtotal - a.off, total_pretax_credit_amounts: [], total_taxes: taxes, webhooks_delivered_at: at, ...(due ? { due_date: due } : {}) })
      if (pay) charges.push({ id: id('ch', serial), object: 'charge', amount: a.total, amount_captured: a.total, amount_refunded: 0, application: null, application_fee: null, application_fee_amount: null, balance_transaction: id('txn', serial), billing_details: { address: null, email: who.email, name: who.name, phone: null, tax_id: null }, calculated_statement_descriptor: 'TIDEWELL ROTA', captured: true, created: at, currency: 'usd', customer: who.id, description: 'Subscription update', disputed: false, failure_balance_transaction: null, failure_code: null, failure_message: null, fraud_details: {}, livemode: true, metadata: {}, on_behalf_of: null,
        outcome: null, paid: true, payment_intent: pay, payment_method: who.invoice_settings.default_payment_method, payment_method_details: null, receipt_email: who.email, receipt_number: null, receipt_url: `https://receipt.example/${inv}`, refunded: false, review: null, shipping: null, source_transfer: null, statement_descriptor: null, statement_descriptor_suffix: null, status: 'succeeded', transfer_data: null, transfer_group: null })
      return invoices.at(-1)
    }
    if (trialEnd && start >= HISTORY_FROM) raise(start, trialEnd, 'subscription_create', { free: true })
    if (!trialing) for (let i = 0; i <= index; i++) {
      const from = cycle(anchor, months, i)
      // A yearly bill still being served is captured however old it is.
      if (from < HISTORY_FROM && i !== index || stopped && from >= stopped) continue
      raise(from, cycle(anchor, months, i + 1), i || trialEnd ? 'subscription_cycle' : 'subscription_create', i === index && unpaid ? { status: 'open' } : {})
    }
    const canceling = more.cancel_at_period_end ? { cancel_at: periodEnd, canceled_at: CAPTURED - 9 * DAY, cancellation_details: { comment: null, feedback: 'unused', reason: 'cancellation_requested' } } : {}
    subscriptions.push({ id: sub, object: 'subscription', application: null, application_fee_percent: null, automatic_tax: { disabled_reason: null, enabled: false, liability: null }, billing_cycle_anchor: anchor, billing_cycle_anchor_config: null, billing_mode: { flexible: null, type: 'classic' }, billing_schedules: [], billing_thresholds: null, cancel_at: null, cancel_at_period_end: false, canceled_at: null, cancellation_details: { comment: null, feedback: null, reason: null },
      collection_method: collection, created: start, currency: 'usd', customer: who.id, customer_account: null, days_until_due: collection === 'send_invoice' ? 30 : null, default_payment_method: null, default_source: null, default_tax_rates: rate ? [rate] : [], description: null, discounts: discount && (!discountEnd || discountEnd > CAPTURED) ? [discount] : [], ended_at: null, invoice_settings: { account_tax_ids: null, issuer: { type: 'self' } },
      items: list(`/v1/subscription_items?subscription=${sub}`, [{ id: id('si', n), object: 'subscription_item', billing_thresholds: null, created: start, current_period_end: periodEnd, current_period_start: periodStart, discounts: [], metadata: {}, price: priceRow, quantity, subscription: sub, tax_rates: [] }]),
      latest_invoice: invoices.at(-1)?.id ?? null, livemode: true, metadata: {}, next_pending_invoice_item_invoice: null, on_behalf_of: null, pause_collection: null, payment_settings: { payment_method_options: null, payment_method_types: null, save_default_payment_method: 'off' }, pending_invoice_item_interval: null, pending_setup_intent: null, pending_update: null, schedule: null, start_date: start, status: trialing ? 'trialing' : unpaid && collection === 'charge_automatically' ? 'past_due' : 'active', test_clock: null, transfer_data: null,
      trial_end: trialEnd, trial_settings: { end_behavior: { missing_payment_method: 'cancel' } }, trial_start: trialEnd ? start : null, ...canceling, ...more, ...(stopped ? { status: 'canceled', ended_at: stopped, canceled_at: stopped, cancel_at: null } : {}) })
    // What Stripe itself would bill next, worked out here and never from Nectar.
    const row = subscriptions.at(-1)
    if (!stopped) next.push({ subscription: sub, customer: who.id, at: periodEnd, nickname, stops: row.cancel_at !== null || !!trialing && !who.invoice_settings.default_payment_method, paused: !!row.pause_collection, tax, ...amounts(periodEnd) })
    return row
  }

  // --- 220 billed customers ---------------------------------------------------
  const places = n => n % 9 === 0 ? 'gb' : n % 5 < 2 ? 'ny' : n % 5 === 4 ? 'de' : 'tx'
  for (let n = 0; n < count; n++) {
    const place = places(n), name = n < ACCENTED.length ? ACCENTED[n] : `${FIRST[n % 24]} ${SECOND[Math.floor(n / 24) % 10]}${n < 240 ? '' : ` ${Math.floor(n / 240) + 1}`}`
    const yearly = n % 5 === 3, old = n % 4 === 1, plan = ['solo', 'team', 'studio', 'team', 'solo', 'studio', 'solo', 'network'][n % 8]
    const priceId = PRICES.find(row => row[1] === plan && (row[3] === 12) === yearly && (yearly || !old || !row[5] || plan === 'network') && (yearly || old || row[5]))[0]
    const since = old ? 2022 + n % 3 : settled ? 2023 : 2025, day = 1 + below(28), hour = 5 + below(18)
    // Yearly customers sit midway through a year; monthly ones renew on every day of the month.
    const start = yearly ? unix(`${n % 2 ? 2025 : 2024}-${String(1 + (n * 5 + 11) % 12).padStart(2, '0')}-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:2${n % 10}:00Z`)
      : unix(`${since}-${String(1 + n % 10).padStart(2, '0')}-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:1${n % 10}:00Z`)
    const more = { place }
    if (n === 11 || n === 57) more.email = null
    if (n === 23) Object.assign(more, { name: null, description: 'Pebble Clinic (phone order)' })
    if (n === 31) more.name = null
    if (n === 40 || n === 90) Object.assign(more, { tax_exempt: 'exempt', metadata: { exemption: 'NY ST-119.1 on file' } })
    if (n === 45 || n === 99) Object.assign(more, { place: 'gb', tax_exempt: 'reverse', metadata: { vat: 'GB 999 9999 73' } })
    if ([12, 70, 130, 188].includes(n)) more.balance = { 12: -2500, 70: -12000, 130: -900, 188: -45000 }[n]
    if (n === 144) more.balance = 850
    if (n === 62 || n === 163) more.metadata = { reminders: 'asked us to stop emailing, 2026-08-14' }
    if (n === 77) more.metadata = { note: 'Invoice only after the 5th, ask for Marta' }
    if (n === 7 || n === 47) more.invoice_settings = { custom_fields: [{ name: 'PO number', value: `PO-77${n}` }], default_payment_method: null, footer: null, rendering_options: null }
    if (n === 28 || n === 118) more.discount = { id: `di_TrCus${n}`, object: 'discount', checkout_session: null, customer: id('cus', n + 1), customer_account: null, end: null, invoice: null, invoice_item: null, promotion_code: null, source: { coupon: 'CHARITY30', type: 'coupon' }, start, subscription: null, subscription_item: null }
    const who = customer(more.name === null ? null : name, start - 600, more), send = plan === 'network' || n === 47
    const sub = { price: priceId, quantity: plan === 'team' ? 3 + n % 14 : 1, start, collection: send ? 'send_invoice' : 'charge_automatically', tax: who.place === 'de' || who.place === 'tx' ? null : who.place, more: {} }
    if (old && !yearly && n % 3 === 1) sub.coupon = 'EARLY20'
    if (plan === 'studio' && n % 7 === 2) sub.coupon = 'STUDIO10'
    if (plan === 'solo' && !yearly && n % 13 === 4) sub.coupon = 'FRIEND15'
    // Signed up on the 29th, 30th or 31st; or just after midnight in New York on a summer day.
    if ([14, 34, 54, 74, 94].includes(n)) Object.assign(sub, { start: unix(`2026-01-${n % 3 === 0 ? 29 : n % 3 === 1 ? 30 : 31}T17:05:00Z`) })
    if (n === 16 || n === 56) sub.start = unix('2026-07-12T04:20:00Z')
    if ([24, 64, 104].includes(n)) Object.assign(sub, { coupon: 'AUTUMN50', start: unix('2025-09-17T16:00:00Z'), couponStart: unix(n === 64 ? '2026-10-17T16:00:00Z' : '2026-09-17T16:00:00Z') })
    if ([20, 60, 100].includes(n)) Object.assign(sub, { unpaid: 1 })
    if (n === 7 || n === 47) Object.assign(sub, { unpaid: 1, start: unix(n === 7 ? '2025-09-22T15:00:00Z' : '2026-01-24T15:00:00Z') })
    if ([18, 36, 72, 96, 126, 154].includes(n)) sub.more = { cancel_at_period_end: true }
    if (n === 80 || n === 140 || count <= 80 && n === 22 % count) sub.more = { pause_collection: { behavior: 'void', resumes_at: n === 80 ? unix('2026-12-01T15:00:00Z') : null } }
    if (n === 82) sub.more = { schedule: 'sub_sched_Tr00001' }
    subscribe(who, sub)
  }
  // Five trials end this week; two left no card.
  for (let n = 0; n < 5; n++) {
    const start = unix(`2026-10-${21 + n}T18:40:00Z`), who = customer(`Trial ${FIRST[n]} Studio`, start - 60, { place: n % 2 ? 'tx' : 'ny', ...(n > 2 ? { invoice_settings: { custom_fields: null, default_payment_method: null, footer: null, rendering_options: null } } : {}) })
    subscribe(who, { price: n % 2 ? 'price_TrTeam9' : 'price_TrStudio149', quantity: n % 2 ? 6 : 1, start, trialEnd: start + 14 * DAY, anchor: start + 14 * DAY, tax: n % 2 ? null : 'ny' })
  }
  // A small book has one bill with more lines than Stripe puts inside an invoice.
  if (count <= 80) {
    const busy = invoices.find(row => row.customer === id('cus', 3)), charge = charges.find(row => row.payment_intent === busy.payments.data[0].payment.payment_intent), [plan] = busy.lines.data
    for (let n = 1; n <= 12; n++) busy.lines.data.unshift({ ...plan, id: `${plan.id}x${n}`, amount: 100 * n, subtotal: 100 * n, description: `Text message pack ${n}`, discount_amounts: [], taxes: [], parent: { invoice_item_details: { invoice_item: `ii_Tr${n}`, proration: false, proration_details: null, subscription: plan.subscription }, subscription_item_details: null, type: 'invoice_item_details' }, pricing: { price_details: null, type: 'price_details', unit_amount_decimal: String(100 * n) }, period: { start: busy.created, end: busy.created }, quantity: 1, quantity_decimal: '1' })
    for (const field of ['subtotal', 'subtotal_excluding_tax', 'total', 'total_excluding_tax', 'amount_due', 'amount_paid']) busy[field] += 7800
    for (const paid of busy.payments.data) { paid.amount_paid += 7800; paid.amount_requested += 7800 }
    charge.amount += 7800; charge.amount_captured += 7800
  }
  // Old rows: stopped long ago, a lead who never bought, and the same café twice under one address.
  for (let n = 0; n < 6; n++) { const start = unix(`2023-0${n + 1}-09T15:00:00Z`); subscribe(customer(`Closed ${SECOND[n]}`, start, { place: 'tx' }), { price: 'price_TrSolo12', start, stopped: unix(`2024-0${n + 2}-09T15:00:00Z`) }) }
  customer('Willow Lead', unix('2026-05-02T15:00:00Z'), { currency: null })
  customer(ACCENTED[0], unix('2026-06-02T15:00:00Z'), { email: customers[0].email, currency: null, metadata: { note: 'duplicate of cus_Tr00001?' } })

  // One refund with its credit note, one open dispute with a reply due next week.
  const paidCharge = who => charges.filter(row => row.customer === who).at(-1)
  const refunded = paidCharge(id('cus', 6)), of = charge => invoices.find(row => row.payments.data[0]?.payment.payment_intent === charge.payment_intent)
  refunded.amount_refunded = 1000
  const refundedInvoice = of(refunded)
  refunds.push({ id: 're_Tr00001', object: 'refund', amount: 1000, balance_transaction: 'txn_TrRefund', charge: refunded.id, created: refunded.created + 2 * DAY, currency: 'usd', metadata: {}, payment_intent: refunded.payment_intent, reason: 'requested_by_customer', receipt_number: null, source_transfer_reversal: null, status: 'succeeded', transfer_reversal: null })
  refundedInvoice.post_payment_credit_notes_amount = 1000
  creditNotes.push({ id: 'cn_Tr00001', object: 'credit_note', amount: 1000, amount_shipping: 0, created: refunded.created + 2 * DAY, currency: 'usd', customer: refunded.customer, customer_account: null, customer_balance_transaction: null, discount_amount: 0, discount_amounts: [], effective_at: refunded.created + 2 * DAY, invoice: refundedInvoice.id, lines: list('/v1/credit_notes/cn_Tr00001/lines', []), livemode: true, memo: null, metadata: {}, number: `${refundedInvoice.number}-CN-01`, out_of_band_amount: null, pdf: 'https://invoice.example/cn', post_payment_amount: 1000, pre_payment_amount: 0, pretax_credit_amounts: [], reason: 'product_unsatisfactory', refunds: [{ amount_refunded: 1000, payment_record_refund: null, refund: 're_Tr00001', type: 'refund' }], shipping_cost: null, status: 'issued', subtotal: 1000, subtotal_excluding_tax: 1000, total: 1000, total_excluding_tax: 1000, total_taxes: [], type: 'post_payment', voided_at: null })
  const disputed = paidCharge(id('cus', 3))
  disputed.disputed = true
  disputes.push({ id: 'du_Tr00001', object: 'dispute', amount: disputed.amount, balance_transactions: [], charge: disputed.id, created: CAPTURED - 3 * DAY, currency: 'usd', enhanced_eligibility_types: [], evidence: { enhanced_evidence: {} }, evidence_details: { due_by: CAPTURED + 6 * DAY, enhanced_eligibility: {}, has_evidence: false, past_due: false, submission_count: 0, submission_method: 'manual' }, is_charge_refundable: false, livemode: true, metadata: {}, payment_intent: disputed.payment_intent, reason: 'product_not_received', status: 'needs_response' })

  // Stripe lists newest first; a customer saved between two pages appears on both.
  const newest = rows => [...rows].sort((a, b) => b.created - a.created || a.id.localeCompare(b.id))
  const people = newest(customers)
  const turn = Math.min(100, people.length)
  people.splice(turn, 0, structuredClone(people[turn - 1]))
  const files = { customers: list('/v1/customers', people), products: list('/v1/products', newest(products)), prices: list('/v1/prices', newest(prices)), coupons: list('/v1/coupons', coupons), subscriptions: list('/v1/subscriptions', newest(subscriptions)),
    invoices: list('/v1/invoices', newest(invoices)), credit_notes: list('/v1/credit_notes', creditNotes), payments: list('/v1/charges', newest(charges)), refunds: list('/v1/refunds', refunds), disputes: list('/v1/disputes', disputes) }
  return { files, next }
}

/** The capture manifest Nectar asks for, over the lists as they stand. */
export const manifest = (files, capturedAt = CAPTURED) => ({ source: 'stripe', captured_at: new Date(capturedAt * 1000).toISOString(), files: Object.fromEntries(Object.entries(files).map(([name, value]) => [name, { count: value.data.length, has_more: false }])) })

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const directory = process.argv[2] ?? 'tidewell-rota', { files } = stripeCompany()
  await mkdir(directory, { recursive: true })
  for (const [name, value] of Object.entries({ manifest: manifest(files), ...files })) await writeFile(`${directory}/${name}.json`, JSON.stringify(value))
  console.log(Object.entries(files).map(([name, value]) => `${name} ${value.data.length}`).join(', '))
}
