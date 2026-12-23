// Stripe at the network edge, for a company from stripe-company.mjs: answers
// the read requests of a restricted key the way the published API describes
// them (version 2026-12-16.endive in https://github.com/stripe/openapi).
//   - lists come newest first, ten at a time unless asked, never over 100
//   - lists inside an object stop at ten and say has_more
//   - discounts, payments and applies_to appear only when expanded
//   - a list of subscriptions leaves canceled ones out unless status=all
//   - a list of prices holds the active ones, and the archived ones only on active=false
//   - a deleted plan or coupon is in no list, and stays inside the subscriptions that use it
//   - some requests are turned away with 429 and must be asked again
const PERMISSIONS = { customers: 'rak_customer_read', products: 'rak_product_read', prices: 'rak_plan_read', coupons: 'rak_coupon_read', 'billing/meters': 'rak_billing_meter_read', subscriptions: 'rak_subscription_read', subscription_items: 'rak_subscription_read',
  invoices: 'rak_invoice_read', invoice_payments: 'rak_invoice_read', credit_notes: 'rak_credit_note_read', charges: 'rak_charge_read', refunds: 'rak_charge_read', disputes: 'rak_dispute_read' }
const NESTED = 10
const idOf = value => typeof value === 'string' ? value : value?.id
const problem = (status, error) => Response.json({ error: { type: 'invalid_request_error', ...error } }, { status })

/** `without` are permissions the key lacks; `previewNeedsWrite` refuses a read-only key the POST preview; `waiting` are items a subscription's next bill will add; `deleted` are ids of plans and coupons no list holds any more. */
export function stripeAccount({ files, next }, { key, without = [], previewNeedsWrite = false, busyEvery = 25, waiting: owed = {}, deleted = [] }) {
  // One row for each id: the fixture's own lists hold one twice, as a hand-made capture can.
  const rows = name => [...new Map((files[name]?.data ?? []).map(row => [row.id, row])).values()]
  const lists = { customers: rows('customers'), products: rows('products'), prices: rows('prices'), coupons: rows('coupons'), 'billing/meters': rows('meters'), subscriptions: rows('subscriptions'), invoices: rows('invoices'), credit_notes: rows('credit_notes'), charges: rows('payments'), refunds: rows('refunds'), disputes: rows('disputes') }
  const asked = []
  let count = 0

  const cut = (list, url) => list && ({ ...list, url, data: list.data.slice(0, NESTED), has_more: list.data.length > NESTED })
  function shown(name, row, expand) {
    const seen = structuredClone(row)
    if ('livemode' in seen) seen.livemode = false
    if (name === 'coupons' && !expand.includes('data.applies_to')) delete seen.applies_to
    if (name === 'subscriptions') { seen.items = cut(seen.items, seen.items.url); if (!expand.some(path => path.startsWith('data.discounts'))) seen.discounts = seen.discounts.map(idOf)
      // The coupon's own expandable field, the products it is limited to, stays out at this depth.
      else if (expand.includes('data.discounts.source.coupon')) for (const discount of seen.discounts) { const { applies_to: _, ...coupon } = lists.coupons.find(row => row.id === discount.source.coupon); discount.source.coupon = { ...coupon, livemode: false } } }
    if (name === 'invoices') { seen.lines = cut(seen.lines, seen.lines.url); if (expand.includes('data.payments')) seen.payments = cut(seen.payments, seen.payments.url); else delete seen.payments }
    if (name === 'credit_notes') seen.lines = cut(seen.lines, seen.lines.url)
    return seen
  }
  function page(url, found, query, show = row => row) {
    const limit = Number(query.get('limit') ?? 10), after = query.get('starting_after')
    if (!(limit >= 1 && limit <= 100)) return problem(400, { message: 'Invalid integer: limit', param: 'limit' })
    const from = after ? found.findIndex(row => row.id === after) + 1 : 0
    if (after && !from) return problem(400, { code: 'resource_missing', message: `No such object: '${after}'`, param: 'starting_after' })
    return Response.json({ object: 'list', url, has_more: from + limit < found.length, data: found.slice(from, from + limit).map(show) })
  }

  /** What Stripe bills next, in the shape of the version asked for. */
  function preview(subscription, old) {
    const row = lists.subscriptions.find(row => row.id === subscription), bill = next.find(row => row.subscription === subscription)
    if (!row) return problem(404, { code: 'resource_missing', message: `No such subscription: '${subscription}'`, param: 'subscription' })
    if (!bill || row.cancel_at !== null) return problem(404, { code: 'invoice_upcoming_none', message: 'No upcoming invoices for customer', param: null })
    const item = row.items.data[0], months = item.price.recurring.interval === 'year' ? 12 : 1, to = new Date(bill.at * 1000)
    to.setUTCMonth(to.getUTCMonth() + months)
    const taxes = bill.tax ? [{ amount: bill.taxCents, tax_behavior: 'exclusive', taxability_reason: 'not_available', taxable_amount: bill.subtotal - bill.off, type: 'tax_rate_details' }] : []
    const line = { id: 'il_tmp_1', object: 'line_item', amount: bill.subtotal, currency: 'usd', description: item.price.nickname, period: { start: bill.at, end: to / 1000 }, quantity: item.quantity, ...(old ? { type: 'subscription', proration: false, price: item.price } : { parent: { type: 'subscription_item_details', subscription_item_details: { proration: false, subscription, subscription_item: item.id } }, pricing: { type: 'price_details', price_details: { price: item.price.id, product: item.price.product } } }) }
    const waiting = (owed[subscription] ?? []).map((extra, n) => ({ id: `il_tmp_w${n}`, object: 'line_item', amount: extra.cents, currency: 'usd', description: extra.description, period: { start: bill.at, end: bill.at }, quantity: 1, ...(old ? { type: 'invoiceitem', proration: false } : { parent: { type: 'invoice_item_details', invoice_item_details: { proration: false } } }) }))
    const more = waiting.reduce((sum, extra) => sum + extra.amount, 0)
    return Response.json({ object: 'invoice', ...(old ? { tax: bill.tax ? bill.taxCents : null, total_tax_amounts: taxes } : { id: `upcoming_in_${subscription}`, total_taxes: taxes }), currency: 'usd', customer: bill.customer, billing_reason: 'upcoming', status: 'draft', created: bill.at, period_end: bill.at, livemode: false,
      subtotal: bill.subtotal + more, total: bill.total + more, total_discount_amounts: bill.off ? [{ amount: bill.off, discount: 'di_tmp' }] : [], lines: { object: 'list', url: '/v1/invoices/upcoming/lines', has_more: false, data: [...waiting, line] } })
  }

  async function answer(request) {
    const url = new URL(request.url), query = url.searchParams, path = url.pathname.replace(/^\/v1\//, ''), expand = query.getAll('expand[]'), version = request.headers.get('stripe-version')
    asked.push(`${request.method} /v1/${path}`)
    if (request.headers.get('authorization') !== `Bearer ${key}`) return problem(401, { message: `Invalid API Key provided: ${key.slice(0, 12)}****` })
    if (busyEvery && ++count % busyEvery === 0) return Response.json({ error: { type: 'invalid_request_error', code: 'rate_limit', message: 'Request rate limit exceeded.' } }, { status: 429, headers: { 'stripe-rate-limited-reason': 'global-rate' } })
    const [resource, id, inner] = lists[path] ? [path] : path.split('/'), old = version < '2025-03-31'
    const refuse = permission => problem(403, { message: `The provided key '${key.slice(0, 8)}*****${key.slice(-4)}' does not have the required permissions for this endpoint. Having the '${permission}' permission would allow this request to continue.` })
    if (path === 'invoices/create_preview' && request.method === 'POST') {
      if (previewNeedsWrite) return refuse('rak_invoice_write')
      return preview(new URLSearchParams(await request.text()).get('subscription'), false)
    }
    if (request.method !== 'GET') return refuse(`rak_${resource}_write`)
    if (without.includes(PERMISSIONS[resource])) return refuse(PERMISSIONS[resource])
    if (path === 'invoices/upcoming' && old) return preview(query.get('subscription'), true)
    if (resource === 'invoices' && inner === 'lines') { const invoice = lists.invoices.find(row => row.id === id); return page(`/v1/${path}`, invoice?.lines.data ?? [], query) }
    if (resource === 'credit_notes' && inner === 'lines') { const note = lists.credit_notes.find(row => row.id === id); return page(`/v1/${path}`, note?.lines.data ?? [], query) }
    if (path === 'invoice_payments') return page(`/v1/${path}`, lists.invoices.filter(row => !query.has('invoice') || row.id === query.get('invoice')).flatMap(row => row.payments.data), query)
    if (path === 'subscription_items') return page(`/v1/${path}`, lists.subscriptions.find(row => row.id === query.get('subscription'))?.items.data ?? [], query)
    if (!lists[path]) return problem(404, { message: `Unrecognized request URL (${request.method}: /v1/${path}). Please see https://stripe.com/docs.` })
    const held = lists[path].filter(row => !deleted.includes(row.id))
    const found = path === 'subscriptions' && query.get('status') !== 'all' ? held.filter(row => row.status !== 'canceled') : path === 'prices' ? held.filter(row => String(row.active) === (query.get('active') ?? 'true')) : held
    return page(`/v1/${path}`, found, query, row => shown(path, row, expand))
  }
  return { answer, asked }
}
