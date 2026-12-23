// Stripe, as a stand-in that keeps running: subscriptions renew, cards are
// charged and retried, trials end, coupons run out, the portal cancels, and the
// API answers. Field meanings: Stripe's published OpenAPI description
// (github.com/stripe/openapi, version 2026-09-30.endive). docs.stripe.com could
// not be read here, so the retry days (+3, +4, +3, then cancel) and "a pending
// proration is collected by a last invoice when the period ends" (that one is in
// the OpenAPI text of DELETE /v1/subscriptions) are this account's settings.
import { createHmac } from 'node:crypto'
import { COUPON, MOVE, PRICES, PRODUCTS, company, unix } from './company.mjs'

const DAY = 86400, HOUR = 3600, RETRY = [3, 4, 3]
const list = (url, data) => ({ object: 'list', url, has_more: false, data })
export const cycle = (anchor, months, index) => {
  const from = new Date(anchor * 1000), month = from.getUTCMonth() + months * index
  const last = new Date(Date.UTC(from.getUTCFullYear(), month + 1, 0)).getUTCDate()
  return Date.UTC(from.getUTCFullYear(), month, Math.min(from.getUTCDate(), last), from.getUTCHours(), from.getUTCMinutes(), from.getUTCSeconds()) / 1000
}
const RATE = { id: 'txr_FlGST', object: 'tax_rate', active: true, country: 'AU', created: unix('2024-02-20T00:00:00Z'), description: 'GST 10%', display_name: 'GST', effective_percentage: 10, flat_amount: null, inclusive: false, jurisdiction: 'Australia', jurisdiction_level: 'country', livemode: true, metadata: {}, percentage: 10, rate_type: 'percentage', state: null, tax_type: 'gst' }
export const ACCOUNT = 'acct_FlFernlight'

export function stripeSim({ onMail = () => {}, onEvent = () => {}, log = () => {} } = {}) {
  const book = company(), special = book.special
  let now = unix('2024-02-20T00:00:00Z'), serial = 0, eventSerial = 0, live = false
  const id = kind => `${kind}_Fl${String(++serial).padStart(6, '0')}`
  const customers = new Map(book.customers.map(row => [row.id, { ...row, balance: 0, next: 1, cards: [row.card] }])), subs = new Map()
  const invoices = [], charges = [], refunds = [], disputes = [], creditNotes = [], intents = new Map(), setups = new Map(), sessions = new Map(), ledger = [], events = [], hooks = [], keys = new Map(), apiLog = [], idempotent = new Map()
  const portal = { cancel: true, updateCard: true }
  const priceObject = priceId => { const p = PRICES[priceId]; return { id: priceId, object: 'price', active: p.active, billing_scheme: 'per_unit', created: unix(`${p.created}T00:00:00Z`), currency: p.currency, custom_unit_amount: null, livemode: true, lookup_key: null, metadata: {}, nickname: p.nickname, product: p.product, recurring: { interval: p.months === 12 ? 'year' : 'month', interval_count: 1, meter: null, trial_period_days: null, usage_type: 'licensed' }, tax_behavior: 'exclusive', tiers_mode: null, transform_quantity: null, type: 'recurring', unit_amount: p.cents, unit_amount_decimal: String(p.cents) } }
  const emit = (type, object) => { if (!live) return; const event = { id: `evt_Fl${String(++eventSerial).padStart(6, '0')}`, object: 'event', account: undefined, api_version: '2026-09-30.endive', created: now, data: { object }, livemode: true, pending_webhooks: 1, request: { id: null, idempotency_key: null }, type }; events.push(event); onEvent(event) }

  function charge(who, cents, currency, { card = who.card, source, metadata = {}, invoice = null, intentId = id('pi'), description }) {
    const declined = card ? card.declines : 'no_card', ok = !declined
    const row = { id: id('ch'), object: 'charge', amount: cents, amount_captured: ok ? cents : 0, amount_refunded: 0, balance_transaction: ok ? id('txn') : null, billing_details: { address: null, email: who.email, name: who.name, phone: null, tax_id: null }, captured: ok, created: now, currency, customer: who.id, description, disputed: false, failure_code: ok ? null : 'card_declined', failure_message: ok ? null : 'Your card was declined.', livemode: true, metadata, outcome: ok ? null : { network_status: 'declined_by_network', reason: declined, type: 'issuer_declined' }, paid: ok, payment_intent: intentId, payment_method: card?.id ?? null, payment_method_details: card ? { type: 'card', card: { brand: card.brand, last4: card.last4 } } : null, receipt_email: null, refunded: false, status: ok ? 'succeeded' : 'failed', transfer_data: null }
    charges.push(row)
    if (live) { ledger.push({ at: now, side: source, customer: who.name, customerId: who.id, cents, currency, ok, invoice, charge: row.id, metadata }); emit(ok ? 'charge.succeeded' : 'charge.failed', row) }
    return row
  }

  function lineObjects(sub, inv, parts) {
    return parts.map((part, n) => ({ id: `il_${inv.slice(3)}_${n}`, object: 'line_item', amount: part.cents, currency: sub.currency, description: part.description, discount_amounts: part.off ? [{ amount: part.off, discount: `di_${sub.id.slice(4)}` }] : [], discountable: !part.pending, discounts: [], invoice: inv, livemode: true, metadata: {},
      parent: part.pending ? { invoice_item_details: { invoice_item: part.pending, proration: true, proration_details: null, subscription: sub.id }, subscription_item_details: null, type: 'invoice_item_details' } : { invoice_item_details: null, subscription_item_details: { invoice_item: null, proration: false, proration_details: { credited_items: null }, subscription: sub.id, subscription_item: `si_${sub.id.slice(4)}` }, type: 'subscription_item_details' },
      period: part.period, pretax_credit_amounts: [], pricing: { price_details: { price: sub.price, product: PRICES[sub.price].product }, type: 'price_details', unit_amount_decimal: String(part.unit ?? PRICES[sub.price].cents) }, quantity: part.quantity, quantity_decimal: String(part.quantity), subscription: sub.id, subtotal: part.cents,
      taxes: part.taxes }))
  }
  /** What an invoice for this subscription would hold at `from`. `last` is the final invoice of an ended one: only what waits. */
  function amounts(sub, from, to, { last = false, free = false } = {}) {
    const p = PRICES[sub.price], who = customers.get(sub.customer), parts = []
    for (const item of sub.pending) parts.push({ cents: item.cents, description: item.description, pending: item.id, period: item.period, quantity: item.quantity, unit: item.unit })
    if (!last) { const cents = free ? 0 : p.cents * sub.quantity, off = !free && sub.coupon && from >= unix(sub.coupon.start) && from < unix(sub.coupon.end) ? Math.round(cents * COUPON.percent_off / 100) : 0
      parts.push({ cents, off, quantity: sub.quantity, unit: free ? 0 : p.cents, period: { start: from, end: to }, description: free ? `Trial period for ${PRODUCTS[p.product]}` : `${sub.quantity} × ${PRODUCTS[p.product]} (at ${p.currency === 'usd' ? '$' : 'A$'}${(p.cents / 100).toFixed(2)} / ${p.months === 12 ? 'year' : 'month'})` }) }
    const subtotal = parts.reduce((sum, part) => sum + part.cents, 0), off = parts.reduce((sum, part) => sum + (part.off ?? 0), 0)
    const taxable = subtotal - off, tax = sub.tax ? Math.round(taxable / 10) : 0
    let left = tax
    parts.forEach((part, n) => { const mine = n === parts.length - 1 ? left : Math.round((part.cents - (part.off ?? 0)) / 10); left -= mine; part.taxes = sub.tax && !free ? [{ amount: mine, tax_behavior: 'exclusive', tax_rate_details: { tax_rate: RATE.id }, taxability_reason: 'not_available', taxable_amount: part.cents - (part.off ?? 0), type: 'tax_rate_details' }] : [] })
    return { who, parts, subtotal, off, tax, total: taxable + tax }
  }
  function raise(sub, from, to, reason, options = {}) {
    const a = amounts(sub, from, to, options), { who } = a, inv = id('in'), at = from + HOUR, voided = !!sub.pause && from >= unix(sub.pause.since) && !options.last
    const start = who.balance, applied = a.total && !voided ? Math.max(-a.total, Math.min(who.balance, 0)) + Math.max(0, who.balance) : 0
    if (!voided && a.total) who.balance -= applied
    const due = voided ? a.total : a.total + applied, taxes = a.parts.flatMap(part => part.taxes).length ? [{ amount: a.tax, tax_behavior: 'exclusive', tax_rate_details: { tax_rate: RATE.id }, taxability_reason: 'not_available', taxable_amount: a.subtotal - a.off, type: 'tax_rate_details' }] : []
    const discounts = a.off ? [{ amount: a.off, discount: `di_${sub.id.slice(4)}` }] : []
    const row = { id: inv, object: 'invoice', account_country: 'AU', account_name: 'Fernlight Software Pty Ltd', amount_due: due, amount_overpaid: 0, amount_paid: 0, amount_paid_off_stripe: 0, amount_remaining: voided ? due : due, amount_shipping: 0, attempt_count: 0, attempted: false, auto_advance: true, automatic_tax: { disabled_reason: null, enabled: false, liability: null, provider: null, status: null }, billing_reason: reason, collection_method: 'charge_automatically', created: from, currency: sub.currency, custom_fields: null, customer: who.id, customer_address: who.address, customer_email: who.email, customer_name: who.name, customer_tax_exempt: 'none', customer_tax_ids: [], default_payment_method: null, default_source: null, default_tax_rates: sub.tax ? [RATE] : [], description: null, discounts: discounts.map(d => d.discount), due_date: null, effective_at: at, ending_balance: who.balance, footer: null, from_invoice: null,
      hosted_invoice_url: `https://invoice.example.com/${inv}`, invoice_pdf: `https://invoice.example.com/${inv}/pdf`, issuer: { type: 'self' }, lines: list(`/v1/invoices/${inv}/lines`, lineObjects(sub, inv, a.parts)), livemode: true, metadata: {}, next_payment_attempt: null, number: `FL${who.id.slice(6)}-${String(who.next++).padStart(4, '0')}`, on_behalf_of: null, parent: { quote_details: null, subscription_details: { metadata: {}, subscription: sub.id }, type: 'subscription_details' }, payment_settings: { default_mandate: null, payment_method_options: null, payment_method_types: null }, payments: list('/v1/invoice_payments', []), period_end: from, period_start: sub.periodStart ?? from, post_payment_credit_notes_amount: 0, pre_payment_credit_notes_amount: 0, receipt_number: null, starting_balance: start, statement_descriptor: null, status: 'open', status_transitions: { finalized_at: at, marked_uncollectible_at: null, paid_at: null, voided_at: null }, subtotal: a.subtotal, subtotal_excluding_tax: a.subtotal, test_clock: null, total: a.total, total_discount_amounts: discounts, total_excluding_tax: a.subtotal - a.off, total_pretax_credit_amounts: [], total_taxes: taxes, webhooks_delivered_at: at }
    invoices.push(row); sub.latest = inv; sub.pending = []
    if (voided) { row.status = 'void'; row.auto_advance = false; row.status_transitions.voided_at = at; return row }
    if (!due) { row.status = 'paid'; row.auto_advance = false; row.attempted = true; row.status_transitions.paid_at = at }
    else attempt(sub, row)
    if (live) emit('invoice.finalized', row)
    return row
  }
  function attempt(sub, row, declineAnyway = false) {
    const who = customers.get(sub.customer), was = who.card?.declines
    if (declineAnyway) who.card.declines = 'insufficient_funds'
    const paid = charge(who, row.amount_remaining, row.currency, { source: 'stripe-billing', invoice: row.id, description: 'Subscription update' })
    if (declineAnyway) who.card.declines = was
    row.attempt_count++; row.attempted = true
    if (paid.paid) {
      Object.assign(row, { status: 'paid', auto_advance: false, amount_paid: row.amount_remaining, amount_remaining: 0, next_payment_attempt: null }); row.status_transitions.paid_at = now
      row.payments.data.push({ id: id('inpay'), object: 'invoice_payment', amount_paid: row.amount_paid, amount_requested: row.amount_paid, created: now, currency: row.currency, invoice: row.id, is_default: true, livemode: true, payment: { payment_intent: paid.payment_intent, type: 'payment_intent' }, status: 'paid', status_transitions: { canceled_at: null, paid_at: now } })
      if (sub.status === 'past_due') sub.status = 'active'
      emit('invoice.paid', row)
    } else {
      const wait = RETRY[row.attempt_count - 1]
      row.next_payment_attempt = wait ? now + wait * DAY : null
      if (sub.status === 'active') sub.status = 'past_due'
      emit('invoice.payment_failed', row)
      if (live) onMail({ from: 'Stripe on behalf of Fernlight Software <failed-payments@stripe.example.com>', to: who.email, subject: `Your payment to Fernlight Software was unsuccessful`, text: `We could not charge your card ending ${who.card?.last4} for ${(row.amount_remaining / 100).toFixed(2)} ${row.currency.toUpperCase()} (invoice ${row.number}). ${wait ? 'We will try again in a few days.' : 'This was the last attempt and your subscription has been cancelled.'} Update your card in the customer portal.` })
      if (!wait) { row.auto_advance = false; Object.assign(sub, { status: 'canceled', endedAt: now, canceledAt: now, reason: 'payment_failed' }); emit('customer.subscription.deleted', subObject(sub)) }
    }
  }

  const subObject = sub => {
    const p = PRICES[sub.price], cancelAt = sub.cancel ? sub.periodEnd : null
    const discount = sub.coupon && now < unix(sub.coupon.end) ? [{ id: `di_${sub.id.slice(4)}`, object: 'discount', checkout_session: null, customer: sub.customer, end: unix(sub.coupon.end), invoice: null, invoice_item: null, promotion_code: null, source: { coupon: COUPON.id, type: 'coupon' }, start: unix(sub.coupon.start), subscription: sub.id, subscription_item: null }] : []
    return { id: sub.id, object: 'subscription', application: null, automatic_tax: { disabled_reason: null, enabled: false, liability: null }, billing_cycle_anchor: sub.anchor, billing_mode: { flexible: null, type: 'classic' }, billing_thresholds: null, cancel_at: sub.status === 'canceled' ? null : cancelAt, cancel_at_period_end: sub.cancel, canceled_at: sub.canceledAt ?? null, cancellation_details: { comment: sub.comment ?? null, feedback: null, reason: sub.reason ?? null }, collection_method: 'charge_automatically', created: sub.startAt, currency: sub.currency, customer: sub.customer, days_until_due: null, default_payment_method: null, default_source: null, default_tax_rates: sub.tax ? [RATE] : [], description: null, discounts: discount, ended_at: sub.endedAt ?? null, invoice_settings: { account_tax_ids: null, issuer: { type: 'self' } },
      items: list(`/v1/subscription_items?subscription=${sub.id}`, [{ id: `si_${sub.id.slice(4)}`, object: 'subscription_item', billing_thresholds: null, created: sub.startAt, current_period_end: sub.periodEnd, current_period_start: sub.periodStart, discounts: [], metadata: {}, price: priceObject(sub.price), quantity: sub.quantity, subscription: sub.id, tax_rates: [] }]),
      latest_invoice: sub.latest ?? null, livemode: true, metadata: {}, next_pending_invoice_item_invoice: null, on_behalf_of: null, pause_collection: sub.pause ? { behavior: sub.pause.behavior, resumes_at: null } : null, payment_settings: { payment_method_options: null, payment_method_types: null, save_default_payment_method: 'off' }, pending_invoice_item_interval: null, pending_setup_intent: null, pending_update: null, schedule: null, start_date: sub.startAt, status: sub.status, test_clock: null, transfer_data: null, trial_end: sub.trialEndAt ?? null, trial_settings: { end_behavior: { missing_payment_method: 'create_invoice' } }, trial_start: sub.trialEndAt ? sub.startAt : null }
  }
  const cardObject = (who, card) => ({ id: card.id, object: 'payment_method', allow_redisplay: 'always', billing_details: { address: null, email: who.email, name: who.name, phone: null, tax_id: null }, card: { brand: card.brand, last4: card.last4, exp_month: card.exp_month, exp_year: card.exp_year, funding: 'credit', country: 'AU', checks: null, wallet: null, fingerprint: `fp_${card.id}` }, created: who.created, customer: who.id, livemode: true, metadata: {}, type: 'card' })
  const customerObject = (who, expand = []) => ({ id: who.id, object: 'customer', address: who.address, balance: who.balance, created: who.created, currency: who.currency, default_source: null, delinquent: invoices.some(row => row.customer === who.id && row.status === 'open'), description: null, discount: null, email: who.email, invoice_prefix: `FL${who.id.slice(6)}`, invoice_settings: { custom_fields: null, default_payment_method: who.card ? expand.some(path => path.endsWith('invoice_settings.default_payment_method')) ? cardObject(who, who.card) : who.card.id : null, footer: null, rendering_options: null }, livemode: true, metadata: who.metadata, name: who.name, next_invoice_sequence: who.next, phone: null, preferred_locales: [], shipping: null, tax_exempt: 'none', test_clock: null })

  // Start every subscription on its day and run Stripe to the move.
  const waiting = book.subs.map(row => ({ ...row, startAt: unix(row.start) })).sort((a, b) => a.startAt - b.startAt)
  for (const who of customers.values()) who.created = Math.min(...waiting.filter(row => row.customer === who.id).map(row => row.startAt)) - 600
  function begin(row) {
    const trialEndAt = row.trialEnd ? unix(row.trialEnd) : null, cancelLater = row.cancel, quantity = row.billedQuantity ?? row.quantity
    const sub = { ...row, quantity, cancel: false, currency: PRICES[row.price].currency, trialEndAt, anchor: trialEndAt ?? row.startAt, index: 0, periodStart: row.startAt, periodEnd: trialEndAt ?? cycle(row.startAt, PRICES[row.price].months, 1), status: trialEndAt ? 'trialing' : 'active', pending: [], cancelLater, later: row.billedQuantity ? row.quantity : null }
    subs.set(sub.id, sub)
    raise(sub, row.startAt, sub.periodEnd, 'subscription_create', { free: !!trialEndAt })
  }
  function renew(sub) {
    if (sub.cancel) { if (sub.pending.length) raise(sub, sub.periodEnd, sub.periodEnd, 'subscription_cycle', { last: true }); Object.assign(sub, { status: 'canceled', endedAt: sub.periodEnd }); emit('customer.subscription.deleted', subObject(sub)); return }
    const months = PRICES[sub.price].months
    if (sub.status === 'trialing') { sub.status = 'active'; sub.index = 0 } else sub.index++
    const from = cycle(sub.anchor, months, sub.index), to = cycle(sub.anchor, months, sub.index + 1)
    raise(sub, from, to, 'subscription_cycle')
    Object.assign(sub, { periodStart: from, periodEnd: to })
    emit('customer.subscription.updated', subObject(sub))
  }
  function setQuantity(subId, quantity, at = now) {
    const sub = subs.get(subId), p = PRICES[sub.price], share = (sub.periodEnd - at) / (sub.periodEnd - sub.periodStart), left = Math.round(p.cents * sub.quantity * share), more = Math.round(p.cents * quantity * share), day = new Date(at * 1000).toISOString().slice(0, 10)
    sub.pending.push({ id: id('ii'), cents: -left, quantity: sub.quantity, description: `Unused time on ${sub.quantity} × ${PRODUCTS[p.product]} after ${day}`, period: { start: at, end: sub.periodEnd } }, { id: id('ii'), cents: more, quantity, description: `Remaining time on ${quantity} × ${PRODUCTS[p.product]} after ${day}`, period: { start: at, end: sub.periodEnd } })
    sub.quantity = quantity
  }
  /** Runs Stripe up to a moment, one thing after another. */
  function advance(until) {
    const to = Math.floor(until)
    for (;;) {
      const next = []
      if (waiting.length) next.push([waiting[0].startAt, () => begin(waiting.shift())])
      for (const sub of subs.values()) {
        if (sub.status === 'canceled') continue
        next.push([sub.periodEnd, () => renew(sub)])
        const open = invoices.find(row => row.id === sub.latest && row.status === 'open' && row.next_payment_attempt)
        if (open) next.push([open.next_payment_attempt, () => attempt(sub, open)])
      }
      next.sort((a, b) => a[0] - b[0])
      if (!next.length || next[0][0] > to) break
      now = Math.max(now, next[0][0]); next[0][1]()
    }
    now = Math.max(now, to)
  }
  const failing = subs => [...subs.values()].find(row => row.failedTwice)
  advance(unix('2027-01-10T02:59:59Z'))
  for (const sub of subs.values()) { if (sub.later) setQuantity(sub.id, sub.later, unix('2027-01-10T03:00:00Z')); if (sub.cancelLater) Object.assign(sub, { cancel: true, canceledAt: unix('2027-01-05T01:00:00Z'), reason: 'cancellation_requested' }) }
  customers.get(failing(subs).customer).card.declines = 'insufficient_funds'
  for (const row of book.customers) customers.get(row.id).balance = row.balance // given on 10 January, after the last bill
  advance(unix(MOVE)); live = true
  const openingCharges = charges.length, openingInvoices = invoices.length

  // ---- The API ----------------------------------------------------------------
  const problem = (status, error) => Response.json({ error: { type: 'invalid_request_error', ...error } }, { status })
  const nested = (row, field) => ({ ...row, [field]: { ...row[field], data: row[field].data.slice(0, 10), has_more: row[field].data.length > 10 } })
  const rows = {
    customers: () => [...customers.values()].map(row => customerObject(row)), products: () => Object.entries(PRODUCTS).map(([key, name]) => ({ id: key, object: 'product', active: true, created: unix('2024-02-20T00:00:00Z'), default_price: null, description: null, images: [], livemode: true, marketing_features: [], metadata: {}, name, tax_code: null, type: 'service', unit_label: key === 'prod_FlTeam' ? 'seat' : null, updated: unix('2024-02-20T00:00:00Z') })),
    prices: () => Object.keys(PRICES).map(priceObject), coupons: () => [{ amount_off: null, created: unix('2026-07-01T00:00:00Z'), currency: null, livemode: true, max_redemptions: null, metadata: {}, object: 'coupon', redeem_by: null, times_redeemed: 1, valid: true, ...COUPON }], 'billing/meters': () => [],
    subscriptions: () => [...subs.values()].map(subObject), invoices: () => invoices, credit_notes: () => creditNotes, charges: () => charges, refunds: () => refunds, disputes: () => disputes, tax_rates: () => [RATE], payment_intents: () => [...intents.values()],
    invoiceitems: () => [...subs.values()].flatMap(sub => sub.pending.map(item => ({ id: item.id, object: 'invoiceitem', amount: item.cents, currency: sub.currency, customer: sub.customer, date: item.period.start, description: item.description, invoice: null, livemode: true, parent: { subscription_details: { subscription: sub.id } }, period: item.period, proration: true, quantity: item.quantity }))),
  }
  const permission = { customers: 'customers', products: 'products', prices: 'prices', coupons: 'coupons', 'billing/meters': 'meters', subscriptions: 'subscriptions', subscription_items: 'subscriptions', invoices: 'invoices', invoice_payments: 'invoices', invoiceitems: 'invoices', credit_notes: 'credit_notes', charges: 'charges', refunds: 'charges', disputes: 'disputes', payment_intents: 'payments', payment_methods: 'payments', tax_rates: 'tax_rates' }
  function page(url, found, query) {
    const limit = Number(query.get('limit') ?? 10), after = query.get('starting_after')
    if (!(limit >= 1 && limit <= 100)) return problem(400, { message: 'Invalid integer: limit', param: 'limit' })
    const from = after ? found.findIndex(row => row.id === after) + 1 : 0
    if (after && !from) return problem(400, { code: 'resource_missing', message: `No such object: '${after}'`, param: 'starting_after' })
    return Response.json({ object: 'list', url, has_more: from + limit < found.length, data: found.slice(from, from + limit) })
  }
  function preview(subId, old) {
    const sub = subs.get(subId)
    if (!sub) return problem(404, { code: 'resource_missing', message: `No such subscription: '${subId}'`, param: 'subscription' })
    if (sub.status === 'canceled' || sub.cancel && !sub.pending.length) return problem(404, { code: 'invoice_upcoming_none', message: 'No upcoming invoices for customer', param: null })
    const from = sub.periodEnd, p = PRICES[sub.price], to = sub.trialEndAt === from ? cycle(from, p.months, 1) : cycle(sub.anchor, p.months, sub.index + 2), a = amounts(sub, from, to, { last: sub.cancel })
    const taxes = sub.tax ? [{ amount: a.tax, tax_behavior: 'exclusive', taxability_reason: 'not_available', taxable_amount: a.subtotal - a.off, type: 'tax_rate_details' }] : []
    const lines = lineObjects(sub, 'in_preview', a.parts).map((line, n) => old ? { ...line, type: a.parts[n].pending ? 'invoiceitem' : 'subscription', proration: !!a.parts[n].pending, price: priceObject(sub.price) } : line)
    return Response.json({ object: 'invoice', ...(old ? { tax: sub.tax ? a.tax : null, total_tax_amounts: taxes } : { id: `upcoming_in_${sub.id}`, total_taxes: taxes }), currency: sub.currency, customer: sub.customer, billing_reason: 'upcoming', status: 'draft', created: from, period_start: sub.periodStart, period_end: from, livemode: true, starting_balance: a.who.balance, amount_due: Math.max(0, a.total + a.who.balance), subtotal: a.subtotal, total: a.total, total_discount_amounts: a.off ? [{ amount: a.off, discount: `di_${sub.id.slice(4)}` }] : [], lines: list('/v1/invoices/upcoming/lines', lines) })
  }
  const objectForm = body => { const out = {}; for (const [key, value] of body) { const path = key.replace(/\]/g, '').split('['); let at = out; for (const part of path.slice(0, -1)) at = at[part] ??= {}; at[path.at(-1)] = value } return out }
  const intentObject = intent => ({ ...intent, latest_charge: intent.latest_charge })
  const extra = { answer: null } // more endpoints, set by the rig

  async function answer(request) {
    const url = new URL(request.url), query = url.searchParams, path = url.pathname.replace(/^\/v1\//, ''), [resource, itemId, inner] = path.startsWith('billing/meters') ? ['billing/meters'] : path.split('/')
    const text = request.method === 'POST' ? await request.text() : '', form = new URLSearchParams(text), authorization = request.headers.get('authorization') ?? ''
    const secret = authorization.startsWith('Basic ') ? atob(authorization.slice(6)).split(':')[0] : authorization.replace(/^Bearer /, ''), key = keys.get(secret)
    apiLog.push({ at: now, who: key?.name ?? '?', call: `${request.method} /v1/${path}`, ...(text ? { body: Object.fromEntries(form) } : {}) })
    if (!key) return problem(401, { message: `Invalid API Key provided: ${secret.slice(0, 8)}****` })
    const needs = permission[resource], write = request.method !== 'GET' && path !== 'invoices/create_preview'
    if (key.scopes && !(key.scopes[needs] === 'write' || key.scopes[needs] === 'read' && !write)) return problem(403, { message: `The provided key '${secret.slice(0, 8)}*****${secret.slice(-4)}' does not have the required permissions for this endpoint. Having the 'rak_${needs ?? resource}_${write ? 'write' : 'read'}' permission would allow this request to continue.` })
    const idem = request.headers.get('idempotency-key')
    if (idem && idempotent.has(idem)) return Response.json(idempotent.get(idem).body, { status: idempotent.get(idem).status })
    const done = (body, status = 200) => { if (idem) idempotent.set(idem, { body: structuredClone(body), status }); return Response.json(body, { status }) }
    const more = await extra.answer?.({ request, path, resource, itemId, inner, query, form, done, problem, page })
    if (more) return more
    const old = (request.headers.get('stripe-version') ?? '9') < '2025-03-31'
    if (path === 'account') return Response.json({ id: ACCOUNT, object: 'account', business_profile: { name: 'Fernlight Software' }, charges_enabled: true, payouts_enabled: true, country: 'AU', default_currency: 'aud', livemode: true })
    if (path === 'balance') return Response.json({ object: 'balance', livemode: true, available: [{ amount: 0, currency: 'aud' }], pending: [{ amount: 0, currency: 'aud' }] })
    if (path === 'invoices/create_preview') return key.scopes && key.scopes.invoices !== 'write' ? problem(403, { message: `The provided key does not have the required permissions for this endpoint. Having the 'rak_invoice_write' permission would allow this request to continue.` }) : preview(form.get('subscription'), false)
    if (path === 'invoices/upcoming') return preview(query.get('subscription'), true)
    if (resource === 'subscription_items') return page(`/v1/${path}`, subObject(subs.get(query.get('subscription'))).items.data, query)
    if (resource === 'invoice_payments') return page(`/v1/${path}`, invoices.filter(row => !query.has('invoice') || row.id === query.get('invoice')).flatMap(row => row.payments.data), query)
    if (resource === 'payment_methods') {
      if (!itemId) { const who = customers.get(query.get('customer')); return page('/v1/payment_methods', who?.cards.map(card => cardObject(who, card)) ?? [], query) }
      const who = [...customers.values()].find(row => row.cards.some(card => card.id === itemId))
      return who ? Response.json(cardObject(who, who.cards.find(card => card.id === itemId))) : problem(404, { code: 'resource_missing', message: `No such PaymentMethod: '${itemId}'` })
    }
    if (resource === 'payment_intents') {
      if (itemId === 'search') { const wanted = [...(query.get('query') ?? '').matchAll(/metadata\[["']([^"']+)["']\]:["']([^"']+)["']/g)]; return Response.json({ object: 'search_result', url: '/v1/payment_intents/search', has_more: false, next_page: null, data: [...intents.values()].filter(row => wanted.every(([, name, value]) => row.metadata[name] === value)) }) }
      if (itemId) return intents.has(itemId) ? Response.json(intentObject(intents.get(itemId))) : problem(404, { code: 'resource_missing', message: `No such payment_intent: '${itemId}'` })
      if (write) {
        const wish = objectForm(form), who = customers.get(wish.customer), card = who?.cards.find(row => row.id === wish.payment_method)
        if (!who || !card) return problem(400, { code: 'resource_missing', message: `No such payment method or customer` })
        const intentId = id('pi'), took = charge(who, Number(wish.amount), wish.currency, { card, source: 'nectar', metadata: wish.metadata ?? {}, intentId, description: wish.description ?? null })
        const intent = { id: intentId, object: 'payment_intent', amount: Number(wish.amount), amount_capturable: 0, amount_received: took.paid ? Number(wish.amount) : 0, cancellation_reason: null, capture_method: 'automatic', confirmation_method: 'automatic', created: now, currency: wish.currency, customer: who.id, description: wish.description ?? null, last_payment_error: null, latest_charge: took.id, livemode: true, metadata: wish.metadata ?? {}, next_action: null, payment_method: card.id, payment_method_types: ['card'], receipt_email: null, setup_future_usage: null, status: took.paid ? 'succeeded' : 'requires_payment_method' }
        intents.set(intentId, intent)
        if (took.paid) { emit('payment_intent.succeeded', intent); return done(intent) }
        intent.last_payment_error = { type: 'card_error', code: 'card_declined', decline_code: card.declines, message: 'Your card was declined.' }
        emit('payment_intent.payment_failed', intent)
        return done({ error: { type: 'card_error', code: 'card_declined', decline_code: card.declines, message: 'Your card was declined.', charge: took.id, payment_intent: intent } }, 402)
      }
    }
    if (resource === 'refunds' && write) { const wish = objectForm(form); try { return done(refund(wish.charge ?? charges.find(row => row.payment_intent === wish.payment_intent)?.id, wish.amount ? Number(wish.amount) : null, 'api', wish.metadata)) } catch (error) { return problem(400, { message: error.message }) } }
    if (resource === 'subscriptions' && write && itemId) {
      const sub = subs.get(itemId), wish = objectForm(form)
      if (!sub) return problem(404, { code: 'resource_missing', message: `No such subscription: '${itemId}'` })
      if (sub.status === 'canceled') return problem(400, { message: 'A canceled subscription can only update its cancellation_details.' })
      if (request.method === 'DELETE') { Object.assign(sub, { status: 'canceled', endedAt: now, canceledAt: now, reason: 'cancellation_requested' }); emit('customer.subscription.deleted', subObject(sub)) }
      if (wish.cancel_at_period_end !== undefined) setCancel(itemId, wish.cancel_at_period_end === 'true')
      return done(subObject(sub))
    }
    if (resource === 'customers' && write && itemId && objectForm(form).balance !== undefined) { customers.get(itemId).balance = Number(objectForm(form).balance); return done(customerObject(customers.get(itemId))) }
    if (write) return problem(400, { message: `This stand-in does not know ${request.method} /v1/${path}` })
    if (!rows[resource]) return problem(404, { message: `Unrecognized request URL (${request.method}: /v1/${path}).` })
    const expand = query.getAll('expand[]').concat([...query.entries()].filter(([name]) => /^expand\[\d+\]$/.test(name)).map(([, value]) => value))
    const show = row => {
      if (resource === 'customers') return customerObject(customers.get(row.id), expand)
      if (resource === 'subscriptions') { const seen = structuredClone(row); if (!expand.some(name => name.includes('discounts'))) seen.discounts = seen.discounts.map(d => d.id); else if (expand.some(name => name.includes('source.coupon'))) for (const d of seen.discounts) d.source.coupon = rows.coupons()[0]; return seen }
      if (resource === 'invoices') { const seen = nested(row, 'lines'); if (expand.some(name => name.endsWith('payments'))) return nested(seen, 'payments'); const { payments: _, ...rest } = seen; return rest }
      if (resource === 'payment_intents' && expand.includes('latest_charge')) return { ...row, latest_charge: charges.find(one => one.id === row.latest_charge) }
      return row
    }
    if (itemId) { const row = rows[resource]().find(row => row.id === itemId); return row ? inner === 'lines' ? page(`/v1/${path}`, row.lines.data, query) : Response.json(show(row)) : problem(404, { code: 'resource_missing', message: `No such ${resource.slice(0, -1)}: '${itemId}'` }) }
    let found = rows[resource]().toSorted((a, b) => (b.created ?? 0) - (a.created ?? 0) || a.id.localeCompare(b.id))
    for (const field of ['customer', 'payment_intent', 'charge', 'subscription']) if (query.has(field)) found = found.filter(row => (field === 'subscription' ? row.parent?.subscription_details?.subscription : row[field]) === query.get(field))
    if (query.has('created[gte]')) found = found.filter(row => row.created >= Number(query.get('created[gte]')))
    if (query.has('created[lte]')) found = found.filter(row => row.created <= Number(query.get('created[lte]')))
    if (query.has('created[lt]')) found = found.filter(row => row.created < Number(query.get('created[lt]')))
    if (resource === 'subscriptions' && query.get('status') !== 'all') found = found.filter(row => query.has('status') ? row.status === query.get('status') : row.status !== 'canceled')
    if (resource === 'prices') found = found.filter(row => String(row.active) === (query.get('active') ?? 'true'))
    if (resource === 'invoices' && query.has('status')) found = found.filter(row => row.status === query.get('status'))
    const limited = page(`/v1/${path}`, found, query)
    if (limited.status !== 200) return limited
    const body = await limited.json(); body.data = body.data.map(show)
    return Response.json(body)
  }

  // ---- What people do in the Dashboard and on the portal -------------------------
  function setCancel(subId, on, comment = null) { const sub = subs.get(subId); if (!sub || sub.status === 'canceled') throw new Error(`${subId} has already ended`); Object.assign(sub, { cancel: on, canceledAt: on ? now : null, reason: on ? 'cancellation_requested' : null, comment }); emit('customer.subscription.updated', subObject(sub)); return subObject(sub) }
  function refund(chargeId, cents, by, metadata = {}) {
    const row = charges.find(one => one.id === chargeId)
    if (!row?.paid) throw new Error('No such paid charge'); const amount = cents ?? row.amount - row.amount_refunded
    if (amount <= 0 || amount > row.amount - row.amount_refunded) throw new Error('Refund amount is greater than what is left of the charge')
    const made = { id: id('re'), object: 'refund', amount, balance_transaction: id('txn'), charge: row.id, created: now, currency: row.currency, metadata, payment_intent: row.payment_intent, reason: 'requested_by_customer', receipt_number: null, status: 'succeeded' }
    refunds.push(made); row.amount_refunded += amount; row.refunded = row.amount_refunded === row.amount
    if (live) ledger.push({ at: now, side: `refund-${by}`, customer: customers.get(row.customer).name, customerId: row.customer, cents: -amount, currency: row.currency, ok: true, charge: row.id })
    emit('refund.created', made); emit('charge.refunded', row); return made
  }
  function dispute(chargeId, reason) {
    const row = charges.find(one => one.id === chargeId); row.disputed = true
    const made = { id: id('du'), object: 'dispute', amount: row.amount, balance_transactions: [], charge: row.id, created: now, currency: row.currency, evidence: {}, evidence_details: { due_by: now + 14 * DAY, has_evidence: false, past_due: false, submission_count: 0 }, is_charge_refundable: false, livemode: true, metadata: {}, payment_intent: row.payment_intent, reason, status: 'needs_response' }
    disputes.push(made); ledger.push({ at: now, side: 'dispute', customer: customers.get(row.customer).name, customerId: row.customer, cents: -row.amount, currency: row.currency, ok: true, charge: row.id }); emit('charge.dispute.created', made); return made
  }
  function newCard(customerId, last4) { const who = customers.get(customerId), card = { ...(who.card ?? { brand: 'visa', exp_month: 5, exp_year: 2031 }), id: id('pm'), last4, declines: null }; who.card = card; who.cards.push(card); emit('payment_method.attached', cardObject(who, card)); emit('customer.updated', customerObject(who)); return card }
  /** The customer pays an open invoice on Stripe's own page, with the card typed there. */
  function payInvoice(invoiceId, last4) { const row = invoices.find(one => one.id === invoiceId); if (row?.status !== 'open') throw new Error('This invoice is not open any more.'); newCard(row.customer, last4); attempt([...subs.values()].find(sub => sub.id === row.parent.subscription_details.subscription), row); return row }
  function newCustomer({ name = null, email = null, metadata = {}, currency = null }) { const who = { id: id('cus'), name, email, currency, balance: 0, metadata, address: null, card: null, cards: [], created: now, next: 1 }; customers.set(who.id, who); emit('customer.created', customerObject(who)); return who }
  const signature = (body, secret, at) => `t=${at},v1=${createHmac('sha256', secret).update(`${at}.${body}`).digest('hex')}`
  return { advance, answer, extra, customers, subs, invoices, charges, refunds, disputes, intents, setups, sessions, ledger, events, hooks, keys, apiLog, portal, special, charge, setCancel, setQuantity, refund, dispute, newCard, payInvoice, newCustomer, subObject, customerObject, cardObject, preview, amounts, emit, signature, id, get now() { return now }, opening: { charges: openingCharges, invoices: openingInvoices } }
}
