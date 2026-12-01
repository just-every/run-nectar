import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { retryEdge } from './retry-edge.mjs'

const instant = Date.parse('2026-10-22T10:00:00Z')
const settingsPath = '/app/settings/nook-alerts'
const origin = 'https://nook.nectar-app.com'
const channel = 'billing-review'
let edge, credential, calls, messages

export function harnessOptions() {
  edge = retryEdge()
  credential = randomUUID()
  calls = []
  messages = new Map()
  return {
    localTime: new Date(instant).toISOString(),
    stripeFetch: edge.fetch,
    stripeSecret: 'synthetic-nectar-1',
    async nookFetch(request) {
      assert.equal(new URL(request.url).pathname, `/api/notification-destinations/${channel}/messages`)
      assert.equal(request.method, 'POST')
      assert.ok(request.headers.get('authorization') === `Bearer ${credential}`)
      const key = request.headers.get('idempotency-key')
      assert.ok(/^[A-Za-z0-9._:-]{1,64}$/.test(key ?? ''))
      const body = await request.json()
      assert.deepEqual(Object.keys(body), ['body'])
      calls.push(key)
      const prior = messages.get(key)
      if (prior && body.body !== prior.body) return new Response(null, { status: 409 })
      if (prior) return Response.json({ receipt: prior.receipt })
      const receipt = { id: randomUUID(), version: 1, acceptedAt: new Date(instant).toISOString() }
      messages.set(key, { ...body, receipt })
      // The first post commits at Nook but the response is lost in transit.
      if (messages.size === 1) return new Response(null, { status: 503 })
      return Response.json({ receipt }, { status: 201 })
    },
  }
}

export async function nookAlertsFlow(h, owner) {
  const ownerApi = (path, body) => h.api(path, owner, body)
  const invite = async (role) => {
    const email = `int001-${role}@example.test`
    const member = await ownerApi('access.give', { email, name: role, role })
    return { member: member.id, cookie: await h.signIn(email, { requested: true }) }
  }
  const finance = await invite('finance')
  const accountant = await invite('accountant')
  const agent = (await ownerApi('credential.issue', { name: 'Nook test preparer', scopes: ['prepare'] })).key
  const dest = { origin, channel, token: credential }
  await h.api('nook.alerts.configure', { bearer: agent }, dest, 403)
  await h.api('nook.alerts.configure', finance.cookie, dest, 403)
  await h.api('nook.alerts.configure', undefined, dest, 401)
  await h.page(settingsPath, finance.cookie, 403)
  await h.api('nook.alerts.configure', owner, { ...dest, origin: origin + '/unexpected' }, 400)
  assert.match(await h.page('/app/settings', owner), /href="\/app\/settings\/nook-alerts"/)
  assert.match(await h.page(settingsPath, owner), /Nook alerts are off/)
  assert.equal((await h.submit('nook.alerts.configure', owner, dest, settingsPath)).searchParams.get('notice'), 'Saved.')
  const settings = await h.page(settingsPath, owner)
  assert.match(settings, /Connected to channel <strong>billing-review/)
  assert.ok(!settings.includes(credential), 'Settings never show the posting credential')
  await h.assertStorageExcludes([credential])

  const tick = async (time = instant) => {
    const result = await h.raw(`/cdn-cgi/local/scheduled?time=${time}&cron=${encodeURIComponent('* * * * *')}`)
    assert.equal(result.status, 200, await result.text())
  }
  const customer = (await ownerApi('customer.create', { external_id: 'INT001-PRIVATE', name: 'Private Nook journey customer', billing_email: 'private-nook@example.test' })).id
  const clean = await ownerApi('billrun.prepare', { period: '2026-09' })
  assert.deepEqual(clean.summary.exceptions, {})
  await tick()
  assert.equal(calls.length, 0)

  await ownerApi('portal.configure', { hosts: [h.origin], parents: [] })
  await ownerApi('collection.customer.bind', { customer, account_ref: 'synthetic-nectar-native-account-1', stripe_customer_ref: 'synthetic-nectar-native-customer-1', confirm: true })
  edge.rules.set('synthetic-nectar-native-card-1', { code: 'processing_error', recoverAt: Infinity })
  const day = '2026-10-22'
  const charge = await ownerApi('charge.add', { customer, amount: '100', description: 'Private Nook journey invoice', effective_date: day, taxable: false })
  const invoice = (await ownerApi('invoice.manual', { customer, charges: [charge.charge], service_date: day })).id
  const collection = await ownerApi('automatic.collection.prepare', { invoice, issue_date: day, enable_retries: false })
  const session = await ownerApi('portal.session.issue', { customer, origin: h.origin, audience: 'hosted' })
  const consent = await h.raw(`/portal/automatic-collections/${collection.id}?session=${encodeURIComponent(session.token)}`,
    { body: { request: collection.id, basis_hash: collection.basis, accept: true } })
  assert.equal(consent.status, 200)
  await h.api('automatic.collection.decide', finance.cookie, { request: collection.id, basis_hash: collection.basis, decision: 'approved', confirm: true })
  await ownerApi('invoice.approve', { invoice, acknowledge: true })
  await ownerApi('invoice.finalise', { invoice, issue_date: day })
  await ownerApi('automatic.collection.reconcile', { request: collection.id })
  assert.equal((await ownerApi(`invoices/${invoice}`)).attempt_count, 1)

  const meter = (await ownerApi('meter.create', { code: 'nook-usage', name: 'Nook test usage', unit_label: 'readings' })).id
  const product = (await ownerApi('product.create', { code: 'nook-metered', name: 'Metered processing' })).id
  const price = (await ownerApi('price.create', { product, kind: 'unit', unit_amount: '1', meter, taxable: false })).id
  await ownerApi('subscription.create', { customer, start_date: '2026-09-01', price: [price] })
  const prepare = () => h.raw('/api/nectar/billrun.prepare', { cookie: owner, body: { period: '2026-09' }, headers: { 'idempotency-key': 'int001-run-1' } })
  const prepared = await prepare()
  assert.equal(prepared.status, 200)
  const run = await prepared.json()
  assert.equal(run.summary.exceptions.missing_usage, 1)
  const repeat = await prepare()
  assert.equal(repeat.headers.get('idempotent-replayed'), 'true')
  assert.equal((await repeat.json()).id, run.id)
  assert.equal(calls.length, 0, 'Billing mutations only queue messages')

  await Promise.all([tick(), tick()])
  assert.equal(messages.size, 2)
  assert.equal(calls.length, 2, 'Overlapping jobs claim each due delivery once')
  await h.advanceClock(new Date(instant + 60_000).toISOString())
  await tick(instant + 60_000)
  await tick(instant + 60_000)
  assert.equal(messages.size, 2, 'A retry after the lost response creates no extra Nook message')
  assert.equal(calls.length, 3)
  assert.equal(calls[2], calls[0])
  assert.equal((await h.page(settingsPath, owner)).match(/Accepted by Nook/g)?.length, 2)

  for (const { body } of messages.values()) {
    const match = body.match(/^(Payment failed|Bill-run exceptions waiting)\. Review in Nectar: (\S+)$/)
    assert.ok(match, 'Nook receives only the event label and review link')
    const url = new URL(match[2])
    assert.equal(url.origin, h.origin)
    const signIn = await h.raw(url.pathname)
    assert.equal(signIn.status, 303)
    const redirect = new URL(signIn.headers.get('location'), h.origin)
    assert.equal(redirect.pathname, '/signin')
    assert.equal(redirect.searchParams.get('returnTo'), url.pathname)
    await h.page(url.pathname, accountant.cookie, 403)
    assert.equal((await h.raw(url.pathname, { bearer: agent })).status, 403)
    const review = await h.page(url.pathname, finance.cookie)
    if (match[1] === 'Payment failed') {
      assert.match(review, /<h1>Failed payment attempt<\/h1>/)
      assert.match(review, /<dt>Attempt<\/dt><dd>1<\/dd>/)
      assert.ok(review.includes(`href="/app/invoices/${invoice}"`))
    } else {
      assert.match(review, /September 2026 bill run/)
      assert.match(review, /Missing usage/)
      assert.ok(review.includes(`name="run" value="${run.id}"`))
    }
  }
  await ownerApi('access.end', { member: finance.member })
  const firstLink = new URL([...messages.values()][0].body.split(' ').at(-1))
  assert.equal((await h.raw(firstLink.pathname, { cookie: finance.cookie })).status, 303)

  await ownerApi('billrun.prepare', { period: '2026-09' })
  await ownerApi('nook.alerts.disconnect', {})
  await tick(instant + 60_000)
  assert.equal(calls.length, 3, 'Disconnect stops queued deliveries')
  assert.match(await h.page(settingsPath, owner), /Stopped after a destination change/)
}
