// A person who told any tool of the company to stop gets no letter from Nectar, and their own bill still comes. First as an
// agent carries the stops, then with the company's mail relay, where nobody carries anything.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { file, harness } from './harness.mjs'
import { relayBindings, saidStopElsewhere } from './business-relay.mjs'
import { pairedAgent } from './billing-summary.mjs'
import { totp } from './mfa.mjs'
import { applyPolicy } from './policy-helper.mjs'
import { accessToken } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'

const instant = '2026-10-22T10:00:00Z'

// Every sort of mail to a customer, sorted by hand. A person who said stop still gets the last two rows, and from the first
// only the answer to their own request for erasure; the archive copy goes to the company. A new sort of mail fails here until
// somebody has said what it is. The other files that send write to the company's own people.
const source = path => readFile(new URL(`../../src/nectar/${path}`, import.meta.url), 'utf8'), kinds = {}
for (const [, name, kind] of (await source('mail-kinds.ts')).matchAll(/^  (\w+): (null|'\w+'),$/gm)) (kinds[kind.replaceAll("'", '')] ??= []).push(name)
assert.deepEqual(kinds, {
  null: ['own_words', 'invoice_archive', 'credit_correction', 'usage_correction', 'usage_alert', 'trial_ending', 'winback', 'certificate_reminder', 'erasure_confirmation'],
  auth: ['portal_sign_in'],
  transactional: ['invoice', 'invoice_reminder', 'payment_receipt', 'payment_failed', 'card_failed', 'card_expiring', 'prepaid_refund', 'subscription_renewal', 'subscription_terms_changed', 'signup_terms', 'trial_terms'],
})
assert.match(await source('mail-kinds.ts'), /NO_LETTER: readonly CustomerMail\[\] = \['invoice_archive', 'erasure_confirmation'\]/)
const senders = []
for (const path of await readdir(new URL('../../src/nectar/', import.meta.url), { recursive: true })) {
  if (path.endsWith('.ts') && /operatorMail\(env\)/.test(await source(path))) senders.push(path)
}
assert.deepEqual(senders.sort(), ['declined-mail.ts', 'mail-kinds.ts', 'notes.ts', 'notification-mail.ts', 'report-mail.ts', 'signup-mail.ts', 'tax-nexus-mail.ts'],
  'declined-mail and signup-mail only ask whether mail is on')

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
  const letterFor = async (email, known) => {
    const customer = known ?? await customerFor(email)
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
    const { payment } = await api('payment.record', { customer, amount: '100', received_on: '2026-10-22', method: 'bank_transfer', reference: 'stops-' + invoice })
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

  // A grant holds the two calls only when it names them, and the one that reads does not write.
  const others = agent.resourceScopes.filter(scope => !scope.startsWith('stops:'))
  assert.equal(others.length, agent.resourceScopes.length - 2)
  const offered = async scope => (await agent.mcp('tools/list', {}, { token: await accessToken(agent, { scope }) })).result.tools.map(tool => tool.name).filter(name => name.includes('.stops.')).sort()
  assert.deepEqual([await offered(others.join(' ')), await offered('stops:read'), await offered('stops:write')], [[], ['nectar.stops.read'], ['nectar.stops.take']])
  for (const [name, scope] of [['nectar.stops.read', others.join(' ')], ['nectar.stops.take', others.join(' ')], ['nectar.stops.take', 'stops:read'], ['nectar.stops.read', 'stops:write']]) {
    const refused = await agent.tool(name, name.endsWith('take') ? { idempotency_key: randomUUID(), stops: [] } : {}, { token: await accessToken(agent, { scope }) })
    assert.ok(errorCode(refused) !== null || refused.status === 403, `${name} under another grant`)
  }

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
  assert.deepEqual(held.results.map(row => JSON.parse(row.detail)), [{ mail: 'trial_ending', saidAt: '2026-10-20T23:59:59.999Z' }], 'The record says why the letter did not go, without the words that an erasure must remove')
  assert.ok((await h.page(`/app/customers/${ada.customer}`, owner)).includes('None since Oct 20, 2026. They said stop: On the phone to the owner'), 'The customer page says when and where')

  // The same stop again, or an earlier one, changes nothing, and says so. Said again later, it takes the later time and comes
  // after every mark given out: another tool may have had a yes in between, and would go on writing.
  const mark = (await read()).mark, twice = { email: 'ada@cedar.example', at: '2026-10-21T08:00:00.000Z', said_to: 'Elsewhere, once more' }
  for (const at of ['2026-10-20', '2026-10-01']) assert.deepEqual(await take({ stops: [{ ...said, at, said_to: 'A list that came late' }] }), { taken: 0, already: 1, newer_yes: [], unreadable: [] })
  assert.deepEqual(await read({ since: mark }), { stops: [], mark, more: false, address_unknown: 0 })
  const both = await take({ stops: [twice, { email: 'cy@list.example', at: '2026-10-19', said_to: 'By letter' }] })
  assert.deepEqual([both.taken, both.already], [2, 0])
  const relisted = await read({ since: mark })
  assert.deepEqual([relisted.stops[0], relisted.stops.length, Number(relisted.mark) > Number(mark)], [twice, 2, true])
  assert.deepEqual((await read()).stops, relisted.stops, 'One stop for each person, with its later time')
  // A tool that still has the first time hears of the later one. The one that brought it does not hear it back.
  const round = async at => (await take({ stops: [{ ...twice, at }], since: mark })).stops.map(stop => stop.email)
  assert.deepEqual([await round('2026-10-20'), await round(twice.at)], [['ada@cedar.example', 'cy@list.example'], ['cy@list.example']])
  await assert.rejects(h.database.prepare("UPDATE nc_mail_stops SET said_at='2026-01-01T00:00:00.000Z',id=id+100 WHERE email='ada@cedar.example'").run(), /nectar_immutable/)

  // An old list of a thousand, with one more behind it, read in two pages.
  const old = Array.from({ length: 1000 }, (_, i) => ({ email: i ? `old-${i}@list.example` : "Pat.O'Brien@list.example", at: '2024-01-31', said_to: 'The list of the old tool' }))
  assert.equal((await take({ stops: old })).taken, 1000)
  const first = await read({ since: '0' }), second = await read({ since: first.mark })
  assert.deepEqual([first.stops.length, first.more, second.stops.length, second.more], [1000, true, 2, false])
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
  const later = await take({ stops: [{ ...twice, at: '2026-10-22T09:00:00Z' }] })
  assert.deepEqual([later.taken, later.already, (await read({ since: '0' })).address_unknown], [0, 1, 1], 'Said again after the erasure, it stays a mark without an address')
  await h.assertStorageExcludes(['ada@cedar.example'])
  h.mails.length = 0
  const back = await letterFor('ada@cedar.example')
  assert.equal((await back.send()).status, 'rejected')
  assert.equal(h.mails.length, 0)
  // An earlier version, put back for a while, erases without knowing of stops: it writes these two rows and no stop.
  const { id: olga } = await api('customer.create', { external_id: 'OLGA', name: 'Olga', billing_email: 'Olga@oak.example' })
  await api('contact.add', { customer: olga, name: 'Desk', email: 'desk@oak.example' })
  await take({ stops: ['olga@oak.example', 'desk@oak.example'].map(email => ({ ...said, email })) })
  await h.database.prepare("UPDATE nc_contacts SET name='',email='erased-'||id WHERE customer_id=?").bind(olga).run()
  await h.database.prepare("UPDATE nc_customers SET name='Erased customer',billing_email='',status='archived',erased_at=? WHERE id=?").bind(Date.parse(instant), olga).run()
  assert.equal((await read({ since: second.mark })).address_unknown, 2)
  assert.equal((await h.database.prepare("SELECT count(*) AS n FROM nc_mail_stops WHERE email LIKE '%@oak.example'").first()).n, 0, 'Their addresses go all the same')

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
  assert.equal(told.length, 1002)
  assert.deepEqual(told.at(-1), { email: 'cleo@list.example', at: '2026-10-21T09:00:00.000Z' })
  assert.ok(!JSON.stringify(told).includes('ada@'), 'An erased address is told to nobody')
  await tick()
  assert.equal(relay.list.told.flat().length, 1002, 'Each stop is told once')
  await take({ stops: [{ email: 'cleo@list.example', at: '2026-10-22T08:00:00Z', said_to: 'Another reply' }] })
  await tick(); await tick()
  assert.deepEqual(relay.list.told.flat().slice(1002), [{ email: 'cleo@list.example', at: '2026-10-22T08:00:00.000Z' }], 'Said again later, it is told again, once')

  relay.optedOut.add('eva@elm.example')
  relay.list.times.set('eva@elm.example', '2026-10-22T07:30:00.000Z')
  assert.equal((await eva.send()).status, 'rejected')
  assert.equal((await finn.send()).status, 'accepted')
  assert.equal(relay.calls.some(sent => sent.to === 'eva@elm.example'), false, 'Nectar asks before it writes')
  assert.deepEqual((await read({ since: second.mark })).stops.find(stop => stop.email === 'eva@elm.example'), { email: 'eva@elm.example', at: '2026-10-22T07:30:00.000Z', said_to: 'The company’s mail relay' })
  assert.equal((await billOf(eva.customer)).status, 'accepted')
  assert.deepEqual(relay.calls.map(sent => [sent.to, sent.kind]), [['finn@fir.example', null], ['eva@elm.example', 'transactional']])

  // Does the relay not answer the question, it still refuses the letter itself, and Nectar learns the stop from that.
  const hal = await letterFor('hal@hazel.example')
  relay.optedOut.add('hal@hazel.example')
  relay.list.down = true
  assert.equal((await hal.send()).status, 'rejected')
  assert.deepEqual([relay.calls.at(-1).to, relay.calls.at(-1).status], ['hal@hazel.example', 403])
  relay.list.down = false
  assert.ok((await read({ since: second.mark })).stops.some(stop => stop.email === 'hal@hazel.example'))

  // Two customers moved in from an old service and one from here get one of each: Harbor said nothing, Atlas and Gus told
  // another tool to stop.
  const files = {}
  for (const name of ['manifest', 'customers', 'products', 'prices', 'subscriptions', 'invoices', 'meters'])
    files[name] = file(`${name}.json`, await readFile(new URL(`../fixtures/stripe/${name}.json`, import.meta.url)), 'application/json')
  await api('import.apply', { ...files, fingerprint: (await api('import.preview', files)).fingerprint })
  await customerFor('gus@gum.example')
  const emails = ['billing@atlas-freight.example', 'gus@gum.example', 'ap@harbor-analytics.example'], book = await api('customers')
  const people = emails.map(email => book.find(row => row.billing_email === email))
  assert.deepEqual(people.map(row => row.origin === 'import'), [true, false, true])
  await saidStopElsewhere(h, emails[0], emails[1])
  const configure = async (kind, words) => {
    const { revision } = (await api('billing-notices')).settings.find(row => row.kind === kind), change = { kind, sender: 'nectar', revision, confirm: true, ...words }
    return kind === 'invoice_issued' ? applyPolicy(h, owner, 'billing.notice.configure', change) : api('billing.notice.configure', change)
  }
  await api('portal.configure', { hosts: [h.origin], parents: [], brand_name: 'Cedar Billing' })
  const meter = (await api('meter.create', { code: 'stop-calls', name: 'API calls', unit_label: 'calls' })).id
  const calls = (await api('price.create', { product: (await api('product.create', { code: 'stop-calls', name: 'Cedar calls' })).id, kind: 'unit', meter, unit_amount: '0.01', taxable: false })).id
  await configure('invoice_issued')
  const before = relay.calls.length
  for (const { id, billing_email } of people) {
    await configure('payment_receipt', { language: 'en', subject: 'Thank you for {invoice}', body: '{merchant} received {amount} for {invoice} on {date}. Have you seen our new plans?' })
    await billOf(id)
    await configure('payment_receipt', { language: 'en' })
    await billOf(id)
    await (await letterFor(billing_email, id)).send()
    await api('exemption.claim', { customer: id, state: 'CA' })
    await api('subscription.create', { customer: id, start_date: '2026-10-01', price: [calls] })
    const { token } = await api('portal.session.issue', { customer: id, origin: h.origin, audience: 'hosted' })
    assert.equal((await h.raw(`/portal/usage-alerts?session=${encodeURIComponent(token)}`, { body: { meter, threshold: '10' }, headers: { accept: 'application/json' } })).status, 200)
    assert.equal((await h.raw('/portal/sign-in', { form: new URLSearchParams({ email: billing_email }) })).status, 202)
  }
  await api('usage.submit', { events: people.map(row => ({ event_id: `stop-calls-${row.id}`, customer: row.external_id, meter: 'stop-calls', quantity: '11', occurred_at: instant })) })
  await applyPolicy(h, owner, 'certificate.policy', { enabled: true })
  await tick(); await tick()
  assert.equal((await h.raw(`/cdn-cgi/local/scheduled?time=${Date.parse(instant)}&cron=${encodeURIComponent('0 14 * * *')}`)).status, 200)
  const got = email => relay.calls.slice(before).filter(sent => sent.to === email).map(sent => `${sent.kind}: ${sent.subject.replace(/CD-\d+/, 'N')}`).sort()
  const own = ['auth: Sign in to billing', 'transactional: Paid invoice N from Cedar Software Inc', 'transactional: Paid invoice N from Cedar Software Inc', 'transactional: Payment recorded for invoice N']
  const letters = ['null: CA exemption certificate missing', 'null: Thank you for N', 'null: Usage alert: limit reached', 'null: Your trial ends on October 29, 2026']
  assert.deepEqual(emails.map(got), [own, own, [own[0], ...letters, ...own.slice(1)]])
  console.log('Stops said to other tools passed: letters held, bills sent, by an agent and by the relay, also for customers moved in')
} finally {
  await h.close()
}
