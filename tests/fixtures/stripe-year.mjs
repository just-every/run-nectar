// A small invented company's last year in Stripe Billing, October 2025 to the
// morning it moves, 5 October 2026: few enough customers to work out every
// month's revenue by hand. Shapes follow stripe-company.mjs, with the fields
// that decide revenue. Prices keep Stripe's default tax_behavior.
export const YEAR_ZONE = 'America/New_York'
export const YEAR_MOVE_DAY = '2026-10-05'
const CAPTURED = Date.parse(`${YEAR_MOVE_DAY}T14:00:00Z`) / 1000
const RATE = { id: 'txr_Yr', object: 'tax_rate', active: true, display_name: 'Sales tax', inclusive: false, percentage: 8 }

const unix = text => Date.parse(text.length === 10 ? `${text}T17:00:00Z` : text) / 1000
/** Stripe steps a cycle in UTC. */
function step(anchor, months) {
  const at = new Date(anchor * 1000)
  return at.setUTCMonth(at.getUTCMonth() + months) / 1000
}
const list = (name, data) => ({ object: 'list', url: `/v1/${name}`, has_more: false, data })

export function stripeYear() {
  const products = [{ id: 'prod_Yr', object: 'product', active: true, created: unix('2025-01-01'), name: 'Rota' }]
  const customers = [], prices = [], subscriptions = [], invoices = [], payments = [], refunds = [], credit_notes = []
  const coupons = [{ id: 'HALF3', object: 'coupon', name: 'Half price for three months', percent_off: 50, amount_off: null, currency: null, duration: 'repeating', duration_in_months: 3, valid: true }]

  /** One customer on one price: `quantity(from)`, `off(from)` in cents, `paused(from)`, and `extra(from)` for lines Stripe adds to a renewal. */
  function customer(key, { cents, months = 1, start, first = start, stop = null, tax = false, quantity = () => 1, off = () => 0, paused = () => false, extra = () => [] }) {
    const cus = `cus_Yr_${key}`, sub = `sub_Yr_${key}`, id = `price_Yr_${key}`, anchor = unix(first)
    customers.push({ id: cus, object: 'customer', address: { line1: '1 Main Street', city: 'Buffalo', state: 'NY', country: 'US' }, balance: 0, created: unix(start), currency: 'usd', email: `${key}@customer.example`, invoice_settings: { default_payment_method: `pm_${key}` }, metadata: {}, name: key, tax_exempt: 'none' })
    const price = { id, object: 'price', active: true, billing_scheme: 'per_unit', created: unix('2025-01-01'), currency: 'usd', metadata: {}, nickname: key, product: 'prod_Yr', recurring: { interval: months === 12 ? 'year' : 'month', interval_count: 1, meter: null, usage_type: 'licensed' }, tax_behavior: 'unspecified', type: 'recurring', unit_amount: cents, unit_amount_decimal: String(cents) }
    prices.push(price)
    const raise = (from, to, status, lines) => {
      const inv = `in_Yr_${key}_${invoices.length}`, sum = key => lines.reduce((total, line) => total + line[key], 0), taxed = tax && status !== 'free'
      const net = sum('amount') - sum('off'), taxCents = taxed ? Math.round(net * RATE.percentage / 100) : 0, total = net + taxCents, paid = status !== 'void'
      const taxes = amount => taxed ? [{ amount, tax_behavior: 'exclusive', tax_rate_details: { tax_rate: RATE.id }, taxable_amount: net, type: 'tax_rate_details' }] : []
      const charge = paid && total ? `ch_Yr_${inv}` : null
      invoices.push({ id: inv, object: 'invoice', amount_due: total, amount_paid: paid ? total : 0, amount_remaining: paid ? 0 : total, billing_reason: 'subscription_cycle', collection_method: 'charge_automatically', created: from, currency: 'usd', customer: cus, customer_name: key, due_date: null, number: `YR-${String(invoices.length + 1).padStart(4, '0')}`, parent: { subscription_details: { subscription: sub }, type: 'subscription_details' },
        lines: list(`invoices/${inv}/lines`, lines.map((line, index) => ({ id: `il_Yr_${inv}_${index}`, object: 'line_item', amount: line.amount, currency: 'usd', description: `${line.quantity} × Rota ${key}`, discount_amounts: line.off ? [{ amount: line.off, discount: `di_Yr_${key}` }] : [],
          parent: { subscription_item_details: { proration: !!line.proration, subscription: sub, subscription_item: `si_Yr_${key}` }, type: 'subscription_item_details' }, period: { start: line.start ?? from, end: line.end ?? to }, pricing: { price_details: { price: id, product: 'prod_Yr' }, type: 'price_details' }, quantity: line.quantity, subscription: sub, subtotal: line.amount, taxes: taxes(taxCents) }))),
        payments: list('invoice_payments', charge ? [{ id: `inpay_${inv}`, object: 'invoice_payment', amount_paid: total, invoice: inv, payment: { payment_intent: `pi_${inv}`, type: 'payment_intent' }, status: 'paid' }] : []),
        period_start: from, period_end: from, status: paid ? 'paid' : 'void', status_transitions: { finalized_at: from + 60, paid_at: paid ? from + 60 : null, voided_at: paid ? null : from + 60 }, subtotal: sum('amount'), total, total_discount_amounts: sum('off') ? [{ amount: sum('off'), discount: `di_Yr_${key}` }] : [], total_taxes: taxes(taxCents) })
      if (charge) payments.push({ id: charge, object: 'charge', amount: total, amount_refunded: 0, created: from + 60, currency: 'usd', customer: cus, paid: true, payment_intent: `pi_${inv}`, status: 'succeeded' })
      return invoices.at(-1)
    }
    if (first !== start) raise(unix(start), anchor, 'free', [{ amount: 0, off: 0, quantity: 1 }])
    let index = 0
    for (; step(anchor, months * index) <= CAPTURED && !(stop && step(anchor, months * index) >= unix(stop)); index++) {
      const from = step(anchor, months * index), to = step(anchor, months * (index + 1)), seats = quantity(from)
      raise(from, to, paused(from) ? 'void' : 'paid', [{ amount: cents * seats, off: off(from), quantity: seats }, ...extra(from)])
    }
    const renews = step(anchor, months * index), current = step(anchor, months * (index - 1))
    subscriptions.push({ id: sub, object: 'subscription', automatic_tax: { enabled: false }, billing_cycle_anchor: anchor, cancel_at: null, cancel_at_period_end: false, canceled_at: stop && unix(stop), collection_method: 'charge_automatically', created: unix(start), currency: 'usd', customer: cus, default_tax_rates: tax ? [RATE] : [], discounts: [], ended_at: stop && unix(stop),
      items: list('subscription_items', [{ id: `si_Yr_${key}`, object: 'subscription_item', created: unix(start), current_period_end: renews, current_period_start: current, discounts: [], price, quantity: quantity(current), subscription: sub, tax_rates: [] }]), latest_invoice: invoices.at(-1).id, metadata: {}, pause_collection: null, schedule: null, start_date: unix(start), status: stop ? 'canceled' : 'active', trial_end: first === start ? null : anchor, trial_start: first === start ? null : unix(start) })
  }
  const on = (from, day) => from === unix(day), since = day => from => from >= unix(day)

  customer('Alder', { cents: 10_000, start: '2025-10-01' })
  customer('Birch', { cents: 120_000, months: 12, start: '2026-02-01' })
  // Five seats; eight from 30 June, so 15 July also carries half a month's prorations.
  customer('Cedar', { cents: 900, start: '2025-10-15', quantity: from => since('2026-07-15')(from) ? 8 : 5,
    extra: from => on(from, '2026-07-15') ? [[-2_250, 5], [3_600, 8]].map(([amount, quantity]) => ({ amount, quantity, off: 0, proration: true, start: unix('2026-06-30'), end: from })) : [] })
  customer('Dune', { cents: 20_000, start: '2026-01-01', off: from => since('2026-04-01')(from) ? 0 : 10_000 })
  customer('Elm', { cents: 6_000, start: '2026-04-17', first: '2026-05-01' })
  customer('Fern', { cents: 30_000, start: '2025-10-01', tax: true })
  // Signed up at 23:30 in New York, in winter: Stripe renews an hour later, on the next date, all summer.
  customer('Grove', { cents: 8_000, start: '2026-02-20T04:30:00Z' })
  customer('Hazel', { cents: 5_000, start: '2025-10-01', paused: from => since('2026-03-01')(from) && !since('2026-06-01')(from) })
  customer('Iris', { cents: 4_000, start: '2025-10-01', stop: '2026-02-01' })

  // Fern is credited 100.00 and its 8.00 tax in July. Alder has 50.00 back in August with no credit note.
  const giveBack = (customer, billed, day, amount, credit) => {
    const invoice = invoices.find(row => row.customer === customer && on(row.created, billed)), charge = payments.find(row => row.payment_intent === `pi_${invoice.id}`)
    charge.amount_refunded = amount
    refunds.push({ id: `re_Yr_${refunds.length}`, object: 'refund', amount, charge: charge.id, created: unix(day), currency: 'usd', payment_intent: charge.payment_intent, reason: 'requested_by_customer', status: 'succeeded' })
    if (credit) credit_notes.push({ id: `cn_Yr_${credit_notes.length}`, object: 'credit_note', amount, created: unix(day), currency: 'usd', customer, invoice: invoice.id, lines: list('credit_notes/lines', []), number: `${invoice.number}-CN-01`, status: 'issued', subtotal: amount - credit, total: amount, total_taxes: [{ amount: credit, tax_behavior: 'exclusive', tax_rate_details: { tax_rate: RATE.id }, type: 'tax_rate_details' }], type: 'post_payment' })
  }
  giveBack('cus_Yr_Fern', '2026-07-01', '2026-07-20', 10_800, 800)
  giveBack('cus_Yr_Alder', '2026-08-01', '2026-08-12', 5_000, 0)

  return Object.fromEntries(Object.entries({ customers, products, prices, coupons, subscriptions, invoices, credit_notes, payments, refunds }).map(([name, data]) => [name, list(name, data)]))
}

/** The capture manifest Nectar asks for, over the lists as they stand. */
export const yearManifest = files => ({ source: 'stripe', captured_at: new Date(CAPTURED * 1000).toISOString(), files: Object.fromEntries(Object.entries(files).map(([name, value]) => [name, { count: value.data.length, has_more: false }])) })
