// DEV-001: an endpoint for paid orders and refunds alone, as an advertising
// tool needs them. The receiver is at the network edge and checks the Standard
// Webhooks signature with node:crypto, not with Nectar's code.
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { file } from './harness.mjs'

const got = { orders: [], billing: [] }
let refuse = false
export const harnessOptions = () => ({ webhookFetch: async request => {
  const body = await request.text(), { pathname } = new URL(request.url)
  if (refuse) return new Response(null, { status: 503 })
  got[pathname === '/api/orders' ? 'orders' : 'billing'].push({ body, headers: Object.fromEntries(request.headers) })
  return new Response(null, { status: 200 })
} })

export async function webhookOrdersFlow(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  let clock = Date.now() + 60000
  const tick = async (ms = 0) => { clock += ms; await h.advanceClock(new Date(clock).toISOString()) }
  /** One turn of the minute job. Returns what the orders receiver got. */
  const sweep = async () => {
    await tick(60000); const from = got.orders.length
    assert.equal((await h.raw(`/cdn-cgi/local/scheduled?time=${clock}&cron=${encodeURIComponent('* * * * *')}`)).status, 200)
    return got.orders.slice(from).map(({ body }) => JSON.parse(body)).map(({ type, data }) => ({ type, ...data }))
  }
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(clock)
  let n = 0
  const customer = async (extra = {}) => (await api('customer.create', { external_id: `synthetic-order-${++n}`, name: 'Private buyer name', billing_email: `buyer-${n}@example.test`, ...extra })).id
  const bill = async (who, amount) => {
    const charge = (await api('charge.add', { customer: who, amount, description: 'Private description', taxable: false, effective_date: day })).charge
    const invoice = (await api('invoice.manual', { customer: who, charges: [charge], service_date: day })).id
    await api('invoice.approve', { invoice, acknowledge: true }); await api('invoice.finalise', { invoice, issue_date: day })
    const payment = (await api('payment.record', { customer: who, amount, received_on: day, method: 'bank_transfer', reference: `synthetic-order-${++n}` })).payment
    await api('payment.allocate', { payment, invoice, amount })
    return payment
  }
  const labelled = (who, metadata, revision = 0) => api('metadata.write', { kind: 'customer', record: who, revision, metadata })
  const paid = (orderId, amountMinor, extra = {}) => ({ type: 'order.paid', orderId, paidAt: day, currency: 'USD', amountMinor, ...extra })
  const back = (orderId, refundedMinor) => ({ type: 'order.refunded', orderId, currency: 'USD', refundedMinor })
  const byId = rows => rows.sort((a, b) => a.orderId.localeCompare(b.orderId) || a.type.localeCompare(b.type) || (a.refundedMinor ?? 0) - (b.refundedMinor ?? 0))
  await tick()

  // A buyer from before the owner connected anything, and an endpoint of the kind that always existed.
  const early = await customer({ billing_email: 'early@example.test' }), search = { source: 'ads.example', campaign: 'search' }
  await labelled(early, { utm_source: 'ads.example', utm_campaign: 'search', note: 'private@example.test' })
  const first = await bill(early, '100.00')
  await api('webhook.register', { url: 'https://receiver.nectar-app.com/events', consent: true })
  assert.deepEqual(await sweep(), [])
  await api('webhook.register', { url: 'https://receiver.nectar-app.com/orders', orders: true }, 400)
  const endpoint = await api('webhook.register', { url: 'https://receiver.nectar-app.com/api/orders', orders: true, consent: true })
  assert.equal(endpoint.standard_secret, `whsec_${Buffer.from(endpoint.secret).toString('base64')}`)
  assert.deepEqual((await api('webhooks')).endpoints.map(row => row.orders), [0, 1])
  assert.ok(!JSON.stringify([await api('webhooks'), await api('audit')]).includes(endpoint.standard_secret))
  assert.match(await h.page('/app/webhooks', owner), /paid orders and refunds only/)
  const others = got.billing.length
  assert.deepEqual(await sweep(), [paid(first, 10000, search)], 'The recent payment is sent once the owner connects')

  // One buyer, whichever customer record they use, is new once. A label that comes later is sent with the same order.
  const again = await bill(early, '20.00'), other = await customer({ billing_email: 'Early@example.test' }), third = await bill(other, '30.00')
  const quiet = await customer(), unknown = await bill(quiet, '45.50')
  assert.deepEqual(byId(await sweep()), byId([paid(again, 2000, { ...search, firstOrderId: first }), paid(third, 3000, { firstOrderId: first }), paid(unknown, 4550)]))
  await labelled(quiet, { utm_source: 'letter' })
  assert.deepEqual(await sweep(), [paid(unknown, 4550, { source: 'letter' })])
  await labelled(quiet, { utm_source: 'other' }, 1)
  assert.deepEqual(await sweep(), [], 'A label is sent once and never replaced')

  // Money back is one running total, and a refused delivery comes again under the same ID.
  await api('payment.return', { payment: first, amount: '40.00', returned_on: day, reference: 'synthetic-back-1', reason: 'Private reason' })
  assert.deepEqual(await sweep(), [back(first, 4000)])
  refuse = true
  await api('payment.return', { payment: first, amount: '60.00', returned_on: day, reference: 'synthetic-back-2', reason: 'Private reason' })
  assert.deepEqual(await sweep(), [])
  refuse = false
  assert.deepEqual(await sweep(), [back(first, 10000)])

  // Two dispatchers at once send each order once.
  const race = await bill(quiet, '5.00'), from = got.orders.length
  await tick(60000); await Promise.all([api('webhook.dispatch', {}), api('webhook.dispatch', {})])
  assert.deepEqual(got.orders.slice(from).map(({ body }) => JSON.parse(body).id), [`order-paid:${race}`])

  // Signature, and nothing about the buyer. The older kind of endpoint saw no order.
  const key = Buffer.from(endpoint.standard_secret.slice(6), 'base64')
  for (const { body, headers } of got.orders) {
    assert.equal(headers['webhook-id'], JSON.parse(body).id)
    assert.ok(headers['webhook-signature'].split(' ').includes('v1,' + createHmac('sha256', key).update(`${headers['webhook-id']}.${headers['webhook-timestamp']}.${body}`).digest('base64')))
    assert.deepEqual(Object.keys(JSON.parse(body)).sort(), ['created_at', 'data', 'id', 'type'])
    assert.doesNotMatch(body, new RegExp(`Private|example\\.test|${early}|${quiet}|${other}`))
  }
  assert.ok(got.billing.length > others)
  assert.ok(got.billing.every(({ body, headers }) => !JSON.parse(body).type.startsWith('order.') && headers['webhook-signature']))

  // A replaced receiver starts with the recent orders again. An erased buyer is in none of them.
  const request = await api('erasure.request', { customer: quiet })
  await api('erasure.verify', { request: request.id, reason: 'Synthetic independently verified identity', evidence: file('synthetic-identity.txt', 'synthetic') })
  await api('erasure.approve', { request: request.id, confirm: true })
  await api('webhook.disable', { endpoint: endpoint.id })
  const replacement = await api('webhook.register', { url: 'https://receiver.nectar-app.com/api/orders', orders: true, consent: true })
  assert.notEqual(replacement.secret, endpoint.secret)
  assert.deepEqual(byId(await sweep()).map(row => [row.orderId, row.amountMinor ?? row.refundedMinor]),
    byId([paid(first, 10000), back(first, 4000), back(first, 10000), paid(again, 2000), paid(third, 3000)]).map(row => [row.orderId, row.amountMinor ?? row.refundedMinor]))
}
