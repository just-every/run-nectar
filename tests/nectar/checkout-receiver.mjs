// Run with node tests/nectar/sanity.mjs --clause checkout-receiver checkoutReceiverFlow
// Only the processor network edge controls the outcome of hosted Checkout.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { totp } from './mfa.mjs'
import { harnessOptions as linkOptions, paymentLinksEdge } from './payment-links.mjs'
import { applyPolicy } from './policy-helper.mjs'
import { deliverProcessorEvent, webhookSecret } from './processor-events.mjs'

const opened = '2026-10-22T12:00:00.000Z', applied = '2026-10-22T12:01:00.000Z'
const ids = { releaseId: 'synthetic_release', clickId: 'synthetic_click' }
const attribution = { consent: true, ...ids }
const json = { accept: 'application/json' }
const confirmed = { confirm: true }
let processor

function checkoutProcessor() {
  const edge = paymentLinksEdge(), objects = new Map(), requests = new Map(), writes = []
  let barrier
  const fetch = async request => {
    const path = new URL(request.url).pathname
    if (request.method === 'POST') {
      writes.push(path)
      if (path === '/v1/checkout/sessions') {
        const body = new URLSearchParams(await request.clone().text())
        requests.set(body.get('metadata[nectar_payment_link_attempt]'), body)
      }
    } else {
      if (path === barrier?.path) await barrier.wait()
      if (objects.has(path)) return Response.json(objects.get(path))
    }
    return edge.fetch(request)
  }
  // Hold both reads of the same card until both requests have seen an open attempt.
  async function race(id, finish) {
    const ready = Promise.withResolvers()
    let count = 0, timer
    barrier = {
      path: '/v1/payment_methods/' + edge.sessions.get(id).method.id,
      wait() {
        if (++count === 1) timer = setTimeout(() => ready.reject(new Error('Missing concurrent card read')), 10000)
        if (count === 2) ready.resolve()
        return ready.promise
      },
    }
    try {
      const responses = await Promise.all([finish(), finish()])
      assert.equal(count, 2)
      return responses.sort((a, b) => a.status - b.status)
    } finally { clearTimeout(timer); barrier = undefined }
  }
  function pay(id, capturedAt) {
    edge.complete(id)
    const { charge } = edge.sessions.get(id)
    charge.created = Date.parse(capturedAt) / 1000
    objects.set('/v1/charges/' + charge.id, charge)
  }
  return { edge, fetch, writes, requests, objects, pay, race }
}

export function harnessOptions() {
  const persistence = mkdtempSync(join(tmpdir(), 'nectar-receiver-'))
  process.once('exit', () => rmSync(persistence, { recursive: true, force: true }))
  processor = checkoutProcessor()
  return { persistence, localTime: opened, stripeSecret: linkOptions().stripeSecret,
    stripeWebhookSecret: webhookSecret, stripeFetch: processor.fetch }
}

async function result(response, status, error) {
  const body = await response.json()
  assert.equal(response.status, status, body.error)
  assert.equal(body.error, error)
  return body
}

function checkHostedRequest(h, attempt, subtotal = 5025) {
  const form = processor.requests.get(attempt.id)
  const { session } = processor.edge.sessions.get(attempt.id)
  assert.deepEqual([session.status, session.payment_status, session.amount_total, session.livemode],
    ['open', 'unpaid', subtotal + 251, false])
  assert.equal(form.get('mode'), 'payment')
  assert.equal(form.get('payment_method_types[0]'), 'card')
  assert.equal(form.get('adaptive_pricing[enabled]'), 'false')
  for (const [index, name, cents] of [[0, 'Workshop seat', String(subtotal)], [1, 'Tax', '251']]) {
    const item = 'line_items[' + index + ']'
    assert.equal(form.get(item + '[quantity]'), '1')
    assert.equal(form.get(item + '[price_data][product_data][name]'), name)
    assert.equal(form.get(item + '[price_data][unit_amount]'), cents)
    assert.equal(form.get(item + '[price_data][currency]'), 'usd')
  }
  for (const field of ['success_url', 'cancel_url']) assert.equal(form.get(field), h.origin + attempt.returnPath)
  assert.equal(new URL(attempt.url).origin, 'https://checkout.stripe.com')
  assert.equal(form.has('payment_intent_data[setup_future_usage]'), false)
  assert.ok(!/synthetic_click|synthetic_release|later_click|expired_release|expired_click/.test(form.toString()))
}

async function checkCash(api, receipt) {
  const customer = await api('customers/' + receipt.customer)
  const invoice = await api('invoices/' + receipt.invoice)
  assert.equal(invoice.status, 'issued')
  assert.ok(invoice.number)
  assert.deepEqual([invoice.subtotal_cents, invoice.tax_cents, invoice.total_cents, invoice.paidCents, invoice.balanceCents],
    [5025, 251, 5276, 5276, 0])
  assert.deepEqual(customer.ledger.payments.map(p => [p.id, p.method, p.amount_cents]), [[receipt.payment, 'card_external', 5276]])
  assert.deepEqual(customer.ledger.invoices.map(i => i.id), [receipt.invoice])
  assert.deepEqual(customer.billingRecord.receipts.map(r => [r.payment, r.amountCents]), [[receipt.payment, 5276]])
  assert.deepEqual(customer.billingRecord.paymentLinks.map(a => [a.id, a.status, a.payment]), [[receipt.id, 'complete', receipt.payment]])
  assert.deepEqual(customer.subscriptions, [])
  assert.deepEqual(await api('entitlements/' + customer.id), [])
  assert.deepEqual([receipt.subscription, receipt.debitAuthority, receipt.defaultChoice], [null, false, false])
  const trail = await api('audit')
  const stages = ['payment_link.claim', 'payment_link.payment.captured', 'payment_link.invoice.claim', 'payment_link.complete']
  const events = trail.filter(e => e.subject === receipt.id && stages.includes(e.action)).reverse()
  assert.deepEqual(events.map(e => e.action), stages)
  const { intent, charge } = processor.edge.sessions.get(receipt.id)
  assert.ok(JSON.parse(events[0].detail).consentHash === intent.metadata.nectar_native_collection_key)
  assert.equal(JSON.parse(events[1].detail).amountCents, 5276)
  assert.equal(customer.billingRecord.paymentLinks[0].chargeRef, charge.id)
  assert.ok(!/synthetic_click|synthetic_release|later_click/.test(JSON.stringify(trail)))
  const payment = trail.filter(e => e.action === 'payment.record' && e.subject === receipt.payment)
  const issue = trail.filter(e => e.action === 'invoice.issue' && e.subject === receipt.invoice)
  const allocation = trail.filter(e => e.action === 'payment.allocate' && JSON.parse(e.detail).payment === receipt.payment)
  assert.deepEqual([payment.length, issue.length, allocation.length], [1, 1, 1])
  const sequence = [events[1], payment[0], issue[0], allocation[0], events[3]].map(e => e.seq)
  assert.deepEqual(sequence, sequence.toSorted((a, b) => a - b))
}

export async function checkoutReceiverFlow(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  await applyPolicy(h, owner, 'tax.declare', { tax_jurisdiction: 'CA', tax_mode: 'flat_rate', tax_rate: '5', tax_note: 'Synthetic tax' })
  await api('tax.review', { revision: (await api('business')).revision })
  const factor = await api('mfa.totp.start', {})
  await api('mfa.totp.confirm', { factor: factor.factor, code: totp(factor.secret, Date.parse(opened)) })
  const issue = name => api('credential.issue', { name, scopes: ['checkout'] })
  const credential = await issue('Synthetic signup'), server = { bearer: credential.key }
  const second = { bearer: (await issue('Synthetic second receiver')).key }
  const unrelated = { bearer: (await api('credential.issue', { name: 'Synthetic preparer', scopes: ['prepare'] })).key }
  const create = (amount, max_uses) => api('payment_link.create', { kind: 'one_time', name: 'Workshop', description: 'Workshop seat',
    amount, taxable: true, max_uses, confirm: true })
  const link = await create('50.25', 3), changed = await create('50.26', 1)
  const { edge, writes } = processor
  const initialMail = h.mails.length
  async function counts(offer, reserved, uses) {
    const row = (await api('payment-links')).find(l => l.id === offer.id)
    assert.deepEqual([row.reserved, row.uses], [reserved, uses])
  }
  async function signup(tag, offer = link) {
    const shown = await result(await h.raw(offer.path, { headers: json }), 200)
    assert.equal(shown.terms.currency, 'USD')
    assert.equal(shown.terms.totalCents, offer === link ? 5276 : 5277)
    return { name: 'Synthetic buyer', address: '17 Example Lane', billing_email: tag + '@example.test',
      offer_hash: shown.offerHash, attempt_token: shown.attemptToken, language: shown.language }
  }
  const start = (body, auth = server, offer = link) => h.raw(offer.path + '/start', { headers: { origin: h.origin }, ...auth, body })
  async function claim(body, auth, offer) {
    const response = await start(body, auth, offer)
    const attempt = await result(response, 201)
    assert.equal(attempt.status, 'open')
    assert.equal(attempt.orderId, undefined)
    assert.equal(attempt.payment, null)
    assert.equal(attempt.customer, null)
    assert.ok(attempt.invoice, 'An invoice ID is reserved before issue')
    const cookie = response.headers.get('set-cookie')
    assert.ok(cookie.includes('Path=' + attempt.returnPath + '; HttpOnly; SameSite=Lax; Max-Age=86400'))
    return { ...attempt, cookie: cookie.split(';')[0] }
  }
  const path = (a, offer = link) => 'checkout-orders/' + offer.id + '/' + a.id
  const read = (a, status, auth = server) => h.api(path(a), auth, undefined, status)
  const withdraw = (a, auth = server) => h.api('checkout.withdraw', auth, { link: link.id, attempt: a.id })
  const post = (a, action = 'finish', body = confirmed) => h.raw(a.returnPath + '/' + action, { cookie: a.cookie, body })
  const view = a => h.raw(a.returnPath, { cookie: a.cookie, headers: json })
  async function noCash() {
    assert.deepEqual(await api('payments'), [])
    assert.deepEqual((await api('invoices')).data, [])
    assert.deepEqual(await api('customers'), [])
  }

  const html = await h.page(link.path)
  for (const line of ['Cedar Software Inc', 'Workshop seat', 'Subtotal</dt><dd>USD 50.25', 'Tax</dt><dd>USD 2.51',
    'Total</dt><dd>USD 52.76', 'Charge today</dt><dd>USD 52.76', 'type="checkbox" name="confirm" required>',
    'I accept these terms and authorize this exact one-time total through Stripe.',
    'No subscription or future automatic charge is authorized.', 'Continue to Stripe']) assert.ok(html.includes(line), line)
  assert.ok(!html.includes('name="make_default"'))

  // The receiver can contradict a refusal on the same offer. No separate buyer
  // transcript field exists. Even explicit words inside a text field are data.
  const refusal = { ...await signup('refusal'), address: '17 Example Lane. I do not agree to pay USD 52.76.',
    attribution: { consent: true, releaseId: 'expired_release', clickId: 'expired_click' } }
  const assertion = { ...refusal, confirm: true }
  for (const body of [refusal, { ...refusal, confirm: false }])
    await result(await start(body), 400, 'payment_link_confirmation_required')
  for (const extra of [{ buyer_words: 'No' }, { amountMinor: 1 }])
    await result(await start({ ...assertion, ...extra }), 400, 'unexpected_input')
  await result(await start(assertion, { cookie: owner }), 403, 'forbidden')
  await result(await start({ ...assertion, attribution: { ...ids, consent: false } }), 400, 'invalid_checkout_attribution')
  await result(await start(assertion, server, changed), 409, 'payment_link_terms_changed')
  await counts(link, 0, 0)
  assert.deepEqual(writes, [])
  const refused = await claim(assertion)
  checkHostedRequest(h, refused)
  assert.equal((await result(await start(assertion), 201)).id, refused.id)
  await result(await start({ ...assertion, confirm: false }), 400, 'payment_link_confirmation_required')
  const claimEvent = (await api('audit')).find(e => e.subject === refused.id && e.action === 'payment_link.claim')
  assert.equal(claimEvent.actor, 'customer:payment-link')
  const detail = JSON.parse(claimEvent.detail)
  assert.ok(detail.attestedBy === credential.id && detail.consentHash)
  await counts(link, 1, 0)
  await result(await post(refused), 409, 'payment_link_payment_pending')
  assert.equal((await read(refused, 404)).error, 'checkout_order_unavailable')
  await noCash()
  assert.deepEqual(writes, ['/v1/customers', '/v1/checkout/sessions'])

  // Both hosted destinations return to the same page. A browser coming back
  // does not prove cancellation. An expired session with a canceled intent does.
  const pending = await h.page(refused.returnPath, refused.cookie)
  assert.ok(pending.includes('Your signup is awaiting confirmation') && pending.includes('Verify checkout and finish'))
  assert.ok(pending.includes('type="hidden" name="confirm" value="true"') && pending.includes('Continue to Stripe'))
  assert.ok(!pending.includes('USD 52.76') && !pending.includes('data-order-id'))
  assert.equal((await result(await post(refused, 'continue'), 200)).url, refused.url)
  await result(await post(refused, 'cancellation'), 401, 'payment_link_return_required')
  const canceled = edge.sessions.get(refused.id)
  Object.assign(canceled.intent, { status: 'requires_payment_method', amount_received: 0, latest_charge: null })
  edge.expire(refused.id)
  await result(await post(refused), 409, 'payment_link_payment_pending')
  await counts(link, 1, 0)
  canceled.intent.status = 'canceled'
  assert.equal((await result(await post(refused), 200)).status, 'expired')
  assert.equal((await result(await post(refused), 200)).status, 'expired')
  await counts(link, 0, 0)
  await read(refused, 404)

  // Even an owner can use the ordinary public start without attribution.
  // Leave that distinct session open and unpaid through a Worker restart.
  const abandoned = await claim({ ...await signup('abandoned', changed), confirm: true }, { cookie: owner }, changed)
  checkHostedRequest(h, abandoned, 5026)
  await result(await post(abandoned), 409, 'payment_link_payment_pending')
  await counts(changed, 1, 0)
  await result(await h.raw(changed.path, { headers: json }), 409, 'payment_link_exhausted')
  await h.api(path(abandoned, changed), server, undefined, 404)
  await noCash()
  console.log('Receiver assertion opened Checkout. Cancellation released one reservation. Abandonment left one open. No cash.')

  // Distinct starts while neither is a native customer. Only the attempt
  // identifies which purchase to withdraw, complete or reconcile.
  const early = { ...await signup('same'), attribution, confirm: true }
  const late = { ...await signup('same'), attribution: { ...attribution, clickId: 'later_click' }, confirm: true }
  const first = await claim(early), next = await claim(late)
  assert.notEqual(first.id, next.id)
  checkHostedRequest(h, first)
  checkHostedRequest(h, next)
  await counts(link, 2, 0)
  await h.api('checkout.withdraw', owner, { link: link.id, attempt: first.id }, 403)
  await h.api('checkout.withdraw', server, { link: changed.id, attempt: first.id }, 409)
  assert.deepEqual(await withdraw(first), { withdrawn: true })
  await result(await start(early), 409, 'payment_link_state_changed')
  await counts(link, 2, 0)
  await read(first, 404)
  await result(await post(first), 409, 'payment_link_payment_pending')
  await noCash()

  processor.pay(first.id, opened)
  await h.restart(applied)
  assert.equal((await result(await view(abandoned), 200)).status, 'open')
  await counts(changed, 1, 0)
  assert.equal((await result(await view(first), 200)).status, 'open')
  await result(await h.raw(first.returnPath + '/finish', { cookie: first.cookie, headers: { origin: 'https://foreign.example' },
    body: confirmed }), 403, 'forbidden')
  for (const auth of [server, { cookie: owner }, { cookie: next.cookie }])
    await result(await h.raw(first.returnPath + '/finish', { ...auth, headers: { origin: h.origin }, body: confirmed }),
      401, 'payment_link_return_required')
  await result(await post(first, 'finish', { confirm: false }), 400, 'payment_link_confirmation_required')
  await result(await post(first, 'finish', { ...confirmed, paid: true }), 400, 'unexpected_input')
  const paid = edge.sessions.get(first.id)
  paid.session.amount_total++
  await result(await post(first), 409, 'payment_link_evidence_mismatch')
  paid.session.amount_total--
  paid.charge.captured = false
  await result(await post(first), 409, 'stripe_native_captured_charge_required')
  paid.charge.captured = true
  paid.charge.amount_captured--
  await result(await post(first), 409, 'stripe_native_charge_mismatch')
  paid.charge.amount_captured++
  await read(first, 404)
  await noCash()

  const [winner, loser] = await processor.race(first.id, () => post(first))
  const receipt = await result(winner, 200)
  await result(loser, 409, 'precondition_failed')
  assert.equal(receipt.status, 'complete')
  assert.deepEqual(await result(await post(first), 200), receipt)
  assert.deepEqual(await result(await view(first), 200), receipt)
  await checkCash(api, receipt)
  await counts(link, 1, 1)
  const order = await read(first)
  assert.ok(receipt.orderId && order.paidStart.eventId)
  assert.deepEqual(order, { orderId: receipt.orderId, amountMinor: 5276, currency: 'USD', purchasedAt: opened,
    paidStart: { eventId: order.paidStart.eventId, occurredAt: applied }, refundedMinor: 0, attribution: null })
  await result(await start({ ...await signup('SAME'), confirm: true, attribution }), 409, 'payment_link_existing_customer')
  await read(next, 404)
  assert.equal((await result(await view(next), 200)).status, 'open')

  // This already-open Checkout needs independent paid evidence too.
  processor.pay(next.id, applied)
  const other = await result(await post(next), 200)
  await checkCash(api, other)
  for (const field of ['orderId', 'customer', 'payment', 'invoice']) assert.notEqual(other[field], receipt[field])
  const attributed = await read(next)
  assert.ok(attributed.paidStart.eventId && attributed.paidStart.eventId !== order.paidStart.eventId)
  assert.deepEqual(attributed, { orderId: other.orderId, amountMinor: 5276, currency: 'USD', purchasedAt: applied,
    paidStart: { eventId: attributed.paidStart.eventId, occurredAt: applied }, refundedMinor: 0,
    attribution: { releaseId: ids.releaseId, clickId: 'later_click' } })
  assert.deepEqual((await api('customers?search=same%40example.test')).map(c => c.id).sort(), [other.customer, receipt.customer].sort())
  await counts(link, 0, 2)
  console.log('Concurrent finishes recorded one USD 52.76 payment. A second open attempt at the same email paid independently.')

  const recorded = await h.page(next.returnPath, next.cookie)
  const proof = await api('payments/' + other.payment + '/receipt')
  assert.ok(proof.number && recorded.includes(proof.number))
  assert.equal(proof.custody, 'recorded_cash')
  assert.deepEqual(proof.provenance.map(p => [p.kind, p.id]), [['payment_link_checkout', next.id]])
  assert.deepEqual(proof.allocations.map(a => [a.invoice, a.amountCents]), [[other.invoice, 5276]])
  assert.ok(recorded.includes('Your payment is recorded') && recorded.includes('USD 52.76'))
  assert.ok(recorded.includes('data-order-id="' + other.orderId + '"') && recorded.includes('Receipt'))
  assert.ok(!recorded.includes('/cancellation'))
  assert.ok(!/synthetic_release|later_click|paidStart|refundedMinor/.test(recorded + JSON.stringify(other)))
  assert.equal((await h.raw(next.returnPath, server)).status, 401)
  assert.equal((await h.raw('/portal', { cookie: next.cookie })).status, 401)
  await h.api('customers/' + other.customer, next.cookie, undefined, 401)
  await h.api(path(next), next.cookie, undefined, 401)
  await h.api(path(next), owner, undefined, 403)
  await h.api(path({ id: other.orderId }), server, undefined, 404)
  await h.api('checkout-orders', server, undefined, 404)
  for (const resource of ['customers/' + other.customer, 'invoices/' + other.invoice, 'payments/' + other.payment + '/receipt',
    'entitlements/' + other.customer, 'audit', 'payment-links']) await h.api(resource, server, undefined, 403)
  const refund = { invoice: other.invoice, amount: '10.00', destination: 'original', reason: 'Synthetic return', confirm: true }
  for (const action of ['invoice.refund.preview', 'invoice.refund.prepare', 'invoice.refund.execute']) {
    await h.api(action, server, refund, 403)
    assert.equal((await api(action, refund, 409)).error, 'verified_test_card_capture_required')
  }
  await h.api('invoice.refund.execute', next.cookie, refund, 401)
  await h.api('payment.record', server, { customer: other.customer, amount: '52.76' }, 403)
  await h.api('processor.event.consume', server, {}, 403)
  await result(await start({ ...late, attribution: { ...late.attribution, consent: false } }), 400, 'invalid_checkout_attribution')
  assert.deepEqual(await read(next), attributed)

  // An incomplete refund is a hold. Its resolution exposes the same attribution.
  // A different current checkout credential can read and withdraw the known pair.
  await processorEvents(h, next, read, attributed)
  const reconciled = { ...attributed, refundedMinor: 1000 }
  await api('credential.revoke', { key: credential.id })
  await read(next, 401)
  assert.deepEqual(await read(next, 200, second), reconciled)
  assert.deepEqual(await withdraw(next, second), { withdrawn: true })
  await result(await start(late, second), 409, 'payment_link_state_changed')
  const withdrawn = { ...reconciled, attribution: null }
  assert.deepEqual(await read(next, 200, second), withdrawn)
  assert.deepEqual(await read(first, 200, second), order)
  assert.deepEqual(await result(await post(next), 200), other)
  assert.equal((await api('payments')).length, 2)
  assert.equal((await api('invoices')).data.length, 2)

  // A real policy change between capture and return can block issue even
  // though the processor has already taken the original, exact amount.
  const oldQuote = await signup('old-quote')
  const held = await claim({ ...await signup('held'), attribution, confirm: true }, second)
  checkHostedRequest(h, held)
  const unavailable = { error: 'checkout_order_unavailable' }
  const hold = { error: 'checkout_reconciliation_required' }
  await result(await post(held), 409, 'payment_link_payment_pending')
  assert.deepEqual(await read(held, 404, second), unavailable)
  processor.pay(held.id, applied)
  assert.deepEqual(await read(held, 404, second), unavailable)
  await applyPolicy(h, owner, 'tax.declare', { tax_jurisdiction: 'CA', tax_mode: 'flat_rate', tax_rate: '6', tax_note: 'Synthetic change' })
  await api('tax.review', { revision: (await api('business')).revision })
  await result(await start({ ...oldQuote, attribution, confirm: true }, second), 409, 'payment_link_terms_changed')
  const finishes = await processor.race(held.id, () => post(held))
  assert.deepEqual(finishes.map(r => r.status), [409, 409])
  const errors = await Promise.all(finishes.map(async r => (await r.json()).error))
  assert.deepEqual(errors.sort(), ['payment_link_terms_changed', 'precondition_failed'])
  const recording = await result(await view(held), 200)
  assert.equal(recording.status, 'recording_invoice')
  assert.equal(recording.orderId, undefined)
  assert.ok((await h.page(held.returnPath, held.cookie)).includes('the invoice is being prepared. Do not pay again.'))
  const response = await h.raw('/api/nectar/' + path(held), second)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await result(response, 409, hold.error), hold)
  assert.deepEqual(await h.api(path(held, changed), second, undefined, 404), unavailable)
  assert.deepEqual(await read({ id: 'unknown' }, 404, second), unavailable)
  await read(held, 401, server)
  await read(held, 401, held.cookie)
  await read(held, 403, owner)
  await read(held, 403, unrelated)
  // The owner can trace the attempt without obtaining the buyer's cookie.
  const invoiceClaim = (await api('audit')).find(e => e.subject === held.id && e.action === 'payment_link.invoice.claim')
  const { customer } = JSON.parse(invoiceClaim.detail)
  const account = await api('customers/' + customer)
  const entry = account.billingRecord.paymentLinks.find(a => a.id === held.id)
  assert.deepEqual([entry.link, entry.status, entry.invoice, entry.payment], [link.id, 'captured', null, recording.payment])
  assert.deepEqual(account.ledger.invoices, [])
  const cash = await api('payments/' + entry.payment + '/receipt')
  assert.deepEqual([cash.custody, cash.amountCents, cash.unallocatedCents, cash.allocations], ['recorded_cash', 5276, 5276, []])
  assert.deepEqual(await withdraw(held, second), { withdrawn: true })
  assert.deepEqual(await read(held, 409, second), hold)
  await h.assertStorageExcludes([ids.releaseId, ids.clickId, 'later_click'])
  await counts(link, 1, 2)
  assert.equal(h.mails.length, initialMail)
  assert.deepEqual(writes, Array.from({ length: 5 }, () => ['/v1/customers', '/v1/checkout/sessions']).flat())
  await h.restart('2026-10-23T12:01:00.000Z')
  await result(await view(held), 401, 'payment_link_return_required')
  assert.deepEqual(await read(held, 409, second), hold)
  async function retained() {
    await read(held, 401, server)
    await result(await view(next), 401, 'payment_link_return_required')
    await result(await view(abandoned), 401, 'payment_link_return_required')
    assert.deepEqual(await read(next, 200, second), withdrawn)
    await h.api(path(abandoned, changed), second, undefined, 404)
    await counts(changed, 1, 0)
    await counts(link, 1, 2)
    assert.deepEqual(await api('payments/' + recording.payment + '/receipt'), cash)
    assert.equal((await api('payments')).length, 3)
    assert.equal((await api('invoices')).data.length, 2)
    await h.assertStorageExcludes([ids.releaseId, ids.clickId, 'later_click'])
  }
  await retained()
  const base = process.env.NECTAR_RECEIVER_BASE_SERVER
  if (base) {
    // Change only the Worker, keeping the same D1, sessions and test clock.
    await h.restart(undefined, base)
    assert.deepEqual(await read(held, 404, second), unavailable)
    await retained()
    await h.restart(undefined, 'dist/server')
    assert.deepEqual(await read(held, 409, second), hold)
    await retained()
    console.log('Retained store across undo and reapply. Only the held read changed from 409 to 404 and back.')
  }
  await checkCash(api, other)
  const audit = (await api('audit')).filter(e => e.subject === held.id)
  assert.deepEqual(audit.filter(e => ['payment_link.payment.captured', 'payment_link.invoice.claim', 'payment_link.complete']
    .includes(e.action)).reverse().map(e => e.action), ['payment_link.payment.captured', 'payment_link.invoice.claim'])
  assert.equal(writes.length, 10)
  assert.equal(h.mails.length, initialMail)
  console.log('USD 10.00 refund reconciled. Tax change held USD 52.76 unallocated. Receiver got only a reconciliation error.')
}

// The receiver never initiates a refund. Deliver signed test events, backed by
// independent GETs for the event, original charge, refund and balance debit.
async function processorEvents(h, attempt, read, original) {
  const { edge, objects } = processor
  const { charge, intent } = edge.sessions.get(attempt.id)
  const created = Date.parse(applied) / 1000
  const deliver = (id, type, object, options) => {
    const event = { object: 'event', type, id, account: 'acct_link_test', created,
      livemode: false, data: { object: { ...object } } }
    objects.set('/v1/events/' + id, event)
    return deliverProcessorEvent(h, event, { delta: 60, ...options })
  }
  const payment = () => deliver('evt_paid', 'payment_intent.succeeded', intent)
  assert.equal((await payment()).replayed, false)
  assert.equal((await payment()).replayed, true)
  assert.deepEqual(await read(attempt), original)
  const refund = { object: 'refund', id: 're_lab', charge: charge.id, payment_intent: charge.payment_intent,
    livemode: false, status: 'succeeded', created, currency: 'usd', amount: 1000, balance_transaction: null }
  objects.set('/v1/refunds/' + refund.id, refund)
  const update = (id, options) => deliver(id, 'refund.updated', refund, options)
  await update('evt_unverified', { signature: false, status: 401 })
  assert.deepEqual(await read(attempt), original)
  charge.amount_refunded = refund.amount
  await update('evt_missing_debit')
  assert.equal((await read(attempt, 409)).error, 'checkout_refund_incomplete')
  refund.balance_transaction = 'txn_lab'
  objects.set('/v1/balance_transactions/txn_lab', { object: 'balance_transaction', id: 'txn_lab', type: 'refund',
    source: refund.id, amount: -1000, fee: 0, net: -1000, currency: 'usd', status: 'available', created, available_on: created })
  const race = await Promise.all([update('evt_debit'), update('evt_debit')])
  assert.deepEqual(race.map(r => r.replayed).sort(), [false, true])
  assert.equal((await update('evt_debit')).replayed, true)
  assert.deepEqual(await read(attempt), { ...original, refundedMinor: 1000 })
}
