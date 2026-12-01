import assert from 'node:assert/strict'
import { seedPortalRecords } from './portal-sessions.mjs'

export async function portalSignInFlow(h, owner) {
  const instant = Date.parse('2026-10-21T09:00:00Z')
  const at = offset => h.advanceClock(new Date(instant + offset).toISOString())
  await at(0)
  const { customers, invoices, invoice } = await seedPortalRecords(h, owner)
  const [northwind, pinecrest, larch] = customers
  const primary = 'port005-nw@example.test', spanish = 'billing-contact@example.test'
  const larchEmail = 'port005-empty@example.test'
  const signIn = '/portal/sign-in', confirm = `${signIn}/confirm`
  const form = (path, fields, headers) => h.raw(path, { form: new URLSearchParams(fields), headers })
  const request = (email, headers) => form(signIn, { email }, headers)
  const redeem = (token, headers) => form(confirm, { token }, headers)
  const outbox = async () => (await h.developmentOutbox()).map(capture => capture.message)
  async function mailLink(address) {
    const message = (await outbox()).find(mail => mail.to.includes(address))
    assert.ok(message, 'the local outbox captured the email to the billing address')
    assert.deepEqual(message.to, [address])
    const href = message.text.split('\n').at(-1), link = new URL(href)
    assert.equal(link.origin, h.origin)
    assert.equal(link.pathname, confirm)
    assert.ok(message.html.includes(`href="${href}"`), 'the HTML and plain-text email use the same link')
    return { message, path: link.pathname + link.search, token: link.searchParams.get('token') }
  }
  const configure = () => h.api('portal.configure', owner, { hosts: [h.origin, 'https://billing.example.test'], parents: [] })
  const addContact = (customer, email, role) => h.api('contact.add', owner, { customer, email, role, name: 'Billing team' })
  await addContact(pinecrest, spanish, 'billing')
  await addContact(northwind, primary, 'billing')
  await addContact(northwind, 'technical@example.test', 'technical')
  await addContact(northwind, 'shared@example.test', 'billing')
  await addContact(pinecrest, 'shared@example.test', 'billing')
  const outboundBefore = h.mails.length
  h.vars.MAIL_PROVIDER = 'development'
  delete h.vars.MAIL_FROM
  await at(0)

  assert.equal((await request(primary)).status, 403, 'unconfigured hosts cannot send sign-in mail')
  await configure()
  const entry = await h.raw('/portal')
  assert.equal(entry.status, 401)
  assert.match(await entry.text(), /<form[^>]+action="\/portal\/sign-in"/)
  assert.match(await h.page(signIn), /Billing email address/)
  assert.equal((await request(primary, { origin: 'https://billing.example.test' })).status, 403)
  assert.equal((await form(signIn, { email: primary, customer: pinecrest })).status, 400)
  const accepted = await request(primary.toUpperCase())
  assert.equal(accepted.status, 202)
  const acceptedBody = await accepted.text()
  for (const address of [primary, 'unknown@example.test', 'technical@example.test', 'shared@example.test']) {
    const result = await request(address)
    assert.equal(result.status, 202)
    assert.equal(await result.text(), acceptedBody, 'request response does not disclose eligibility')
  }
  assert.equal((await outbox()).length, 1, 'duplicate, unknown, nonbilling and ambiguous requests send no mail')
  const link = await mailLink(primary)
  assert.match(link.message.text.split('\n')[0], /10 minutes/)
  const preview = await h.raw(link.path)
  assert.equal(preview.status, 200)
  assert.equal(preview.headers.get('cache-control'), 'no-store')
  assert.equal(preview.headers.get('referrer-policy'), 'strict-origin')
  assert.ok((await preview.text()).includes('Open billing portal'))
  assert.equal((await h.raw(link.path, { method: 'HEAD' })).status, 200, 'mail previews do not spend the link')
  assert.equal((await h.dispatch(new Request(`https://billing.example.test${link.path}`))).status, 401, 'even another approved host cannot use the link')
  assert.equal((await redeem(link.token, { origin: 'https://billing.example.test' })).status, 403)
  assert.equal((await form(confirm, { token: link.token, customer: pinecrest })).status, 400)
  assert.equal((await h.raw(`/portal?session=${encodeURIComponent(link.token)}`)).status, 401, 'email token is not a portal session')

  const results = await Promise.all([redeem(link.token), redeem(link.token)])
  assert.deepEqual(results.map(response => response.status).sort(), [303, 401], 'concurrent redemption issues one session')
  const opened = new URL(results.find(response => response.status === 303).headers.get('location'), h.origin)
  assert.equal(opened.pathname, '/portal')
  const session = opened.search
  const home = await h.raw(opened.pathname + session)
  assert.equal(home.status, 200)
  const html = await home.text()
  assert.ok(html.includes('Northwind Robotics') && !html.includes('Pinecrest Labs'), 'customer overview stays scoped')
  const data = await (await h.raw(`/portal/data${session}`)).json()
  assert.deepEqual(data.invoices.map(row => row.id), [invoice.id])
  assert.equal((await h.raw(`/portal/invoices/${invoice.id}${session}`)).status, 200)
  const foreign = invoices.find(row => row.customer_id === pinecrest)
  assert.equal((await h.raw(`/portal/invoices/${foreign.id}${session}`)).status, 404)
  assert.equal((await redeem(link.token)).status, 401, 'replayed email cannot create another session')
  assert.equal((await h.raw(link.path)).status, 401)
  assert.ok(!JSON.stringify(await h.api('audit', owner)).includes(link.token), 'raw login link stays out of the audit')

  assert.equal((await request(spanish)).status, 202)
  const spanishLink = await mailLink(spanish)
  assert.match(spanishLink.message.subject, /facturación/)
  const translated = await h.raw(spanishLink.path)
  assert.equal(translated.status, 200)
  assert.ok((await translated.text()).includes('lang="es-US"'))
  const spanishSession = new URL((await redeem(spanishLink.token)).headers.get('location'), h.origin).search
  const spanishData = await (await h.raw(`/portal/data${spanishSession}`)).json()
  assert.deepEqual(spanishData.invoices.map(row => row.id), [foreign.id], 'a listed billing contact reaches only their own invoices')
  assert.equal((await h.raw(`/portal/invoices/${invoice.id}${spanishSession}`)).status, 404)

  assert.equal((await request(larchEmail)).status, 202)
  const expired = await mailLink(larchEmail)
  await at(10 * 60_000)
  assert.equal((await h.raw(expired.path)).status, 401, 'link expires at its exact deadline')
  assert.equal((await redeem(expired.token)).status, 401)
  assert.equal((await h.raw(`/portal/data${session}`)).status, 200, 'the existing session has its own lifetime')
  await at(15 * 60_000)
  const elapsedSession = await h.raw(`/portal${session}`)
  assert.equal(elapsedSession.status, 401)
  assert.ok((await elapsedSession.text()).includes('Request a new sign-in link'))

  assert.equal((await request(larchEmail)).status, 202)
  const stale = await mailLink(larchEmail)
  assert.ok(stale.token !== expired.token, 'a fresh request creates a different link')
  const customer = await h.api(`customers/${larch}`, owner)
  await h.api('customer.update', owner, { customer: larch, revision: customer.revision, name: customer.name, billing_email: 'new-larch@example.test' })
  await addContact(pinecrest, larchEmail, 'billing')
  assert.equal((await redeem(stale.token)).status, 401, 'a removed billing address loses its outstanding proof')
  assert.equal((await request('new-larch@example.test')).status, 202)
  const policyLink = await mailLink('new-larch@example.test')
  await configure()
  assert.equal((await redeem(policyLink.token)).status, 401, 'reconfigured portal authority invalidates old links')
  assert.equal(h.mails.length, outboundBefore, 'development sign-in used the local outbox without external delivery')

  h.vars.MAIL_PROVIDER = 'resend'
  h.vars.MAIL_FROM = 'auth@example.test'
  await at(15 * 60_000)
  h.mailResponses.push({ to: primary, status: 503, body: { message: 'temporarily unavailable' } })
  const uncertain = await request(primary)
  assert.equal(uncertain.status, 202)
  assert.equal(await uncertain.text(), acceptedBody)
  const attempted = new URL(h.mails.at(-1).text.split('\n').at(-1))
  assert.equal((await redeem(attempted.searchParams.get('token'))).status, 401, 'an unconfirmed mail attempt cannot sign in')
}
