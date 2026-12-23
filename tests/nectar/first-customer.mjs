// NEC-14 and PAY-006: an agent takes a new installation to its first paying
// customer through the public doors. Only the Stripe network edge is faked.
import assert from 'node:assert/strict'
import { accessToken } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { schemaErrors } from '../../src/modules/agent-door/conformance/schema.mjs'
import { pairedAgent } from './billing-summary.mjs'
import { collectionBatchJourney } from './collection-batch.mjs'
import { existingCustomerFlow } from './existing-customer.mjs'
import { paidElsewhereFlow } from './paid-elsewhere.mjs'
import { agentMailFlow } from './agent-mail.mjs'
import { brisbaneFirstBill } from './first-bill.mjs'
import { runIsolated } from './isolated.mjs'
import { joinedBillsFlow } from './joined-bills.mjs'
import { liveLinksFlow, liveStripe } from './live-links.mjs'
import { totp } from './mfa.mjs'
import { paidAndReturnedFlow } from './paid-and-returned.mjs'
import { plannedBillsFlow } from './planned-bills.mjs'
import { paymentLinksEdge } from './payment-links.mjs'
import { ordersReceiver } from './webhook-orders.mjs'

const localTime = '2026-10-26T10:00:00Z', instant = Date.parse(localTime), created = instant / 1000
let edge, live, orders

/** Off-session charges and refunds beside the hosted checkout edge; `now` dates them in Unix seconds. */
export function firstCustomerEdge(now = () => created) {
  const links = paymentLinksEdge(), intents = new Map(), charges = new Map(), refunds = new Map(), writes = []
  let decline = false, loseRefund = false
  const charge = id => charges.get(id) ?? [...links.sessions.values()].find(row => row.charge?.id === id)?.charge
  const fetch = async request => {
    const url = new URL(request.url), path = url.pathname.slice(3), post = request.method === 'POST', id = path.split('/').at(-1)
    if (url.hostname !== 'api.stripe.com') return links.fetch(request)
    if (post && path === '/payment_intents') {
      const form = new URLSearchParams(await request.text()), n = intents.size + 1, amount = Number(form.get('amount'))
      const metadata = Object.fromEntries([...form].filter(([name]) => name.startsWith('metadata[')).map(([name, value]) => [name.slice(9, -1), value]))
      const intent = { object: 'payment_intent', id: `pi_direct_${n}`, created: now(), livemode: false, currency: 'usd', customer: form.get('customer'), payment_method: form.get('payment_method'),
        status: 'succeeded', amount, amount_received: amount, latest_charge: `ch_direct_${n}`, metadata }
      intents.set(intent.id, intent); writes.push(['charge', amount])
      if (decline) {
        decline = false
        Object.assign(intent, { status: 'requires_payment_method', payment_method: null, amount_received: 0, latest_charge: null,
          last_payment_error: { code: 'card_declined', decline_code: 'insufficient_funds', payment_method: { id: form.get('payment_method') } } })
        return Response.json({ error: { type: 'card_error', payment_intent: intent } }, { status: 402 })
      }
      charges.set(intent.latest_charge, { object: 'charge', id: intent.latest_charge, payment_intent: intent.id, customer: intent.customer, payment_method: intent.payment_method, livemode: false,
        currency: 'usd', status: 'succeeded', paid: true, captured: true, amount, amount_captured: amount, amount_refunded: 0, refunded: false, disputed: false, created: now() })
      return Response.json(intent)
    }
    if (post && path === '/refunds') {
      const form = new URLSearchParams(await request.text()), n = refunds.size + 1, amount = Number(form.get('amount')), paid = charge(form.get('charge'))
      paid.amount_refunded += amount; writes.push(['refund', amount])
      const refund = { object: 'refund', id: `re_${n}`, charge: paid.id, payment_intent: paid.payment_intent, amount, currency: 'usd', status: 'succeeded', created: now(), balance_transaction: `txn_${n}`,
        metadata: Object.fromEntries([...form].filter(([name]) => name.startsWith('metadata[')).map(([name, value]) => [name.slice(9, -1), value])) }
      refunds.set(refund.balance_transaction, refund)
      if (loseRefund) { loseRefund = false; throw Error('Synthetic lost refund reply') }
      return Response.json(refund)
    }
    if (path === '/refunds') return Response.json({ object: 'list', has_more: false, data: [...refunds.values()].filter(row => row.charge === url.searchParams.get('charge')) })
    if (path === '/payment_intents/search') return Response.json({ object: 'search_result', has_more: false, data: [...intents.values()] })
    if (path === '/payment_intents') return Response.json({ object: 'list', has_more: false, data: [...intents.values()] })
    if (intents.has(id)) return Response.json(intents.get(id))
    if (path === '/charges' && intents.has(url.searchParams.get('payment_intent')))
      return Response.json({ object: 'list', has_more: false, data: [...charges.values()].filter(row => row.payment_intent === url.searchParams.get('payment_intent')) })
    if (path.startsWith('/charges/')) return Response.json(charge(id))
    if (refunds.has(id)) return Response.json({ object: 'balance_transaction', id, type: 'refund', amount: -refunds.get(id).amount, currency: 'usd', source: refunds.get(id).id, status: 'available' })
    return links.fetch(request)
  }
  return { ...links, fetch, writes, declineNext: () => { decline = true }, loseNextRefund: () => { loseRefund = true } }
}

export const harnessOptions = () => {
  edge = firstCustomerEdge(); live = liveStripe(edge.fetch)
  orders = ordersReceiver()
  return { stripeFetch: live.fetch, webhookFetch: orders.fetch, stripeSecret: 'synthetic-nectar-1', localTime }
}

export async function firstCustomerFlow(h, owner) {
  const own = (path, body, status) => h.api(path, owner, body, status)
  await h.advanceClock(localTime)
  const agent = await pairedAgent(h, owner), token = await accessToken(agent, { scope: agent.resourceScopes.join(' ') })
  const tools = new Map((await agent.mcp('tools/list', {}, { token })).result.tools.map(tool => [tool.name, tool]))
  const read = async (name, args = {}) => {
    const response = await agent.tool(name, args, { token })
    assert.equal(errorCode(response), null, name)
    assert.deepEqual(schemaErrors(tools.get(name).outputSchema, response.result.structuredContent), [])
    return response.result.structuredContent
  }
  const status = () => read('nectar.setup.status')
  const steps = async () => (await status()).next.map(({ step, who }) => [step, who])

  // The status names each remaining step, its owner and its door.
  assert.deepEqual(await steps(), [['issue_prepare_credential', 'owner'], ['prepare_offer', 'agent']])
  assert.doesNotMatch(JSON.stringify(await status()), /synthetic-nectar-1/, 'The status never shows the processor key')
  await h.setBindings({ STRIPE_BILLING_SECRET: '' })
  const missing = await status()
  assert.equal(missing.paymentProviderKey, 'missing')
  assert.match(missing.next.find(step => step.step === 'connect_stripe').how, /STRIPE_BILLING_SECRET.*sk_test_/)
  await h.setBindings({ STRIPE_BILLING_SECRET: 'sk_live_synthetic' })
  assert.deepEqual([(await status()).paymentProviderKey, (await steps())[0]], ['live_mode', ['turn_on_live_links', 'owner']])
  await h.setBindings({ STRIPE_BILLING_SECRET: 'synthetic-nectar-1' })

  const issued = await own('credential.issue', { name: 'First customer agent', scopes: ['prepare'] })
  const bearer = { bearer: issued.key }, api = (path, body, code) => h.api(path, bearer, body, code)
  assert.deepEqual(await steps(), [['prepare_offer', 'agent']])
  // A refused write names the door that carries it.
  for (const action of ['product.create', 'price.create', 'payment_link.create']) assert.match((await api(action, {}, 403)).next, /proposal\.create.*payment_link/)
  assert.deepEqual((await api('proposal.create', { kind: 'offer', title: 'Pro', payload: {} }, 400)).detail.kinds.includes('amendment'), true)

  const propose = (payload, code) => api('proposal.create', { kind: 'amendment', title: 'Offer', payload: { payment_link: true, ...payload } }, code)
  const plan = { name: 'Pro signup', months: 1, auto_renew: true, notice_days: 7, uplift_percent: '0',
    new_product: { code: 'pro', name: 'Pro', description: 'Shared reports', kind: 'flat', unit_amount: '49.00', taxable: false, features: ['reports'], billing_timing: 'advance' } }
  for (const [payload, error] of [
    [{ ...plan, new_product: { ...plan.new_product, taxable: undefined } }, 'missing_taxable'],
    [{ ...plan, auto_renew: undefined }, 'missing_auto_renew'],
    [{ ...plan, new_product: { ...plan.new_product, price: 'chosen-id' } }, 'unexpected_input'],
    [{ ...plan, totalCents: 1 }, 'unexpected_input'],
    [{ name: 'Nothing', months: 1, auto_renew: true, notice_days: 7, uplift_percent: '0' }, 'new_product_or_prices_required'],
    [{ name: 'Mixed', kind: 'one_time', amount: '50', description: 'Seat', taxable: false, months: 1 }, 'unexpected_input'],
    [{ name: 'Tiny', kind: 'one_time', amount: '0.10', description: 'Seat', taxable: false }, 'payment_link_one_time_terms_invalid'],
  ]) assert.equal((await propose(payload, 400)).error, error)
  // The refusal names the field, so an agent does not guess which one it was.
  assert.deepEqual((await propose({ ...plan, billing_timing: 'advance' }, 400)).detail, { fields: ['billing_timing'] })

  const offer = await propose(plan)
  assert.deepEqual([offer.impact.offer.terms.totalCents, offer.impact.offer.creates.product], [4900, 'pro'])
  assert.equal(offer.impact.offer.terms.items[0].description, 'Pro · Monthly')
  assert.deepEqual([(await api('catalog')).products, await own('payment-links')], [[], []], 'Preparation writes no product and no link')
  assert.deepEqual(await status().then(value => [value.offerAwaitingApproval, value.next[0].where]), [true, `/app/proposals/${offer.id}`])

  // Only the owner approves, with a fresh factor and an explicit sole approval.
  const decide = (proposal, extra = {}, code) => own('proposal.decide', { proposal, decision: 'approved', ...extra }, code)
  assert.equal((await api('proposal.decide', { proposal: offer.id, decision: 'approved' }, 403)).error, 'forbidden')
  assert.match((await decide(offer.id, {}, 403)).next, /\/app\/security/)
  const factor = await own('mfa.totp.start', {})
  await own('mfa.totp.confirm', { factor: factor.factor, code: totp(factor.secret, instant) })
  await h.setBindings({ STRIPE_BILLING_SECRET: '' })
  const keyless = await decide(offer.id, { confirm_single: true }, 409)
  assert.equal(keyless.error, 'stripe_secret_required'); assert.match(keyless.next, /STRIPE_BILLING_SECRET/)
  await h.setBindings({ STRIPE_BILLING_SECRET: 'synthetic-nectar-1' })
  edge.setLive(true)
  assert.equal((await decide(offer.id, { confirm_single: true }, 409)).error, 'payment_link_test_mode_required')
  edge.setLive(false)
  assert.equal((await decide(offer.id, {}, 409)).error, 'single_confirmation_required')
  assert.deepEqual((await api('catalog')).products, [], 'A refused approval leaves no product behind')
  const page = await (await h.raw(`/app/proposals/${offer.id}`, { cookie: owner })).text()
  assert.match(page, /name="confirm_single"/); assert.match(page, /\$49\.00/)
  assert.match(page, /described as “Shared reports”,\s+and its first price, USD 49\.00 flat/, 'The approver reads the exact catalog entry')
  // Two approvals at once create one product and one link.
  const both = await Promise.all([1, 2].map(async () => (await h.raw('/api/nectar/proposal.decide', { cookie: owner, body: { proposal: offer.id, decision: 'approved', confirm_single: true } })).json()))
  const approved = both.find(value => value.link)
  assert.equal(both.filter(value => value.link).length, 1, JSON.stringify(both))
  assert.equal((await own('payment-links')).length, 1)
  assert.equal(approved.linkStatus, 'active')
  assert.equal((await decide(offer.id, { confirm_single: true }, 409)).error, 'already_decided')
  assert.equal((await propose(plan, 409)).error, 'code_in_use')
  const prices = (await api('catalog')).prices
  assert.deepEqual(prices.map(row => [row.id, row.version, row.unit_amount, row.billing_timing]), [[approved.price, 1, '49.00', 'advance']])

  // The agent reads the link it can hand to a buyer.
  const link = async id => (await api(`proposals/${id}`)).paymentLink
  const open = await link(offer.id)
  assert.deepEqual([open.status, open.url, open.uses], ['active', `${h.origin}/pay-links/${approved.link}`, 0])
  assert.equal((await status()).paymentLinkUrl, open.url)
  assert.deepEqual(await steps(), [['share_link', 'buyer']])

  const visit = async (id, email, source = {}) => {
    const shown = await (await h.raw(`/pay-links/${id}`, { headers: { accept: 'application/json' } })).json()
    const response = await h.raw(`/pay-links/${id}/start`, { body: { name: 'Buyer', billing_email: email, address: '10 Synthetic Lane', language: 'en',
      offer_hash: shown.offerHash, attempt_token: shown.attemptToken, confirm: true, make_default: false, ...source } })
    assert.equal(response.status, 201)
    const { id: attempt } = await response.json(), cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
    return { attempt, finish: async (code = 200) => {
      const done = await h.raw(`/pay-links/attempts/${attempt}/finish`, { cookie, body: { confirm: true } })
      assert.equal(done.status, code); return done.json()
    } }
  }
  const joiner = await visit(approved.link, 'joiner@example.test')
  edge.complete(joiner.attempt)
  const joined = await joiner.finish()
  const signup = (await link(offer.id)).signups[0]
  assert.deepEqual([signup.customer, signup.subscription, signup.payment], [joined.customer, joined.subscription, null])
  assert.deepEqual((await api(`entitlements/${joined.customer}`)).map(row => row.feature), ['reports'], 'The buyer holds the access that the plan grants')
  assert.deepEqual([(await status()).firstPaymentRecorded, await steps()], [false, [['collect_first_invoice', 'approver']]], 'A join is not a payment')

  // A declined card stays unpaid and visible; it is never charged again by itself.
  const run = await own('billrun.prepare', { period: '2026-10' }), invoice = (await own(`runs/${run.id}`)).invoices[0].id
  await own('invoice.approve', { invoice, acknowledge: true })
  await own('invoice.finalise', { invoice, issue_date: '2026-10-26' })
  // The buyer left the optional default-card box empty, and the page said that saving a card authorizes no charge.
  const unchosen = await own('collection.prepare', { invoice }, 409)
  assert.deepEqual([joined.defaultChoice, unchosen.error], [false, 'stripe_saved_card_required'])
  assert.match(unchosen.next, /chosen no default card.*payment\.record/)
  assert.deepEqual(edge.writes, [], 'The refusal charges nothing')
  // Once the buyer has chosen a default card, the owner can review it.
  const chosen = edge.sessions.get(joiner.attempt).method
  edge.customers.get(chosen.customer).invoice_settings.default_payment_method = chosen.id
  const review = await own('collection.prepare', { invoice })
  assert.equal(review.review.card.last4, '4242')
  edge.declineNext()
  assert.equal((await own('collection.confirm', review.instructions.confirm)).status, 'declined')
  const owed = await read('nectar.customer.billing', { external_id: signup.externalId })
  assert.deepEqual([owed.lastCharge, owed.subscriptions[0].plans], [null, ['Pro']])
  assert.equal((await api(`invoices/${invoice}`)).balanceCents, 4900)
  assert.deepEqual([edge.writes, (await status()).firstPaymentRecorded], [[['charge', 4900]], false])

  // The reads another tool keeps in step say that this is a rehearsal.
  assert.deepEqual((await api('subscriptions')).map(row => [row.id, row.mode]), [[joined.subscription, 'test']])
  assert.deepEqual((await api('changes')).data.map(row => [row.type, row.mode]), [['subscription_created', 'test'], ['payment_failed', 'test']])

  // The offer flag is exactly true, so other work can never be shown to the approver as an offer.
  for (const flag of ['subscription_change', 'subscription_cancel']) assert.equal((await propose({ ...plan, [flag]: true }, 400)).error, 'one_request_per_proposal')
  for (const flag of [1, 'yes']) assert.equal((await api('proposal.create', { kind: 'amendment', title: 'Discount', evidence: { clauses: [{ quote: 'Ten percent off' }] },
    payload: { subscription: joined.subscription, kind: 'discount_percent', value: '10', effective_from: '2026-12-01', payment_link: flag } }, 400)).error, 'invalid_payment_link')

  await paidElsewhereFlow(h, owner, { api, decide: id => decide(id, { confirm_single: true }), edge, price: approved.price, plainLink: approved.link })

  // With a second approver the status follows the link to its activation; it never asks for the offer again.
  await own('access.give', { email: 'finance@example.test', name: 'Finance', role: 'finance' })
  const finance = await h.signIn('finance@example.test', { requested: true })
  const stored = async id => (await own('payment-links')).find(row => row.id === id)
  await own('payment_link.deactivate', { link: approved.link, revision: (await stored(approved.link)).revision })
  assert.deepEqual((await steps())[0], ['prepare_offer', 'agent'])
  const duo = await decide((await propose({ ...plan, name: 'Duo', new_product: undefined, prices: [{ price: approved.price }] })).id)
  assert.deepEqual((await steps())[0], ['second_approval', 'approver'])
  const financeFactor = await h.api('mfa.totp.start', finance, {})
  await h.api('mfa.totp.confirm', finance, { factor: financeFactor.factor, code: totp(financeFactor.secret, instant) })
  await h.api('payment_link.approve', finance, { link: duo.link, basis_hash: (await stored(duo.link)).basis, decision: 'approved', confirm: true })
  assert.deepEqual((await steps())[0], ['activate_link', 'owner'])
  for (const id of [duo.link, approved.link]) await own('payment_link.activate', { link: id, revision: (await stored(id)).revision, confirm: true })
  assert.deepEqual(await steps(), [['collect_first_invoice', 'approver']])

  // A one-time offer takes the first payment on the buyer's own page.
  const workshop = await propose({ name: 'Workshop', kind: 'one_time', amount: '50.00', description: 'Workshop seat', taxable: false, max_uses: 1 })
  const sale = await decide(workshop.id)
  const buyer = await visit(sale.link, 'buyer@example.test', { utm_source: 'ads.example', utm_medium: 'paid', utm_campaign: 'winter' })
  const early = await buyer.finish(409)
  assert.equal(early.error, 'payment_link_payment_pending', 'An unfinished or declined checkout records no payment')
  assert.equal((await link(workshop.id)).signups[0].payment, null)
  edge.complete(buyer.attempt)
  const paid = await buyer.finish(), bought = await link(workshop.id)
  assert.deepEqual([bought.status, bought.signups[0].payment], ['full', paid.payment])
  assert.deepEqual([(await status()).firstPaymentRecorded, (await status()).next], [true, []])
  const day = { from: '2026-10-26T07:00:00Z', to: '2026-10-27T00:00:00Z', asOf: '2026-10-27T00:00:00Z' }
  assert.deepEqual((await read('nectar.customer.billing', { customer: paid.customer })).lastCharge, { mode: 'test', date: '2026-10-26', amountCents: 5000, currency: 'USD', adjustments: [] })

  // The agent prepares the refund; a person authorizes the money.
  const line = (await api(`invoices/${paid.invoice}`)).lines[0]
  const quote = await api('invoice.refund.preview', { invoice: paid.invoice, amount: '20.00', destination: 'original' })
  assert.deepEqual([quote.amountCents, quote.executionAvailable, quote.effects.cashCents], [2000, true, -2000])
  const refund = await api('proposal.create', { kind: 'amendment', title: 'Partial refund', payload: { invoice_refund: true, invoice: paid.invoice, amount: '20.00', destination: 'original',
    reason: 'Shorter workshop', explanation: 'The workshop ran short.', subject: 'Your refund', body: 'We refunded USD 20.00.',
    citations: [{ line_id: line.id, source: `/app/invoices/${paid.invoice}/lines/${line.id}`, quote: line.description }] } })
  assert.match((await api('invoice.refund.prepare', { proposal: refund.id }, 403)).next, /proposal\.create/)
  await api('proposal.decide', { proposal: refund.id, decision: 'approved' }, 403)
  assert.equal(edge.writes.filter(([kind]) => kind === 'refund').length, 0, 'Quoting and proposing move no money')
  // Within the owner's one-person limit one approval sends it, once, however often it is repeated.
  const approvals = await Promise.all([0, 1, 2].map(() => h.raw('/api/nectar/proposal.decide', { cookie: owner, body: { proposal: refund.id, decision: 'approved' } }).then(async answer => ({ code: answer.status, ...await answer.json() }))))
  const [settled] = approvals.filter(row => row.code === 200)
  assert.deepEqual([approvals.filter(row => row.code === 200).length, settled.status, settled.refundStatus], [1, 'approved', 'completed'], JSON.stringify(approvals))
  assert.deepEqual((await api(`invoices/${paid.invoice}`)).refunds.map(row => [row.id, row.delivery]), [[settled.refund, 'sent']], 'One request stands behind one approval')
  assert.equal((await api(`proposals/${refund.id}`)).refundRequest.delivery, 'sent')
  assert.equal((await decide(refund.id, {}, 409)).error, 'already_decided')
  assert.deepEqual(edge.writes, [['charge', 4900], ['refund', 2000]])
  assert.equal((await api('invoice.refund.preview', { invoice: paid.invoice, amount: '30.01', destination: 'original' }, 409)).error, 'exceeds_refundable_amount')

  // The company's numbers agree with both events.
  await h.advanceClock('2026-10-27T00:00:00Z')
  const requests = await read('nectar.refund.status', { invoice: paid.invoice })
  assert.match(JSON.stringify(requests), /completed/)
  assert.deepEqual((await read('nectar.customer.billing', { customer: paid.customer })).lastCharge.adjustments, [{ kind: 'refund', date: '2026-10-26', amountCents: 2000 }])
  // The company's 26 October, and with it billing here, begins at 07:00 UTC.
  const beforeDay = await read('nectar.billing.summary', { metric: 'confirmed_collections', ...day, from: '2026-10-26T00:00:00Z' })
  assert.deepEqual([beforeDay.coverage, beforeDay.reasons.map(row => row.code), /2026-10-26/.test(beforeDay.reasons[0].detail)], ['partial', ['billing_started'], true])
  const cash = await read('nectar.billing.summary', { metric: 'confirmed_collections', ...day })
  assert.equal(cash.coverage, 'complete', JSON.stringify(cash))
  assert.match(JSON.stringify(cash), /"grossCents":5000/); assert.match(JSON.stringify(cash), /"netCents":3000/)
  assert.deepEqual([cash.bySource, cash.bySourceComplete, cash.bySourceRest], [[{ source: 'ads.example', medium: 'paid', campaign: 'winter', via: 'join_link', currency: 'USD', grossCents: 5000, refundedCents: 2000, netCents: 3000 }], true, []])
  const starts = await read('nectar.billing.summary', { metric: 'paid_starts', ...day })
  assert.equal(starts.coverage, 'complete', JSON.stringify(starts))

  // Company controls still hold: a second approver, changed records, withdrawal.
  const second = totp(factor.secret, Date.parse('2026-10-27T00:00:00Z'))
  await own('mfa.verify', { code: second })
  // A lost refund reply is settled by reading Stripe; the money moves once.
  const more = { invoice: paid.invoice, amount: '10.00', destination: 'original' }, rest = await own('invoice.refund.preview', more)
  edge.loseNextRefund()
  const unsure = await own('invoice.refund.execute', { ...more, reason: 'Second adjustment', basis: rest.basis, confirm: true })
  assert.equal(unsure.status, 'uncertain')
  await own('invoice.refund.execute', { refund: unsure.id, basis: rest.basis, confirm: true }, 409)
  assert.equal((await own('invoice.refund.execute', { ...more, reason: 'Second adjustment', basis: rest.basis, confirm: true }, 409)).error, 'invoice_refund_unresolved')
  assert.equal((await own('invoice.refund.reconcile', { refund: unsure.id })).status, 'completed')
  assert.deepEqual(edge.writes, [['charge', 4900], ['refund', 2000], ['refund', 1000]])
  assert.equal((await own('invoice.refund.preview', { ...more, amount: '20.01' }, 409)).error, 'exceeds_refundable_amount')
  // The same holds for one approval of a proposal: repeats and a rival request send nothing more.
  const again = async title => (await api('proposal.create', { kind: 'amendment', title, payload: { invoice_refund: true, invoice: paid.invoice, amount: '5.00', destination: 'original', reason: title, explanation: 'The room changed.',
    subject: 'Your refund', body: 'We refunded USD 5.00.', citations: [{ line_id: line.id, source: `/app/invoices/${paid.invoice}/lines/${line.id}`, quote: line.description }] } })).id
  const lost = await again('Room change'), rival = await again('Room change, asked twice')
  edge.loseNextRefund()
  const unknown = await decide(lost)
  assert.deepEqual([unknown.refundStatus, (await api(`proposals/${lost}`)).refundRequest.delivery], ['uncertain', 'unconfirmed'])
  assert.equal((await decide(lost, {}, 409)).error, 'already_decided')
  await decide(rival, {}, 409)
  await own('invoice.refund.reconcile', { refund: unknown.refund })
  assert.equal((await api(`proposals/${lost}`)).refundRequest.delivery, 'sent')
  assert.equal((await decide(rival, {}, 409)).error, 'proposal_stale')
  assert.deepEqual(edge.writes.slice(3), [['refund', 500]])
  await paidAndReturnedFlow(h, owner, { agent: api, edge, link: approved.link, visit, factor })
  const moved = [['charge', 4900], ['charge', 4900], ['charge', 4900], ['refund', 4900], ['refund', 2000]]
  assert.deepEqual(edge.writes.slice(4), moved)
  await existingCustomerFlow(h, owner, { api, decide: id => decide(id), read, edge, plan: approved.link, offer: offer.id, visit, now: '2026-10-27T17:00:00Z' })
  await joinedBillsFlow(h, owner, { status, edge, link: approved.link, visit, finance, financeFactor, factor, agent: bearer, at: '2026-10-27T18:00:00Z' })
  const team = await propose({ ...plan, name: 'Team', new_product: undefined, prices: [{ price: approved.price }] })
  assert.equal((await h.api('proposal.decide', finance, { proposal: team.id, decision: 'approved' }, 403)).error, 'owner_required')
  const waiting = await decide(team.id, { confirm_single: true })
  assert.equal(waiting.linkStatus, 'pending_second_approval')
  assert.equal((await link(team.id)).status, 'pending_second_approval')
  assert.equal((await h.raw(`/pay-links/${waiting.link}`, { headers: { accept: 'application/json' } })).status, 404)
  const stale = await propose({ ...plan, name: 'Stale', new_product: undefined, prices: [{ price: approved.price }] })
  await own('price.retire', { price: approved.price })
  assert.equal((await decide(stale.id, {}, 409)).error, 'proposal_stale')
  assert.equal((await link(offer.id)).status, 'terms_changed', 'A link that buyers cannot use is not reported as open')
  await liveLinksFlow(h, owner, { stripe: live, orders, agent: issued.key, finance, factor, status, read, testLink: { id: sale.link, proposal: workshop.id }, testPayment: paid.payment })
  await own('credential.revoke', { key: issued.id ?? (await own('credentials')).find(row => row.name === 'First customer agent').id })
  assert.equal((await propose(plan, 401)).error, 'invalid_credential')
  assert.equal(edge.writes.length, 4 + moved.length)
  await brisbaneFirstBill()
  await plannedBillsFlow()
  await agentMailFlow()
  await runIsolated('signup-plans', 'signupPlansFlow', () => import('./signup-plans.mjs'))
  await collectionBatchJourney()
  console.log('NEC-14 first customer: status, prepared offer, owner approval, join, declined card, payment, refund and read-back through the agent and buyer doors passed')
}
