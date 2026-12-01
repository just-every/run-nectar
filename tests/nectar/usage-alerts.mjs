import assert from 'node:assert/strict'
import { verify } from '../../examples/webhook-receiver/server.mjs'

const requests = []
export const harnessOptions = () => ({
  webhookFetch: async request => {
    requests.push({ body: await request.text(), signature: request.headers.get('nectar-signature'),
      eventId: request.headers.get('nectar-event-id') })
    return new Response(null, { status: 204 })
  },
})

export async function usageAlertsFlow(h, owner) {
  const clock = '2026-11-18T02:00:00.000Z'
  await h.advanceClock(clock)
  const api = (door, body, status) => h.api(door, owner, body, status)
  const customer = async (external_id, name, billing_email) =>
    (await api('customer.create', { external_id, name, billing_email })).id
  const cedar = await customer('usage-alert-cedar', 'Cedar Computing', 'cedar-billing@example.test')
  const birch = await customer('usage-alert-birch', 'Birch Computing', 'birch-billing@example.test')
  const meter = await api('meter.create', { code: 'usage-alert-calls', name: 'API calls', unit_label: 'calls' })
  const foreignMeter = await api('meter.create', { code: 'usage-alert-builds', name: 'Private build minutes', unit_label: 'minutes' })
  for (const [account, source] of [[cedar, meter], [birch, foreignMeter]]) {
    const product = (await api('product.create', { code: source.code, name: 'Usage alert service' })).id
    const price = (await api('price.create', { product, kind: 'unit', meter: source.id, unit_amount: '0.01', taxable: false })).id
    await api('subscription.create', { customer: account, start_date: '2026-11-01', price: [price] })
  }
  const usage = (id, quantity, account = 'usage-alert-cedar', code = meter.code) =>
    ({ event_id: id, customer: account, meter: code, quantity, occurred_at: clock })
  const send = (...events) => api('usage.submit', { events })
  const historical = usage('usage-alert-history', '1000000')
  assert.equal((await send(historical)).accepted, 1)
  const endpoint = await api('webhook.register', { url: 'https://receiver.nectar-app.com/webhooks', consent: true })
  await api('portal.configure', { hosts: [h.origin], parents: [], brand_name: 'Cedar Billing' })
  const issue = account => api('portal.session.issue', { customer: account, origin: h.origin, audience: 'hosted' })
  const own = await issue(cedar), other = await issue(birch)
  const path = '/portal/usage-alerts'
  const portal = (session, route, request) => h.raw(`${route}?session=${encodeURIComponent(session.token)}`, request)
  const json = (session, route, body) => portal(session, route, { body, headers: { accept: 'application/json' } })
  const read = async (session, route = path) => {
    const response = await json(session, route)
    assert.equal(response.status, 200)
    return response.json()
  }
  const home = await portal(own, '/portal')
  assert.match(await home.text(), /href="\/portal\/usage-alerts\?session=[^"]+">Usage alerts/)
  const page = await portal(own, path)
  assert.equal(page.status, 200)
  assert.equal(page.headers.get('cache-control'), 'no-store')
  assert.equal(page.headers.get('referrer-policy'), 'strict-origin')
  const markup = await page.text()
  assert.match(markup, /<form method="post" action="\/portal\/usage-alerts\?session=/)
  assert.match(markup, /class="merchant">Cedar Billing/)
  assert.match(markup, /API calls/)
  assert.doesNotMatch(markup, /Private build minutes/)
  assert.equal((await json(own, path, { meter: foreignMeter.id, threshold: '1000000' })).status, 404)
  assert.equal((await json(own, path, { meter: meter.id, threshold: '0' })).status, 400)
  assert.equal((await h.raw(path)).status, 401)
  assert.equal((await portal(own, path, { body: { meter: meter.id, threshold: '1000000' },
    headers: { origin: 'https://unrelated.example' } })).status, 403)

  // Use the portal's native form to set the first limit.
  const created = await portal(own, path, { form: new URLSearchParams({ meter: meter.id, threshold: '1000000' }) })
  assert.equal(created.status, 303)
  const recordPath = new URL(created.headers.get('location'), h.origin).pathname
  assert.match(recordPath, /^\/portal\/usage-alerts\/[\w-]+$/)
  const alert = await read(own, recordPath)
  assert.deepEqual([alert.threshold, alert.used, alert.crossings], ['1000000.00', '0.00', []])
  assert.deepEqual((await read(other)).alerts, [])
  assert.equal((await portal(other, recordPath)).status, 404)
  assert.equal((await json(other, recordPath, { revision: alert.revision, threshold: '1' })).status, 404)
  assert.equal((await json(other, path, { meter: meter.id, threshold: '1', customer: cedar })).status, 400)

  const crossingDeliveries = async () => (await api('webhooks')).deliveries.filter(row => row.type === 'usage.threshold_crossed')
  const mail = () => h.mails.filter(message => message.subject === 'Usage alert: limit reached')
  const tick = () => h.raw(`/cdn-cgi/local/scheduled?time=${Date.parse(clock)}&cron=${encodeURIComponent('* * * * *')}`)
  assert.equal((await send(historical)).duplicates, 1)
  await send(usage('usage-alert-other-account', '1000000', 'usage-alert-birch'),
    usage('usage-alert-below', '999999.999999'))
  assert.equal((await read(own, recordPath)).used, '999999.999999')
  assert.equal((await tick()).status, 200)
  assert.equal(mail().length, 0)
  assert.equal((await crossingDeliveries()).length, 0)
  assert.doesNotMatch(await h.page('/app/more', owner), /Customer usage alerts/)

  const crossingEvent = usage('usage-alert-crossing', '0.000001')
  // A failed source audit rolls back the crossing and both outbox writes.
  await h.rejectAudit('usage.ingest')
  assert.equal((await h.raw('/api/nectar/usage.submit', { cookie: owner, body: { events: [crossingEvent] } })).status, 500)
  await h.rejectAudit(null)
  assert.deepEqual((await read(own, recordPath)).crossings, [])
  assert.equal((await crossingDeliveries()).length, 0)
  // CSV and JSON share ingestion. A concurrent replay records the event once.
  const csv = `event_id,customer,meter,quantity,occurred_at\n${Object.values(crossingEvent).join(',')}\n`
  const file = { filename: 'usage-alert.csv', base64: Buffer.from(csv).toString('base64') }
  const concurrent = await Promise.all([api('usage.submit', { file }), send(crossingEvent)])
  assert.deepEqual(concurrent.map(result => [result.accepted, result.duplicates]).sort(), [[0, 1], [1, 0]])

  const crossed = await read(own, recordPath)
  assert.equal(crossed.crossed, true)
  assert.equal(crossed.crossings.length, 1)
  const [crossing] = crossed.crossings
  assert.deepEqual([crossing.used, crossing.threshold, crossing.crossedAt], ['1000000.00', '1000000.00', Date.parse(clock)])
  assert.match(await (await portal(own, path)).text(), /Limit reached: 1,000,000 calls recorded/)
  const history = await (await portal(own, recordPath)).text()
  assert.match(history, /Past crossings/)
  assert.match(history, /November 17, 2026/)
  assert.doesNotMatch(history, /November 18, 2026/)
  const notices = await h.page('/app/more', owner)
  assert.match(notices, /Customer usage alerts[\s\S]*Cedar Computing[\s\S]*API calls[\s\S]*1,000,000/)
  assert.doesNotMatch(await (await portal(other, path)).text(), /Cedar Computing|Limit reached/)
  assert.equal((await json(other, recordPath)).status, 404)
  assert.equal((await json(other, recordPath, { revision: alert.revision, threshold: '1' })).status, 404)

  assert.equal((await tick()).status, 200)
  assert.equal((await send(crossingEvent)).duplicates, 1)
  assert.equal((await send(usage('usage-alert-additional', '5'))).accepted, 1)
  assert.equal((await json(own, recordPath, { revision: alert.revision, threshold: alert.threshold })).status, 200)
  assert.equal((await tick()).status, 200)
  assert.equal((await read(own, recordPath)).crossings.length, 1)
  assert.equal(mail().length, 1)
  assert.deepEqual(mail()[0].to, ['cedar-billing@example.test'])
  assert.match(mail()[0].text, /API calls reached your usage limit of 1,000,000 calls/)
  const deliveries = await crossingDeliveries()
  assert.equal(deliveries.length, 1)
  assert.deepEqual([deliveries[0].event_id, deliveries[0].status, deliveries[0].attempts], [crossing.id, 'delivered', 1])
  const sent = requests.filter(request => JSON.parse(request.body).type === 'usage.threshold_crossed')
  assert.equal(sent.length, 1)
  assert.ok(verify(sent[0].body, sent[0].signature, [endpoint.secret], Date.parse(clock)))
  assert.equal(sent[0].eventId, crossing.id)
  const payload = JSON.parse(sent[0].body)
  assert.deepEqual(payload.data, { kind: 'customer_usage_alert', customer_id: cedar, alert_id: alert.id,
    meter: meter.code, threshold: '1000000.000000', used: '1000000.000000' })
  assert.doesNotMatch(sent[0].body, /cedar-billing|birch-billing/)

  const changed = await json(own, recordPath, { revision: crossed.revision, threshold: '2000000' })
  assert.equal(changed.status, 200)
  const edited = await changed.json()
  assert.deepEqual([edited.threshold, edited.used, edited.crossed, edited.crossings], ['2000000.00', '0.00', false, [crossing]])
  assert.equal((await json(own, recordPath, { revision: crossed.revision, threshold: '2000000' })).status, 200)
  assert.equal((await json(own, recordPath, { revision: crossed.revision, threshold: '1000000' })).status, 409)
  assert.ok((await api('audit')).some(row => row.action === 'usage.alert.save' && row.subject === alert.id && row.actor === `customer:portal:${cedar}`))
  await api('portal.session.revoke', { session: own.id })
  assert.equal((await json(own, recordPath, { revision: edited.revision, threshold: '1' })).status, 401)

  const erase = await api('erasure.request', { customer: cedar })
  const verification = h.mails.at(-1).text.match(/https?:\/\/[^\s"<]+\/erase\/[a-f0-9]{64}/)[0]
  assert.equal((await h.raw(new URL(verification).pathname, { form: new URLSearchParams({ confirm: 'yes' }) })).status, 200)
  const result = await api('erasure.approve', { request: erase.id, confirm: true })
  for (const kind of ['nc_usage_alerts', 'nc_usage_alert_crossings', 'nc_usage_alert_mail']) {
    assert.ok(result.receipt.changed.some(row => row.kind === kind))
  }
  assert.doesNotMatch(await h.page('/app/more', owner), /Customer usage alerts/)
  assert.equal((await tick()).status, 200)
  assert.equal(mail().length, 1)
  assert.equal((await api('webhooks')).deliveries.find(row => row.id === deliveries[0].id).status, 'suppressed')
  assert.equal(requests.filter(request => request.eventId === crossing.id).length, 1)
}
