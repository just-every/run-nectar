// A person who told any tool of the company to stop gets no letter from Nectar, and their own bill still comes. First as an
// agent carries the stops, then with the company's mail relay, where nobody carries anything.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { harness } from './harness.mjs'
import { relayBindings } from './business-relay.mjs'
import { pairedAgent } from './billing-summary.mjs'
import { totp } from './mfa.mjs'
import { applyPolicy } from './policy-helper.mjs'
import { accessToken } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'

const instant = '2026-10-22T10:00:00Z'
const h = await harness({ localTime: instant, settings: { MAIL_PROVIDER: 'resend' } })

try {
  assert.equal((await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Nectar Owner' } })).status, 303)
  const signedIn = await h.raw('/auth/owner-signin', { body: { token: await h.mintOwnerSignIn() } })
  const owner = signedIn.headers.getSetCookie().map(line => line.split(';')[0]).join('; ')
  const api = (path, body, status) => h.api(path, owner, body, status)
  await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
  await api('business.configure', { legal_name: 'Cedar Software Inc', timezone: 'America/Los_Angeles', invoice_prefix: 'CD', payment_terms_days: 30 })
  const factor = await api('mfa.totp.start', {})
  await api('mfa.totp.confirm', { factor: factor.factor, code: totp(factor.secret, Date.parse(instant)) })
  await applyPolicy(h, owner, 'tax.declare', { tax_jurisdiction: 'CA', tax_mode: 'no_tax', tax_note: 'Synthetic' })
  await api('tax.review', { revision: (await api('business')).revision })
  for (const kind of ['trial_ending', 'payment_receipt']) {
    const { revision } = (await api('billing-notices')).settings.find(row => row.kind === kind)
    await api('billing.notice.configure', { kind, sender: 'nectar', revision, confirm: true, ...(kind === 'payment_receipt' ? { language: 'en' } : {}) })
  }
  const product = (await api('product.create', { code: 'stops', name: 'Cedar workspace' })).id
  const price = (await api('price.create', { product, kind: 'flat', unit_amount: '100', taxable: false })).id
  const customerFor = async email => (await api('customer.create', { external_id: email.replace('@', '-at-'), name: email.split('@')[0], billing_email: email, language: 'en' })).id
  /** A letter the owner prepared: the trial ends soon. */
  const letterFor = async email => {
    const customer = await customerFor(email)
    const { id: subscription } = await api('subscription.create', { customer, start_date: '2026-10-22', trial_end: '2026-10-29', trial_payment: 'none', price: [price] })
    const letter = await api('billing.notice.prepare', { kind: 'trial_ending', subscription, confirm: true })
    return { customer, send: () => api('billing.notice.send', { notice: letter.id, basis_hash: letter.basis, confirm: true }) }
  }
  /** Their own bill and its receipt. */
  const billOf = async customer => {
    const { id: subscription } = await api('subscription.create', { customer, start_date: '2026-09-01', price: [price] })
    const run = await api('billrun.prepare', { period: '2026-09' })
    const invoice = (await api(`runs/${run.id}`)).invoices.find(row => row.subscription_id === subscription).id
    await api('invoice.approve', { invoice, acknowledge: true })
    await api('invoice.finalise', { invoice, issue_date: '2026-10-22' })
    const { payment } = await api('payment.record', { customer, amount: '100', received_on: '2026-10-22', method: 'bank_transfer', reference: 'stops-' + customer })
    await api('payment.allocate', { payment, invoice, amount: '100' })
    const receipt = await api('billing.notice.prepare', { kind: 'payment_receipt', invoice, confirm: true })
    return api('billing.notice.send', { notice: receipt.id, basis_hash: receipt.basis, confirm: true })
  }
  const to = () => h.mails.map(mail => [mail.to].flat()[0])
  const agent = await pairedAgent(h, owner)
  const call = async (name, args, scope) => {
    const response = await agent.tool(name, args, { token: await accessToken(agent, { scope }) })
    assert.equal(errorCode(response), null, JSON.stringify(response))
    return response.result.structuredContent
  }
  const take = args => call('nectar.stops.take', { idempotency_key: randomUUID(), ...args }, 'stops:write'), read = (args = {}) => call('nectar.stops.read', args, 'stops:read')

  const none = await read()
  assert.deepEqual(none, { stops: [], mark: '0', more: false, address_unknown: 0 })
  assert.deepEqual(await take({ stops: [] }), { taken: 0, already: 0, newer_yes: [], unreadable: [] })

  // The letter is prepared and approved before the stop arrives, in another spelling and twice.
  const ada = await letterFor('ada@cedar.example'), ben = await letterFor('ben@birch.example')
  const said = { email: 'Ada Reed <ADA@Cedar.Example>', at: '2026-10-20', said_to: 'On the phone to the owner' }
  assert.deepEqual(await take({ stops: [said, { ...said, email: 'mailto:ada@cedar.example' }, { ...said, email: 'no address' }, { ...said, email: 'x@y.example', at: 'last week' }], since: none.mark }),
    { taken: 1, already: 0, newer_yes: [], unreadable: [{ row: 2, why: 'address' }, { row: 3, why: 'day' }], stops: [], mark: '1', more: false, address_unknown: 0 })
  assert.equal((await ada.send()).status, 'rejected')
  assert.equal((await ben.send()).status, 'accepted')
  assert.deepEqual(to(), ['ben@birch.example'], 'Only the person who did not say stop gets the letter')
  assert.equal((await billOf(ada.customer)).status, 'accepted', 'Their own receipt still goes')
  assert.deepEqual(to(), ['ben@birch.example', 'ada@cedar.example'])
  const held = await h.database.prepare("SELECT detail FROM nc_audit WHERE action='mail.letter.held'").all()
  assert.deepEqual(held.results.map(row => JSON.parse(row.detail)), [{ mail: 'trial_ending', saidAt: '2026-10-20T23:59:59.999Z', saidTo: 'On the phone to the owner' }], 'The record says why the letter did not go')
  assert.ok((await h.page(`/app/customers/${ada.customer}`, owner)).includes('None since Oct 20, 2026. They said stop: On the phone to the owner'), 'The customer page says when and where')

  // The same stop again, later or earlier, changes nothing, and says so.
  const again = await take({ stops: [{ ...said, email: 'ada@cedar.example', at: '2026-10-21T08:00:00Z', said_to: 'Elsewhere' }] })
  assert.deepEqual([again.taken, again.already], [0, 1])
  assert.deepEqual((await read()).stops, [{ email: 'ada@cedar.example', at: '2026-10-20T23:59:59.999Z', said_to: 'On the phone to the owner' }])

  // An old list of a thousand, with one more behind it, read in two pages.
  const old = Array.from({ length: 1000 }, (_, i) => ({ email: i ? `old-${i}@list.example` : "Pat.O'Brien@list.example", at: '2024-01-31', said_to: 'The list of the old tool' }))
  assert.equal((await take({ stops: old })).taken, 1000)
  const first = await read({ since: '0' }), second = await read({ since: first.mark })
  assert.deepEqual([first.stops.length, first.more, second.stops.length, second.more], [1000, true, 1, false])
  assert.deepEqual((await read({ since: second.mark })).stops, [])
  const unknown = await agent.tool('nectar.stops.read', { since: 'yesterday' }, { token: await accessToken(agent, { scope: 'stops:read' }) })
  assert.match(JSON.stringify(unknown), /stop_mark_unknown/)

  // Erased: the address goes, the stop stays.
  const removal = await api('erasure.request', { customer: ada.customer })
  await api('erasure.verify', { request: removal.id, reason: 'Independently verified synthetic identity', evidence: { filename: 'identity.txt', base64: Buffer.from('Synthetic erasure evidence').toString('base64'), type: 'text/plain' } })
  await api('erasure.approve', { request: removal.id, confirm: true })
  const after = await read({ since: '0' })
  assert.deepEqual([after.address_unknown, after.stops.some(stop => stop.email.startsWith('ada'))], [1, false])
  await h.assertStorageExcludes(['ada@cedar.example'])
  h.mails.length = 0
  const back = await letterFor('ada@cedar.example')
  assert.equal((await back.send()).status, 'rejected')
  assert.equal(h.mails.length, 0)

  // With the company's relay nobody carries anything. While it is down nothing is lost, and each stop keeps its own time.
  const { relay } = h, tick = async () => assert.equal((await h.raw(`/cdn-cgi/local/scheduled?time=${Date.parse(instant)}&cron=${encodeURIComponent('* * * * *')}`)).status, 200)
  await h.setBindings(relayBindings)
  const eva = await letterFor('eva@elm.example'), finn = await letterFor('finn@fir.example')
  Object.assign(relay.list, { on: true, down: true })
  await take({ stops: [{ email: 'cleo@list.example', at: '2026-10-21T09:00:00Z', said_to: 'A reply to an offer' }] })
  await tick()
  assert.equal(relay.list.told.length, 0)
  relay.list.down = false
  await tick()
  await tick()
  const told = relay.list.told.flat()
  assert.equal(told.length, 1001)
  assert.deepEqual(told.at(-1), { email: 'cleo@list.example', at: '2026-10-21T09:00:00.000Z' })
  assert.ok(!JSON.stringify(told).includes('ada@'), 'An erased address is told to nobody')
  await tick()
  assert.equal(relay.list.told.flat().length, 1001, 'Each stop is told once')

  relay.optedOut.add('eva@elm.example')
  relay.list.times.set('eva@elm.example', '2026-10-22T07:30:00.000Z')
  assert.equal((await eva.send()).status, 'rejected')
  assert.equal((await finn.send()).status, 'accepted')
  assert.equal(relay.calls.some(sent => sent.to === 'eva@elm.example'), false, 'Nectar asks before it writes')
  assert.deepEqual((await read({ since: second.mark })).stops.find(stop => stop.email === 'eva@elm.example'), { email: 'eva@elm.example', at: '2026-10-22T07:30:00.000Z', said_to: 'The company’s mail relay' })
  assert.equal((await billOf(eva.customer)).status, 'accepted')
  assert.deepEqual(relay.calls.map(sent => [sent.to, sent.kind]), [['finn@fir.example', null], ['eva@elm.example', 'transactional']])
  console.log('Stops said to other tools passed: letters held, bills sent, by an agent and by the relay')
} finally {
  await h.close()
}
