// PAY-006 live payment links: after a rehearsal in test mode the owner turns
// live links on and the company takes real money. Stripe is a fake at the
// network edge that answers a live key as live mode does and keeps no test
// object. It proves Nectar's side only; no real card or account is involved.
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { portabilityPolicy } from '../../scripts/installer/local.mjs'
import { sharedInvoicePageFlow } from './existing-customer.mjs'
import { totp } from './mfa.mjs'
import { applyPolicy } from './policy-helper.mjs'

const account = 'acct_link_test', webhookSecret = 'whsec_synthetic_live'
export const liveKeys = { first: 'sk_live_fakeA', rolled: 'sk_live_fakeB', other: 'sk_live_fakeOther' }

/** Answers live keys from their own store. Every other key reaches the test-mode edge. */
export function liveStripe(testMode) {
  const store = { customers: new Map(), sessions: new Map(), intents: new Map(), charges: new Map(), methods: new Map(), refunds: new Map(), balance_transactions: new Map(), events: new Map(), disputes: new Map(), invoices: new Map(), invoicePayments: [] }
  const kept = new Map(), writes = []
  let created = 0, charges = true, lost = null, refuse = null, n = 0
  const list = rows => Response.json({ object: 'list', has_more: false, data: rows })
  const failed = (message, status = 400) => Response.json({ error: { type: 'invalid_request_error', message } }, { status })
  const nested = (form, prefix) => Object.fromEntries([...form].filter(([name]) => name.startsWith(prefix + '[')).map(([name, value]) => [name.slice(prefix.length + 1, -1), value]))
  const make = {
    '/customers': form => ({ object: 'customer', id: `cus_live_${++n}`, livemode: true, name: form.get('name'), email: form.get('email'), metadata: nested(form, 'metadata'), invoice_settings: { default_payment_method: null } }),
    '/checkout/sessions': form => {
      assert.equal(form.get('mode'), 'payment'); assert.ok(store.customers.has(form.get('customer')))
      const id = `cs_live_${++n}`, amount = [0, 1].reduce((sum, line) => sum + Number(form.get(`line_items[${line}][price_data][unit_amount]`) ?? 0), 0)
      return { object: 'checkout.session', id, livemode: true, mode: 'payment', status: 'open', payment_status: 'unpaid', currency: 'usd', amount_total: amount, customer: form.get('customer'),
        metadata: nested(form, 'metadata'), payment_intent: null, url: `https://checkout.stripe.com/c/pay/${id}`, manual: form.get('payment_intent_data[capture_method]') === 'manual', intentMetadata: nested(form, 'payment_intent_data[metadata]') }
    },
    '/refunds': form => {
      const charge = store.charges.get(form.get('charge')), amount = Number(form.get('amount')), id = `re_live_${++n}`
      if (charge.amount_refunded + amount > charge.amount) return null
      charge.amount_refunded += amount; charge.refunded = charge.amount_refunded === charge.amount
      store.balance_transactions.set(`txn_${id}`, { object: 'balance_transaction', id: `txn_${id}`, type: 'refund', status: 'available', source: id, amount: -amount, fee: 0, net: -amount, currency: 'usd', created, available_on: created })
      return { object: 'refund', id, charge: charge.id, payment_intent: charge.payment_intent, amount, currency: 'usd', status: 'succeeded', created, balance_transaction: `txn_${id}`, metadata: nested(form, 'metadata') }
    },
  }
  const fetch = async request => {
    const key = request.headers.get('authorization')?.slice(7), url = new URL(request.url)
    if (url.hostname !== 'api.stripe.com' || !Object.values(liveKeys).includes(key)) return testMode(request)
    const path = url.pathname.slice(3), [, kind, id, verb] = path.split('/')
    if (path === '/account') return Response.json({ object: 'account', id: key === liveKeys.other ? 'acct_other' : account, business_profile: { name: 'Cedar Software Live' }, charges_enabled: charges, payouts_enabled: false })
    if (path === '/balance') return Response.json({ object: 'balance', livemode: true, available: [], pending: [] })
    if (key === liveKeys.other) return failed('No such object', 404)
    if (request.method === 'POST') {
      const form = new URLSearchParams(await request.text())
      if (verb === 'sessions' || verb === undefined && id === undefined || path === '/checkout/sessions') {
        const once = request.headers.get('idempotency-key'); assert.ok(once, `${path} is sent once`)
        if (!kept.has(once)) {
          const row = make[path]?.(form); if (!row) return failed('Refund exceeds the charge')
          store[path.split('/').at(-1)].set(row.id, row); kept.set(once, row); writes.push([path, row.id, row.amount_total ?? row.amount ?? null])
        }
        if (lost === path) { lost = null; throw Error('Synthetic lost live reply') }
        return Response.json(kept.get(once))
      }
      if (refuse && refuse === verb) return failed('Synthetic refusal', 500)
      // A hold is taken or released once. Either call on a settled intent is refused.
      if (kind === 'payment_intents' && ['capture', 'cancel'].includes(verb)) {
        const intent = store.intents.get(id), charge = store.charges.get(intent?.latest_charge)
        if (intent?.status !== 'requires_capture') return failed(`This PaymentIntent could not be ${verb}ed`)
        intent.amount_capturable = 0; writes.push([verb, id, intent.amount])
        if (verb === 'capture') { Object.assign(intent, { status: 'succeeded', amount_received: intent.amount }); taken(charge) }
        else { intent.status = 'canceled'; Object.assign(charge, { refunded: true, amount_refunded: charge.amount }) }
        if (lost === verb) { lost = null; throw Error('Synthetic lost live reply') }
        return Response.json(intent)
      }
      const session = store.sessions.get(path.split('/')[3])
      assert.ok(path.endsWith('/expire') && session, `Unexpected live Stripe write ${path}`)
      if (refuse === 'expire') return failed('Synthetic refusal', 500)
      if (session.status !== 'open') return failed('Only open Checkout Sessions can be expired')
      session.status = 'expired'; writes.push(['expire', session.id, null])
      return Response.json(session)
    }
    if (path === '/customers') return list([...store.customers.values()].filter(row => row.email === url.searchParams.get('email')))
    if (path === '/checkout/sessions') return list([...store.sessions.values()].filter(row => row.customer === url.searchParams.get('customer')))
    if (path === '/charges') return list([...store.charges.values()].filter(row => row.payment_intent === url.searchParams.get('payment_intent')))
    if (path === '/invoice_payments') return list(store.invoicePayments.filter(row => row.payment.payment_intent === url.searchParams.get('payment[payment_intent]')))
    if (path === '/refunds') return list([...store.refunds.values()].filter(row => row.charge === url.searchParams.get('charge')))
    const row = { checkout: store.sessions, payment_intents: store.intents, payment_methods: store.methods }[kind] ?? store[kind], found = row?.get(path.split('/').at(-1))
    // As in Stripe, a live key cannot see a test-mode object.
    return found ? Response.json(found) : failed(`No such ${kind}`, 404)
  }
  const taken = charge => {
    Object.assign(charge, { captured: true, amount_captured: charge.amount, balance_transaction: `txn_${charge.id}` })
    store.balance_transactions.set(`txn_${charge.id}`, { object: 'balance_transaction', id: `txn_${charge.id}`, type: 'charge', status: 'pending', source: charge.id, amount: charge.amount, fee: 100, net: charge.amount - 100, currency: 'usd', created: charge.created, available_on: charge.created })
  }
  /** The buyer's card is accepted: held on a manual-capture page, charged on any other. Stripe announces it before the page closes. */
  const pay = (session, at) => {
    created = at / 1000; const k = ++n, row = store.sessions.get(session); assert.equal(row.status, 'open', 'Only an open page accepts a card')
    const base = { livemode: true, currency: 'usd', customer: row.customer }
    store.methods.set(`pm_${k}`, { object: 'payment_method', id: `pm_${k}`, type: 'card', livemode: true, customer: null, card: { brand: 'visa', last4: '1881', exp_month: 12, exp_year: 2035 } })
    store.intents.set(`pi_${k}`, { object: 'payment_intent', id: `pi_${k}`, ...base, status: row.manual ? 'requires_capture' : 'succeeded', amount: row.amount_total, amount_capturable: row.manual ? row.amount_total : 0, amount_received: row.manual ? 0 : row.amount_total, payment_method: `pm_${k}`, latest_charge: `ch_${k}`, metadata: row.intentMetadata })
    store.charges.set(`ch_${k}`, { object: 'charge', id: `ch_${k}`, ...base, payment_intent: `pi_${k}`, payment_method: `pm_${k}`, payment_method_details: { type: 'card' }, status: 'succeeded', paid: true, captured: false, amount: row.amount_total,
      amount_captured: 0, amount_refunded: 0, refunded: false, disputed: false, created, balance_transaction: null, metadata: {} })
    if (!row.manual) taken(store.charges.get(`ch_${k}`))
    return { intent: store.intents.get(`pi_${k}`), charge: store.charges.get(`ch_${k}`), close: () => { Object.assign(row, { status: 'complete', payment_status: row.manual ? 'unpaid' : 'paid', payment_intent: `pi_${k}` }) } }
  }
  const event = (type, object) => {
    const row = { object: 'event', id: `evt_live_${++n}`, type, livemode: true, created, data: { object: structuredClone(object) } }
    store.events.set(row.id, row); return row
  }
  return { fetch, store, writes, pay, event, loseNext: path => { lost = path }, refuseAll: verb => { refuse = verb }, setCharges: value => { charges = value } }
}

export async function liveLinksFlow(h, owner, { stripe, orders, agent: key, finance, factor, status, read, testLink, testPayment }) {
  const own = (path, body, code) => h.api(path, owner, body, code), api = (path, body, code) => h.api(path, { bearer: key }, body, code)
  const at = Date.parse('2026-10-28T10:00:00Z'); await h.advanceClock(new Date(at).toISOString())
  const useKey = value => h.setBindings({ STRIPE_BILLING_SECRET: value, STRIPE_WEBHOOK_SECRET: webhookSecret })
  const enable = (body, code, who = owner) => h.api('payment_link.live.enable', who, body, code)
  const sweep = async () => assert.equal((await h.raw(`/cdn-cgi/local/scheduled?time=${at}&cron=${encodeURIComponent('* * * * *')}`)).status, 200)
  const link = async id => (await api(`proposals/${id}`)).paymentLink
  const webhook = async (event, time = at / 1000) => {
    const body = JSON.stringify(event), signature = createHmac('sha256', webhookSecret).update(`${time}.${body}`).digest('hex')
    return h.raw('/api/nectar/stripe/payment-events', { form: body, headers: { 'content-type': 'application/json', 'stripe-signature': `t=${time},v1=${signature}` } })
  }
  const propose = (name, amount) => api('proposal.create', { kind: 'amendment', title: name, payload: { payment_link: true, name, kind: 'one_time', amount, description: name, taxable: false } })
  const decide = (proposal, code) => own('proposal.decide', { proposal, decision: 'approved' }, code)
  const offerOf = async (id, code = 200) => {
    const response = await h.raw(`/pay-links/${id}`, { headers: { accept: 'application/json' } })
    assert.equal(response.status, code); return response.json()
  }
  const start = async (id, email, extra = {}) => {
    const shown = await offerOf(id)
    const response = await h.raw(`/pay-links/${id}/start`, { body: { name: 'Buyer', billing_email: email, address: '10 Synthetic Lane', language: 'en', offer_hash: shown.offerHash, attempt_token: shown.attemptToken, confirm: true, make_default: false, ...extra } })
    const body = await response.json(), cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
    return { body, cookie, act: async (operation, code = 200) => {
      const done = await h.raw(`/pay-links/attempts/${body.id}/${operation}`, { cookie, body: { confirm: true } }), result = await done.json()
      assert.equal(done.status, code, JSON.stringify(result)); return result
    } }
  }
  const sessionOf = url => new URL(url).pathname.split('/').at(-1)

  // The rehearsal is over: the owner saves the live key. Nothing opens by itself.
  const rehearsed = await status()
  assert.deepEqual([rehearsed.livePaymentLinks.on, rehearsed.livePaymentLinks.missing.map(step => step.step), rehearsed.firstPaymentRecorded], [false, ['connect_live_key', 'turn_on_live_links'], true])
  const waiting = await propose('Before the switch', '15.00')
  await useKey(liveKeys.first)
  const off = await status()
  assert.deepEqual([off.paymentProviderKey, off.livePaymentLinks.on, off.livePaymentLinks.missing.map(step => step.step), off.firstPaymentRecorded, off.paymentLinkUrl], ['live_mode', false, ['turn_on_live_links'], false, null])
  assert.deepEqual([off.next[0].step, off.next[0].who, off.next[0].where], ['turn_on_live_links', 'owner', '/app/payment-links/live'])
  assert.equal((await link(testLink.proposal)).status, 'other_mode'); await offerOf(testLink.id, 409)
  assert.equal((await decide(waiting.id, 409)).error, 'proposal_stale', 'An offer prepared in test mode is never approved as live')

  // Only the owner turns it on, with a fresh factor, for the account the page names.
  assert.equal((await enable({ account_ref: account, confirm: true }, 403)).error, 'mfa_step_up_required')
  await own('mfa.verify', { code: totp(factor.secret, at) })
  await orders.connect(own)
  const seat = await propose('Live seat', '80.00')
  assert.equal(seat.impact.offer.mode, 'live'); assert.match(seat.impact.offer.approval, /real cards/)
  const refused = await decide(seat.id, 409)
  assert.equal(refused.error, 'payment_link_test_mode_required'); assert.match(refused.next, /Only the owner/)
  for (const who of [{ bearer: key }, finance]) for (const action of ['enable', 'disable']) await h.api(`payment_link.live.${action}`, who, { account_ref: account, confirm: true }, 403)
  assert.equal((await h.raw('/app/payment-links/live', { cookie: finance })).status, 403)
  stripe.setCharges(false)
  assert.equal((await enable({ account_ref: account, confirm: true }, 409)).error, 'payment_link_live_charges_disabled')
  stripe.setCharges(true)
  assert.equal((await enable({ account_ref: 'acct_other', confirm: true }, 409)).error, 'payment_link_live_account_changed')
  const page = await h.page('/app/payment-links/live', owner)
  assert.match(page, /real cards will be charged/); assert.match(page, /Cedar Software Live/); assert.match(page, /acct_link_test/)
  await enable({ confirm: false, account_ref: account }, 400)
  await enable({ account_ref: account, confirm: true })
  assert.equal((await enable({ account_ref: account, confirm: true }, 409)).error, 'payment_link_live_already_on')
  assert.deepEqual((await status()).livePaymentLinks, { on: true, account, missing: [] })
  assert.equal((await link(testLink.proposal)).status, 'other_mode', 'Turning on opens no test link')
  const stored = (await own('payment-links')).find(row => row.id === testLink.id)
  assert.equal(stored.mode, 'test')
  await own('payment_link.deactivate', { link: stored.id, revision: stored.revision })
  assert.equal((await own('payment_link.activate', { link: stored.id, revision: (await own('payment-links')).find(row => row.id === stored.id).revision, confirm: true }, 409)).error, 'payment_link_mode_changed')

  // The first real payment: the checkout reply is lost and the buyer never comes back.
  const sale = await decide(seat.id), before = stripe.writes.length
  assert.deepEqual([(await link(seat.id)).mode, (await link(seat.id)).status, (await offerOf(sale.link)).mode], ['live', 'active', 'live'])
  stripe.loseNext('/checkout/sessions')
  const buyer = await start(sale.link, 'first@example.test')
  assert.equal(buyer.body.status, 'uncertain')
  const paid = stripe.pay(sessionOf((await buyer.act('reconcile')).url), at)
  assert.equal(paid.charge.amount, 8000)
  assert.deepEqual(stripe.writes.slice(before).map(([path]) => path), ['/customers', '/checkout/sessions'], 'One checkout exists after the lost reply')
  // Stripe announces the payment early, out of order and more than once.
  const succeeded = stripe.event('payment_intent.succeeded', paid.intent), charged = stripe.event('charge.succeeded', paid.charge)
  assert.equal((await webhook(charged)).status, 409); assert.equal((await link(seat.id)).signups[0].payment, null)
  paid.close()
  for (const event of [charged, succeeded, charged, succeeded]) assert.equal((await webhook(event)).status, 200)
  await sweep()
  const first = (await link(seat.id)).signups[0]
  assert.equal(first.status, 'complete')
  assert.equal((await buyer.act('finish')).payment, first.payment, 'A late return finds the same payment')
  const ledger = (await own(`customers/${first.customer}`)).ledger
  assert.deepEqual([ledger.payments.length, ledger.paidCents, ledger.balanceCents], [1, 8000, 0])
  assert.equal(stripe.store.charges.size, 1)
  assert.equal((await status()).firstPaymentRecorded, true)

  // No webhook at all: the minute job records the payment.
  const second = await start(sale.link, 'second@example.test'), silent = stripe.pay(sessionOf(second.body.url), at); silent.close()
  await sweep()
  assert.equal((await link(seat.id)).signups.find(row => row.id === second.body.id).status, 'complete')

  // Every read names its mode, and real totals leave the rehearsal out.
  const account360 = await read('nectar.customer.billing', { customer: first.customer })
  assert.deepEqual([account360.lastCharge.mode, account360.payments.map(row => row.mode)], ['live', ['live']])
  assert.equal((await own(`payments/${testPayment}/receipt`)).mode, 'test')
  const day = { from: '2026-10-26T00:00:00Z', to: '2026-10-28T10:00:00Z', asOf: '2026-10-28T10:00:00Z' }, cents = async () => {
    const cash = await read('nectar.billing.summary', { metric: 'confirmed_collections', ...day, to: '2026-10-28T11:00:00Z', asOf: '2026-10-28T11:00:00Z' })
    assert.equal(cash.testPayments, 'excluded'); return [cash.amounts[0].grossCents, cash.amounts[0].refundedCents]
  }

  // A refund follows the same approval and never exceeds what was paid.
  const refund = { invoice: first.invoice, amount: '30.00', destination: 'original' }
  assert.equal((await api('invoice.refund.preview', refund)).mode, 'live')
  await api('invoice.refund.execute', { ...refund, reason: 'Agent', basis: 'x', confirm: true }, 403)
  const repay = async amount => { const wanted = { ...refund, amount }; return own('invoice.refund.execute', { ...wanted, reason: 'Shorter seat', basis: (await own('invoice.refund.preview', wanted)).basis, confirm: true }) }
  stripe.loseNext('/refunds')
  const unsure = await repay('30.00'); assert.equal(unsure.status, 'uncertain')
  assert.equal((await own('invoice.refund.reconcile', { refund: unsure.id })).status, 'completed')
  assert.equal((await api('invoice.refund.preview', { ...refund, amount: '50.01' }, 409)).error, 'exceeds_refundable_amount')
  assert.deepEqual((await read('nectar.refund.status', { invoice: first.invoice })).requests, [{ status: 'completed', mode: 'live', destination: 'original', amountCents: 3000,
    delivery: 'sent', completedAt: '2026-10-28T10:00:00.000Z' }])

  // A refund an agent proposes shows the same mode to the person who decides and in its outcome.
  const [line] = (await api(`invoices/${first.invoice}`)).lines
  const asked = await api('proposal.create', { kind: 'amendment', title: 'Live refund', payload: { invoice_refund: true, invoice: first.invoice, amount: '1.00', destination: 'original', reason: 'Shorter seat',
    explanation: 'The seat was shorter.', subject: 'Your refund', body: 'We refunded USD 1.00.', citations: [{ line_id: line.id, source: `/app/invoices/${first.invoice}/lines/${line.id}`, quote: line.description }] } })
  assert.equal(asked.impact.refund.mode, 'live'); assert.match(await h.page(`/app/proposals/${asked.id}`, owner), /Live payment: real money/)
  await decide(asked.id); assert.equal((await api(`proposals/${asked.id}`)).refundRequest.mode, 'live')

  // Off means off: no new start, no open checkout page, however many are open. A payment made just before stays and is refundable.
  const undecided = await start(sale.link, 'undecided@example.test'), hurried = await start(sale.link, 'hurried@example.test')
  const busy = await decide((await propose('Busy live seat', '15.00')).id)
  const crowd = await Promise.all(Array.from({ length: 24 }, (_, n) => start(busy.link, `crowd-${n}@example.test`)))
  stripe.pay(sessionOf(hurried.body.url), at).close()
  const stopped = await own('payment_link.live.disable', { confirm: true })
  assert.equal(stopped.on, false)
  for (const { body } of crowd) assert.equal(stripe.store.sessions.get(sessionOf(body.url)).status, 'expired', 'Turning off closes every open page at once')
  for (let runs = 0; runs < 3; runs++) await sweep()
  assert.equal(stripe.store.sessions.get(sessionOf(undecided.body.url)).status, 'expired')
  await undecided.act('continue', 401); await offerOf(sale.link, 404)
  assert.equal((await link(seat.id)).status, 'inactive')
  const kept = (await link(seat.id)).signups.find(row => row.id === hurried.body.id)
  assert.equal(kept.status, 'complete')
  refund.invoice = kept.invoice
  assert.equal((await repay('80.00')).status, 'completed')
  assert.equal((await status()).livePaymentLinks.on, false)

  // On again reopens nothing. A changed account or key turns it off for good, also when the old key returns.
  await enable({ account_ref: account, confirm: true })
  assert.equal((await link(seat.id)).status, 'inactive')
  await own('payment_link.activate', { link: sale.link, revision: (await own('payment-links')).find(row => row.id === sale.link).revision, confirm: true })
  await offerOf(sale.link)
  for (const changed of [liveKeys.rolled, liveKeys.other]) {
    await useKey(changed)
    assert.equal((await status()).livePaymentLinks.on, false); await offerOf(sale.link, changed === liveKeys.rolled ? 409 : 404)
    await sweep(); await useKey(liveKeys.first)
    assert.equal((await status()).livePaymentLinks.on, false); await offerOf(sale.link, 404)
  }
  // A switch that was lost, not turned off, leaves its link active. Turning on again still opens nothing.
  await enable({ account_ref: account, confirm: true })
  await own('payment_link.activate', { link: sale.link, revision: (await own('payment-links')).find(row => row.id === sale.link).revision, confirm: true })
  await h.database.prepare('DELETE FROM nc_live_payment_links').run()
  await offerOf(sale.link, 409); await enable({ account_ref: account, confirm: true }); await offerOf(sale.link, 404)
  await own('payment_link.live.disable', { confirm: true })
  assert.ok(portabilityPolicy.excludeTables.includes('nc_live_payment_links'), 'A restored archive starts with live links off')

  // Back on the test key, live money stays visible and apart.
  await h.advanceClock('2026-10-28T11:00:00Z')
  await useKey('synthetic-nectar-1')
  assert.deepEqual(await cents(), [24000, 11100])
  assert.equal((await own(`payments/${first.payment}/receipt`)).mode, 'live')
  assert.equal(stripe.store.charges.size, 3); assert.equal(stripe.writes.filter(([path]) => path === '/refunds').length, 3)

  // Unlucky buyers. Whatever happens around a payment, money that was taken is recorded once.
  const later = Date.parse('2026-10-28T11:00:00Z')
  await useKey(liveKeys.first); await own('mfa.verify', { code: totp(factor.secret, later) }); await enable({ account_ref: account, confirm: true })
  const fair = await own('payment_link.create', { name: 'Fair seat', kind: 'one_time', amount: '80.00', description: 'Fair seat', taxable: false, confirm: true })
  const signup = id => h.database.prepare('SELECT status,customer_id,invoice_id FROM nc_payment_link_attempts WHERE id=?').bind(id).first()
  // The first card is declined on Stripe's page. Stripe is answered, so it neither repeats the event nor drops the endpoint.
  const declined = await start(fair.id, 'declined@example.test'), page1 = stripe.store.sessions.get(sessionOf(declined.body.url))
  const refusal = { object: 'payment_intent', id: 'pi_declined', livemode: true, currency: 'usd', customer: page1.customer, status: 'requires_payment_method', amount: 8000, amount_received: 0, payment_method: null, latest_charge: 'ch_declined',
    metadata: page1.intentMetadata, last_payment_error: { code: 'card_declined', decline_code: 'insufficient_funds' } }
  assert.equal((await webhook(stripe.event('payment_intent.payment_failed', refusal), later / 1000)).status, 200)
  assert.match(await h.page('/app/payment-links/live', owner), /Unfinished live checkouts: 1/)
  // Stripe refunds part of a payment before Nectar has recorded it.
  const refunded = await start(fair.id, 'refunded@example.test'), early = stripe.pay(sessionOf(refunded.body.url), later); early.close()
  const outside = await stripe.fetch(new Request('https://api.stripe.com/v1/refunds', { method: 'POST', headers: { authorization: `Bearer ${liveKeys.first}`, 'idempotency-key': 'dashboard-refund' }, body: new URLSearchParams({ charge: early.charge.id, amount: '1000' }) }))
  assert.equal((await webhook(stripe.event('charge.refunded', early.charge), later / 1000)).status, 200)
  assert.equal((await signup(refunded.body.id)).status, 'complete')
  assert.deepEqual((await h.database.prepare('SELECT type,amount_cents FROM nc_processor_transactions WHERE invoice_id=? ORDER BY type').bind((await signup(refunded.body.id)).invoice_id).all()).results,
    [{ type: 'charge', amount_cents: 8000 }, { type: 'refund', amount_cents: -1000 }])
  // Nectar never sends that refund again. A person credits it once, as live money, and only then can more go back.
  const early80 = (await signup(refunded.body.id)).invoice_id, back = { invoice: early80, amount: '10.00', destination: 'original' }, reference = (await outside.json()).id
  const resent = await api('invoice.refund.preview', back, 409)
  assert.equal(resent.error, 'processor_refund_not_credited'); assert.deepEqual(resent.detail.refundsNotCredited, [{ refund: reference, amountCents: 1000 }]); assert.match(resent.next, /Do not send it again/)
  assert.deepEqual((await api('revenue-journal?period=2026-10')).refunds.filter(row => row.reference === reference).map(row => [row.mode, row.credited, row.amountCents]), [['live', false, -1000]])
  const credited = await own('credit.issue', { invoice: early80, amount: '10.00', refund: reference, reason: 'Refunded in Stripe' })
  assert.equal((await own('credit.issue', { invoice: early80, amount: '10.00', refund: reference, reason: 'Refunded in Stripe' })).credit, credited.credit)
  assert.equal((await webhook(stripe.event('charge.refunded', early.charge), later / 1000)).status, 200)
  assert.deepEqual((await read('nectar.refund.status', { invoice: early80 })).requests.map(row => [row.status, row.mode, row.delivery, row.amountCents]), [['completed', 'live', 'sent', 1000]])
  assert.equal((await api('invoice.refund.preview', { ...back, amount: '70.01' }, 409)).error, 'exceeds_refundable_amount')
  assert.equal((await api('invoice.refund.preview', { ...back, amount: '70.00' })).prior.creditCents, 1000)
  // A refund preview counts what Stripe already returned, also when no event told Nectar.
  const quiet40 = await start(fair.id, 'quiet@example.test'), returned = stripe.pay(sessionOf(quiet40.body.url), later); returned.close()
  const invoice40 = (await quiet40.act('finish')).invoice, estimate = (amount, code) => api('invoice.refund.preview', { invoice: invoice40, amount, destination: 'original' }, code)
  assert.equal((await estimate('80.00')).stripe.refundableCents, 8000)
  const early40 = { invoice: invoice40, amount: '80.00', destination: 'balance', basis: (await api('invoice.refund.preview', { invoice: invoice40, amount: '80.00', destination: 'balance' })).basis, reason: 'Read before the refund in Stripe', confirm: true }
  await stripe.fetch(new Request('https://api.stripe.com/v1/refunds', { method: 'POST', headers: { authorization: `Bearer ${liveKeys.first}`, 'idempotency-key': 'dashboard-refund-2' }, body: new URLSearchParams({ charge: returned.charge.id, amount: '5000' }) }))
  assert.deepEqual((await estimate('30.01', 409)).detail, { refundableCents: 3000, refundedAtStripeCents: 5000 })
  assert.deepEqual((await estimate('30.00')).stripe, { checked: true, refundedCents: 5000, disputed: false, refundableCents: 3000 })
  // An estimate read before that refund gives no customer credit for money that already went back.
  assert.deepEqual((await own('invoice.refund.execute', early40, 409)).detail, { refundableCents: 3000, refundedAtStripeCents: 5000 })

  // One buyer never pays the same link twice by accident. Two pages are paid in the same minute and settled at the same moment.
  const took = email => [...stripe.store.sessions.values()].filter(row => stripe.store.customers.get(row.customer).email === email && row.payment_intent)
    .map(row => stripe.store.intents.get(row.payment_intent)).map(row => [row.status, row.amount_received]).sort()
  const taken = [['canceled', 0], ['succeeded', 8000]], hasty = await start(fair.id, 'hasty@example.test'), twin = await start(fair.id, 'hasty@example.test'), spare = await start(fair.id, 'hasty@example.test')
  for (const page of [hasty, twin]) stripe.pay(sessionOf(page.body.url), later).close()
  const finish = page => h.raw(`/pay-links/attempts/${page.body.id}/finish`, { cookie: page.cookie, body: { confirm: true } })
  await Promise.all([finish(hasty), finish(twin), sweep()]); for (let runs = 0; runs < 3; runs++) await sweep()
  assert.deepEqual(took('hasty@example.test'), taken, 'One payment is taken and the other hold is released')
  assert.equal(stripe.store.sessions.get(sessionOf(spare.body.url)).status, 'expired', 'A buyer who paid cannot pay again on a page left open')
  const refusedPage = await h.raw(`/pay-links/attempts/${(await signup(hasty.body.id)).status === 'expired' ? hasty.body.id : twin.body.id}`, { cookie: (await signup(hasty.body.id)).status === 'expired' ? hasty.cookie : twin.cookie })
  assert.match(await refusedPage.text(), /Your card was not charged/)
  // Starting again answers a known address like an unknown one. Paid by mistake, it takes nothing, also when Stripe's answer is lost.
  const again = await start(fair.id, 'hasty@example.test'), stranger = await start(fair.id, 'stranger@example.test'), shape = ({ body }) => [Object.keys(body), body.status, new URL(body.url).origin]
  assert.deepEqual(shape(again), shape(stranger)); stripe.pay(sessionOf(again.body.url), later).close(); stripe.loseNext('cancel')
  assert.equal((await again.act('finish')).notCharged, 'already_paid'); assert.equal(took('hasty@example.test').filter(([status]) => status === 'succeeded').length, 1)
  // An honest second purchase: said so on the same link, or simply bought from another link.
  const other = await own('payment_link.create', { name: 'Other seat', kind: 'one_time', amount: '80.00', description: 'Other seat', taxable: false, confirm: true })
  const more = await start(fair.id, 'hasty@example.test', { repeat: true }), elsewhere = await start(other.id, 'hasty@example.test')
  await sweep(); for (const page of [more, elsewhere]) stripe.pay(sessionOf(page.body.url), later).close()
  stripe.loseNext('capture'); assert.equal((await more.act('finish')).status, 'complete'); await sweep(); assert.equal((await signup(elsewhere.body.id)).status, 'complete')
  assert.equal(took('hasty@example.test').filter(([status]) => status === 'succeeded').length, 3)

  // A deactivated link takes no more money: its page closes at once. If Stripe does not close it, a later payment is released.
  const shut = await start(other.id, 'shut@example.test'), deactivate = async () => own('payment_link.deactivate', { link: other.id, revision: (await own('payment-links')).find(row => row.id === other.id).revision })
  assert.equal((await deactivate()).unfinishedCheckouts, 0); assert.equal(stripe.store.sessions.get(sessionOf(shut.body.url)).status, 'expired')
  await own('payment_link.activate', { link: other.id, revision: (await own('payment-links')).find(row => row.id === other.id).revision, confirm: true })
  const stuck = await start(other.id, 'stuck@example.test'); stripe.refuseAll('expire'); assert.equal((await deactivate()).unfinishedCheckouts, 1)
  stripe.pay(sessionOf(stuck.body.url), later + 1000).close(); stripe.refuseAll(null); await sweep()
  assert.deepEqual([took('stuck@example.test'), (await signup(stuck.body.id)).status], [[['canceled', 0]], 'expired'])

  // A Stripe account also serves customers Nectar never had. Their events are answered, kept out of the records and alert nobody.
  const alerts = async () => (await h.database.prepare("SELECT (SELECT COUNT(*) FROM nc_processor_events)||':'||(SELECT COUNT(*) FROM nc_audit WHERE action='processor.event.failure') AS n").first()).n, quietly = await alerts()
  const foreign = { object: 'charge', id: 'ch_shop', livemode: true, currency: 'usd', customer: 'cus_shop', payment_intent: 'pi_shop', payment_method: 'pm_shop', status: 'succeeded', paid: true, captured: true, amount: 900, amount_captured: 900, amount_refunded: 0, refunded: false, disputed: false, created: later / 1000, balance_transaction: null, metadata: {} }
  stripe.store.charges.set(foreign.id, foreign)
  stripe.store.intents.set('pi_shop', { object: 'payment_intent', id: 'pi_shop', livemode: true, currency: 'usd', customer: 'cus_shop', status: 'succeeded', amount: 900, amount_received: 900, latest_charge: 'ch_shop', metadata: {} })
  for (const event of [stripe.event('charge.succeeded', foreign), stripe.event('payment_intent.succeeded', stripe.store.intents.get('pi_shop'))]) for (let repeats = 0; repeats < 2; repeats++) {
    const answer = await webhook(event, later / 1000); assert.deepEqual([answer.status, (await answer.json()).ignored], [200, 'not_a_nectar_customer'])
  }
  // A customer who moved here can still pay, or dispute, a bill Stripe Billing sent. Stripe's other news is not Nectar's either.
  const moved = { ...foreign, id: 'ch_moved', customer: [...stripe.store.charges.values()].find(row => row.captured).customer, payment_intent: 'pi_moved' }, movedDispute = { object: 'dispute', id: 'dp_moved', livemode: true,charge: moved.id, payment_intent: 'pi_moved', amount: 900, currency: 'usd', status: 'needs_response' }
  stripe.store.charges.set(moved.id, moved); stripe.store.intents.set('pi_moved', { ...stripe.store.intents.get('pi_shop'), id: 'pi_moved', customer: moved.customer, latest_charge: moved.id }); stripe.store.disputes.set(movedDispute.id, movedDispute)
  stripe.store.invoicePayments.push({ object: 'invoice_payment', id: 'inpay_moved', invoice: 'in_moved', payment: { type: 'payment_intent', payment_intent: 'pi_moved' } })
  stripe.store.invoices.set('in_moved', { object: 'invoice', id: 'in_moved', customer: moved.customer, parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_moved' } } })
  for (const [type, object, ignored] of [['charge.succeeded', moved, 'billed_in_stripe'], ['payment_intent.succeeded', stripe.store.intents.get('pi_moved'), 'billed_in_stripe'], ['charge.dispute.created', movedDispute, 'billed_in_stripe'], ['customer.subscription.updated', { object: 'subscription', id: 'sub_moved' }, 'event_type_not_used']]) {
    const answer = await webhook(stripe.event(type, object), later / 1000); assert.deepEqual([answer.status, (await answer.json()).ignored], [200, ignored], type)
  }
  const [releasedCharge] =[...stripe.store.charges.values()].filter(row => !row.captured && row.refunded)
  assert.equal((await webhook(stripe.event('charge.refunded', releasedCharge), later / 1000)).status, 200, 'Releasing a hold is not a refund'); assert.equal(await alerts(), quietly)
  // Money that names Nectar and has no record still fails loudly.
  foreign.metadata = { nectar_native_invoice: 'missing' }; assert.equal((await webhook(stripe.event('charge.succeeded', foreign), later / 1000)).status, 409); assert.notEqual(await alerts(), quietly)
  await sharedInvoicePageFlow(h, { api, decide, customer: first.customer, sweep, pay: url => stripe.pay(sessionOf(url), later).close(),
    intents: urls => urls.map(url => stripe.store.intents.get(stripe.store.sessions.get(sessionOf(url)).payment_intent)).map(row => [row.status, row.amount_received]).sort() })
  // The owner changes the tax policy while a buyer is on Stripe's page. The buyer's invoice keeps the terms they accepted.
  const patient = await start(fair.id, 'patient@example.test')
  await applyPolicy(h, owner, 'tax.declare', { tax_jurisdiction: 'CA', tax_mode: 'flat_rate', tax_rate: '5', tax_note: 'New policy during a checkout' })
  await own('tax.review', { revision: (await own('business')).revision })
  stripe.pay(sessionOf(patient.body.url), later).close(); await patient.act('finish')
  const kept80 = await own(`invoices/${(await signup(patient.body.id)).invoice_id}`)
  assert.deepEqual([kept80.status, kept80.total_cents, kept80.tax_cents, kept80.balanceCents], ['issued', 8000, 0, 0])
  // Off: the owner reads what is unfinished and that saved cards stay chargeable.
  assert.equal((await own('payment_link.live.disable', { confirm: true })).unfinishedCheckouts, 0)
  const quiet = await h.page('/app/payment-links/live', owner)
  assert.match(quiet, /Unfinished live checkouts: none/); assert.match(quiet, /also while live links are off/)
  // The key is replaced before live links are off. The page still accepts a card, and no money is taken. The old key releases it.
  await enable({ account_ref: account, confirm: true })
  const last = await own('payment_link.create', { name: 'Last seat', kind: 'one_time', amount: '80.00', description: 'Last seat', taxable: false, confirm: true })
  const early2 = await start(last.id, 'before-swap@example.test'), orphan = await start(last.id, 'after-swap@example.test')
  stripe.pay(sessionOf(early2.body.url), later).close(); await useKey('synthetic-nectar-1'); await sweep()
  stripe.pay(sessionOf(orphan.body.url), later + 1000).close(); await sweep()
  assert.deepEqual([took('after-swap@example.test'), took('before-swap@example.test')], [[['requires_capture', 0]], [['requires_capture', 0]]])
  assert.match(await h.page('/app/payment-links/live', owner), /Unfinished live checkouts: 2/)
  await useKey(liveKeys.first); await sweep()
  assert.deepEqual([took('after-swap@example.test'), took('before-swap@example.test')], [[['canceled', 0]], [['succeeded', 8000]]])
  // The advertising tool, by hand: one order for each captured charge, whoever announced it and however often, and the money
  // that went back on it. No order for a released hold, a declined card, a rehearsal or another shop's charge.
  const counted = ['before-swap@example.test: paid USD 8000', ...['paid USD 6000', 'paid USD 8000', 'refunded USD 3100'].map(row => `first@example.test: ${row}`), ...Array(3).fill('hasty@example.test: paid USD 8000'),
    'hurried@example.test: paid USD 8000', 'hurried@example.test: refunded USD 8000', 'patient@example.test: paid USD 8000', 'quiet@example.test: paid USD 8000',
    'refunded@example.test: paid USD 8000', 'refunded@example.test: refunded USD 1000', 'second@example.test: paid USD 8000']
  await sweep(); assert.deepEqual(await orders.table(h), counted)
  for (const event of [charged, succeeded]) assert.equal((await webhook(event, later / 1000)).status, 200)
  await sweep(); await sweep(); assert.deepEqual(await orders.table(h), counted, 'Stripe repeats itself and the tool hears nothing again')
  await useKey('synthetic-nectar-1')
  console.log('PAY-006 live payment links: owner switch, lost reply, repeated and early webhooks, refund, turn off, changed key, declined card, early refund, double payment, second purchase, closed link, foreign events and tax change passed')
}
