import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

// The Business relay, faked at the HTTP edge: it records each event once by key and can be made to fail.
const relay = { events: [], keys: new Set(), fail: 0 }
export function harnessOptions() {
  return {
    localTime: '2026-08-31T12:00:00Z',
    relayFetch: async request => {
      const url = new URL(request.url)
      if (url.pathname !== '/api/managed-mail/events') return new Response(null, { status: 202 })
      const body = await request.text(), event = JSON.parse(body)
      relay.events.push({ event, body, authorization: request.headers.get('authorization') })
      if (relay.fail) { relay.fail--; return Response.json({ code: 'business_paused' }, { status: 409 }) }
      if (relay.keys.has(event.idempotency_key)) return Response.json({ status: 'duplicate' })
      relay.keys.add(event.idempotency_key)
      return Response.json({ status: 'recorded' }, { status: 201 })
    },
  }
}

export async function companyNumbersFlow(h, owner) {
  const api = (action, body) => h.api(action, owner, body)
  const tick = async () => {
    const response = await h.raw(`/cdn-cgi/local/scheduled?time=${Date.parse(h.vars.NECTAR_LOCAL_TIME)}&cron=${encodeURIComponent('* * * * *')}`)
    assert.equal(response.status, 200, await response.text())
  }
  const customers = [], payments = []
  for (const name of ['earlier', 'later']) {
    const customer = (await api('customer.create', { external_id: `numbers-${name}`, name: 'Test account', billing_email: `${name}@example.test` })).id
    customers.push(customer)
  }
  const product = (await api('product.create', { code: 'numbers', name: 'Test plan' })).id
  const price = (await api('price.create', { product, kind: 'flat', unit_amount: '150.00', taxable: false })).id
  for (const customer of customers) await api('subscription.create', { customer, start_date: '2026-03-01', anchor_day: '1', price: [price] })
  const run = await api('billrun.prepare', { period: '2026-03' })
  const invoices = Object.fromEntries((await api(`runs/${run.id}`)).invoices.map(invoice => [invoice.customer_id ?? invoice.customer, invoice.id]))
  for (const invoice of Object.values(invoices)) {
    await api('invoice.approve', { invoice, acknowledge: true })
    await api('invoice.finalise', { invoice, issue_date: '2026-04-01' })
  }
  const pay = async (customer, amount, reference) => {
    const payment = (await api('payment.record', { customer, amount, received_on: '2026-08-31', method: 'bank_transfer', reference })).payment
    await api('payment.allocate', { invoice: invoices[customer], payment, amount })
    payments.push(payment)
  }

  // Another mail provider reports nothing.
  await pay(customers[0], '50.00', 'numbers-1')
  await tick()
  assert.deepEqual(relay.events, [])

  // Reporting starts on its first run: the earlier customer's history is not replayed as new.
  await h.setBindings({ MAIL_PROVIDER: 'rer', MAIL_RELAY_URL: 'https://relay.example.test/api/managed-mail/send', MAIL_API_KEY: 'synthetic-relay-key' })
  await tick()
  assert.deepEqual(relay.events, [])

  // A repeat payment is revenue only; a customer's first payment is also a paid start.
  // Still August 31 in the billing timezone. The wire day follows UTC.
  await h.advanceClock('2026-09-01T00:05:00Z')
  await pay(customers[0], '25.00', 'numbers-2')
  await pay(customers[1], '150.00', 'numbers-3')
  relay.fail = 1
  await tick()
  assert.equal(relay.events.length, 1, 'a paused Business ends the tick and keeps the event')
  await h.advanceClock('2026-08-31T23:59:00Z')
  await tick()
  assert.equal(relay.events.length, 1, 'a queued future day stays held through clock rollback')
  await h.advanceClock('2026-09-02T00:00:00Z')
  await tick()
  const sent = relay.events.map(({ event }) => event)
  assert.deepEqual(sent.slice(1).map(({ type, amount_minor, currency }) => [type, amount_minor, currency]).sort(), [
    ['billing.paid_start', undefined, undefined], ['billing.payment', 15000, 'USD'], ['billing.payment', 2500, 'USD'],
  ])
  assert.equal(sent[1].idempotency_key, sent[0].idempotency_key, 'the resend keeps its key')
  const keyFor = (prefix, id) => prefix + '-' + createHash('sha256').update(id).digest('base64url')
  const source_day = '2026-09-01'
  const start = JSON.stringify({ type: 'billing.paid_start', idempotency_key: keyFor('start', customers[1]), source_day })
  assert.deepEqual(relay.events.slice(0, 2).map(row => row.body), [start, start])
  assert.deepEqual(relay.events.slice(2).map(row => row.body).sort(), [2500, 15000].map((amount_minor, i) =>
    JSON.stringify({ type: 'billing.payment', amount_minor, currency: 'USD', idempotency_key: keyFor('pay', payments[i + 1]), source_day })).sort())
  assert.equal(relay.keys.size, 3)
  assert.ok(relay.events.every(({ authorization }) => authorization === 'Bearer synthetic-relay-key'))
  for (const { idempotency_key: key } of sent) assert.ok(/^[A-Za-z0-9_-]{1,96}$/.test(key) && !/[0-9]{13}/.test(key))
  assert.doesNotMatch(JSON.stringify(sent), new RegExp([...customers, ...payments, 'numbers-', 'example.test'].join('|')))

  // Every fact is reported once.
  await tick()
  assert.equal(relay.events.length, 4)
}
