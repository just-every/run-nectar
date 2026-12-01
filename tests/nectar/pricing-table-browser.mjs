// DEV-003 browser journey through the merchant embed, Nectar and the simulated processor.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { chromium, expect } from '@playwright/test'
import { harness } from './harness.mjs'
import { totp } from './mfa.mjs'
import { paymentLinksEdge } from './payment-links.mjs'
import { applyPolicy } from './policy-helper.mjs'

const localTime = '2026-10-26T10:00:00Z'
const edge = paymentLinksEdge()
const h = await harness({ assets: true, localTime, stripeFetch: edge.fetch, stripeSecret: 'synthetic-nectar-1' })
let browser, merchantServer
try {
  await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Nectar Owner' } })
  const owner = await h.signIn(h.vars.OWNER_EMAIL)
  const api = (action, body, status) => h.api(action, owner, body, status)
  await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
  await api('business.configure', { legal_name: 'Cedar Software Inc', timezone: 'America/Los_Angeles', invoice_prefix: 'CD', payment_terms_days: 30 })
  await applyPolicy(h, owner, 'tax.declare', { tax_jurisdiction: 'CA', tax_mode: 'flat_rate', tax_rate: '4', tax_note: 'Synthetic browser journey' })
  await api('tax.review', { revision: (await api('business')).revision })
  const factor = await api('mfa.totp.start', {})
  await api('mfa.totp.confirm', { factor: factor.factor, code: totp(factor.secret, Date.parse(localTime)) })

  const product = (await api('product.create', { code: 'workspace', name: 'Workspace' })).id
  const oldProduct = (await api('product.create', { code: 'legacy-workspace', name: 'Legacy workspace' })).id
  const seat = (await api('price.create', { product, kind: 'seat', unit_amount: '12.50', taxable: true })).id
  const legacy = (await api('price.create', { product: oldProduct, kind: 'flat', unit_amount: '28.25', taxable: true })).id
  const createLink = (name, price, quantity, options = {}) => api('payment_link.create', {
    name, price: [price], quantity: [quantity], months: 1, auto_renew: true, notice_days: 7,
    uplift_percent: '0', confirm: true, confirm_single: true, ...options,
  })
  const team = await createLink('Team & collaborators', seat, '3', { max_uses: 1 })
  const old = await createLink('Legacy workspace', legacy, '1')
  const privateLink = await createLink('Private offer', seat, '7')
  const invalidTrial = await createLink('Trial outside the term', seat, '1', { trial_days: 45 })
  const rollingTrial = await createLink('Thirty-day trial', seat, '1', { trial_days: 30 })
  const paymentLink = async link => (await api('payment-links')).find(row => row.id === link.id)
  const path = '/pay-links/pricing'
  await h.api('payment_link.pricing', null, { link: privateLink.id, revision: (await paymentLink(privateLink)).pricingRevision, decision: 'publish' }, 401)
  const trialRefusal = await api('payment_link.pricing', {
    link: invalidTrial.id, revision: (await paymentLink(invalidTrial)).pricingRevision, decision: 'publish',
  }, 409)
  assert.equal(trialRefusal.error, 'invalid_trial_end')
  assert.equal((await h.raw(invalidTrial.path)).status, 409)
  const head = await h.raw(path, { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(await head.text(), '')
  assert.equal(head.headers.get('cache-control'), 'no-store')
  const wrongOrigin = new URL(path, h.origin)
  wrongOrigin.hostname = 'localhost'
  assert.equal((await h.dispatch(new Request(wrongOrigin))).status, 403)
  assert.match((await h.raw(team.path)).headers.get('content-security-policy'), /frame-ancestors 'none'/)
  const refused = await h.raw(path, { method: 'POST' })
  assert.equal(refused.status, 405)
  assert.equal(refused.headers.get('allow'), 'GET, HEAD')

  browser = await chromium.launch()
  const operatorContext = await browser.newContext()
  await operatorContext.addCookies(owner.split(';').map(value => {
    const [name, ...rest] = value.trim().split('=')
    return { name, value: rest.join('='), url: h.origin }
  }))
  const operator = await operatorContext.newPage()
  const customerContext = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const merchant = await customerContext.newPage()
  const management = '/app/payment-links'
  await operator.goto(h.origin + management)
  const snippet = await operator.getByRole('textbox', { name: 'Embed code' }).inputValue()
  merchantServer = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Merchant</title>${snippet}`)
  })
  await once(merchantServer.listen(0, '127.0.0.1'), 'listening')
  await merchant.goto(`http://localhost:${merchantServer.address().port}/pricing`)
  const table = merchant.frameLocator('iframe[title=Pricing]')
  const teamRow = table.getByRole('row', { name: /Team & collaborators/ })
  const oldRow = table.getByRole('row', { name: /Legacy workspace/ })
  const trialRow = table.getByRole('row', { name: /Thirty-day trial/ })
  await expect(table.getByText('No offers are available right now.')).toBeVisible()

  async function toggle(link, label) {
    await operator.goto(h.origin + management)
    const publication = operator.locator('form[action="/app/do/payment_link.pricing"]')
      .filter({ has: operator.locator(`input[name=link][value="${link.id}"]`) })
    await Promise.all([operator.waitForNavigation(), publication.getByRole('button', { name: label, exact: true }).click()])
    assert.equal(new URL(operator.url()).searchParams.get('notice'), 'Saved.')
  }

  await toggle(team, 'Publish to pricing table')
  const oldUnpublished = await paymentLink(old)
  await toggle(old, 'Publish to pricing table')
  const oldPublished = await paymentLink(old)
  await merchant.reload()
  await expect(teamRow.getByRole('cell', { name: 'USD 39.00 / month', exact: true })).toBeVisible()
  await expect(oldRow.getByRole('cell', { name: 'USD 29.38 / month', exact: true })).toBeVisible()
  await expect(table.getByRole('table')).toHaveCSS('border-collapse', 'collapse')
  const spanish = await (await h.raw(path + '?language=es-US')).text()
  assert.match(spanish, /lang="es-US"/)
  assert.match(spanish, /39\.00 al mes/)
  const published = await (await h.raw(path)).text()
  assert.ok(!published.includes(privateLink.id) && !published.includes('Private offer'))
  assert.equal(edge.calls.length, 0)

  await toggle(old, 'Unpublish from pricing table')
  const stalePublish = await api('payment_link.pricing', {
    link: old.id, revision: oldUnpublished.pricingRevision, decision: 'publish',
  }, 409)
  assert.equal(stalePublish.error, 'stale')
  await merchant.reload()
  await expect(teamRow).toBeVisible()
  await expect(oldRow).toHaveCount(0)
  await toggle(old, 'Publish to pricing table')
  const staleUnpublish = await api('payment_link.pricing', {
    link: old.id, revision: oldPublished.pricingRevision, decision: 'unpublish',
  }, 409)
  assert.equal(staleUnpublish.error, 'stale')
  assert.equal((await paymentLink(old)).revision, oldUnpublished.revision)
  await merchant.reload()
  await expect(oldRow).toBeVisible()
  await api('price.retire', { price: legacy })
  const replacement = await api('price.create', { product: oldProduct, kind: 'flat', unit_amount: '31.00', taxable: true })
  await api('price.decide', { request: replacement.request, decision: 'approved', confirm_single: true })
  await merchant.reload()
  await expect(teamRow).toBeVisible()
  await expect(oldRow).toHaveCount(0)
  assert.equal((await h.raw(old.path)).status, 409)

  await toggle(rollingTrial, 'Publish to pricing table')
  const activeTrial = await paymentLink(rollingTrial)
  await api('payment_link.deactivate', { link: rollingTrial.id, revision: activeTrial.revision })
  await api('payment_link.activate', { link: rollingTrial.id, revision: (await paymentLink(rollingTrial)).revision, confirm: true })
  assert.equal((await paymentLink(rollingTrial)).pricingPublished, false)
  await merchant.reload()
  await expect(trialRow).toHaveCount(0)
  await toggle(rollingTrial, 'Publish to pricing table')
  await merchant.reload()
  await expect(trialRow).toBeVisible()
  assert.equal((await h.raw(rollingTrial.path)).status, 200)

  const popup = merchant.waitForEvent('popup')
  await teamRow.getByRole('link', { name: 'Choose Team & collaborators' }).click()
  const checkout = await popup
  assert.equal(new URL(checkout.url()).pathname, team.path)
  assert.equal(new URL(checkout.url()).origin, h.origin)
  await expect(checkout.getByRole('heading', { name: 'Team & collaborators' })).toBeVisible()
  await expect(checkout.getByText('USD 39.00', { exact: true })).toBeVisible()
  const signup = checkout.locator('form[action$="/start"]')
  await signup.locator('[name=name]').fill('Embed Customer')
  await signup.locator('[name=billing_email]').fill('embed@example.test')
  await signup.locator('[name=address]').fill('10 Synthetic Lane')
  await signup.locator('[name=confirm]').check()
  // Playwright page routes observe the first request in a redirect chain.
  // Intercept the browser's processor hop without changing Nectar's 303.
  const network = await customerContext.newCDPSession(checkout)
  await network.send('Fetch.enable', { patterns: [{ urlPattern: 'https://checkout.stripe.com/*' }] })
  network.on('Fetch.requestPaused', ({ requestId }) => network.send('Fetch.fulfillRequest', {
    requestId, responseCode: 200,
    responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }],
    body: Buffer.from('<h1>Simulated Stripe Checkout</h1>').toString('base64'),
  }))
  await Promise.all([checkout.waitForURL('https://checkout.stripe.com/**'), signup.getByRole('button').click()])
  const [providerCustomer] = edge.customers.values()
  const attempt = providerCustomer.metadata.nectar_payment_link_attempt
  const processorSession = edge.sessions.get(attempt).session
  assert.equal(providerCustomer.metadata.nectar_payment_link, team.id)
  assert.equal(processorSession.customer, providerCustomer.id)
  assert.equal(checkout.url(), processorSession.url)
  await expect(checkout.getByText('Simulated Stripe Checkout')).toBeVisible()

  edge.complete(attempt)
  const returnPath = `/pay-links/attempts/${attempt}`
  await checkout.goto(h.origin + returnPath)
  await Promise.all([checkout.waitForNavigation(), checkout.locator('form[action$="/finish"]').getByRole('button').click()])
  const state = await (await customerContext.request.get(h.origin + returnPath, { headers: { accept: 'application/json' } })).json()
  assert.equal(state.status, 'complete')
  const subscription = await api(`subscriptions/${state.subscription}`)
  assert.deepEqual(subscription.items.map(item => [item.price_id, item.quantity]), [[seat, 3]])
  await merchant.reload()
  await expect(teamRow).toHaveCount(0)
  await expect(trialRow).toBeVisible()

  // The same thirty-day trial runs through the end of a shorter monthly term.
  await h.advanceClock('2026-11-26T10:00:00Z')
  assert.equal((await h.raw(rollingTrial.path)).status, 409)
  await merchant.reload()
  await expect(table.getByText('No offers are available right now.')).toBeVisible()
  console.log('DEV-003 pricing table browser journey passed')
} finally {
  await browser?.close()
  if (merchantServer) await new Promise(resolve => merchantServer.close(resolve))
  await h.close()
}
