import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { checkoutAssent } from './checkout-assent.mjs'
import { manager } from './checkout-assent-access.mjs'
import { totp } from './mfa.mjs'
import { paymentLinksEdge } from './payment-links.mjs'
import { deliverProcessorEvent, webhookSecret } from './processor-events.mjs'

const start = '2026-10-22T06:59:00.000Z', captured = '2026-10-22T06:59:15.000Z', applied = '2026-10-22T07:00:00.000Z'
const account = 'acct_link_test'
let edge, objects
export function harnessOptions() {
  const persistence = mkdtempSync(join(tmpdir(), 'nectar-checkout-'))
  process.once('exit', () => rmSync(persistence, { recursive: true, force: true }))
  edge = paymentLinksEdge()
  objects = new Map()
  return { persistence, localTime: start, stripeSecret: 'synthetic-nectar-1', stripeWebhookSecret: webhookSecret,
    stripeFetch: request => {
      const path = new URL(request.url).pathname
      if (request.method === 'GET' && objects.has(path)) return Response.json(objects.get(path))
      return edge.fetch(request)
    } }
}

export async function checkoutOrdersFlow(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  const factor = await api('mfa.totp.start', {})
  await api('mfa.totp.confirm', { factor: factor.factor, code: totp(factor.secret, Date.parse(start)) })
  const issue = (scopes, status) => api('credential.issue', { name: 'Synthetic receiver', scopes }, status)
  await issue(['checkout','prepare'], 400)
  const receiver = await issue(['checkout']), server = { bearer: receiver.key }, reader = { bearer: (await issue(['prepare'])).key }
  await h.api('payments', server, undefined, 403)
  for (const action of ['payment.record','payment.allocate','invoice.refund.execute','processor.event.consume'])
    await h.api(action, server, {}, 403)
  const link = await api('payment_link.create', { name: 'Seat', description: 'Synthetic workshop', kind: 'one_time', amount: '75', confirm: true })
  const ids = { releaseId: 'release_42', clickId: 'click-7' }, attribution = { ...ids, consent: true }
  const payload = async (tag, offer = link) => {
    const shown = await (await h.raw(offer.path, { headers: { accept: 'application/json' } })).json()
    return { language: 'en', offer_hash: shown.offerHash, attempt_token: shown.attemptToken, confirm: true,
      name: 'Synthetic signup', billing_email: `${tag}@example.test`, address: 'Synthetic lane', utm_source: 'editable' }
  }
  const claim = async (body, auth = server, status = 201, offer = link) => {
    const response = await h.raw(offer.path + '/start', { ...auth, headers: { origin: h.origin }, body })
    const result = await response.json()
    assert.equal(response.status, status, result.error)
    assert.doesNotMatch(JSON.stringify(result), /click-7|release_42|attribution":|paidStart|refundedMinor/)
    return { ...result, cookie: response.headers.get('set-cookie')?.split(';')[0] }
  }
  const finish = async (claim, status = 200) => {
    const response = await h.raw(claim.returnPath + '/finish', { cookie: claim.cookie, body: { confirm: true } })
    const result = await response.json()
    assert.equal(response.status, status, result.error)
    return result
  }
  const path = (attempt, offer = link) => `checkout-orders/${offer.id}/${attempt.id}`
  const read = (attempt, status = 200) => h.api(path(attempt), server, undefined, status)
  const body = { ...await payload('first'), attribution }
  for (const auth of [{}, reader, { cookie: owner }]) await claim(body, auth, 403)
  for (const invalid of [{ ...ids, consent: false }, ids, { ...attribution, clickId: 'private@example.test' },
    { ...attribution, raw: 'synthetic-raw-reference' }, { consent: true, clickId: ids.clickId }])
    await claim({ ...body, attribution: invalid }, server, 400)
  await claim({ ...body, amountMinor: 1 }, server, 400)
  assert.equal(edge.calls.length, 0)
  const first = await claim(body)
  assert.equal(first.orderId, undefined)
  await claim({ ...body, attribution: { ...attribution, clickId: 'changed' } }, server, 409)
  assert.equal((await claim(body)).id, first.id)
  await finish(first, 409)
  await read(first, 404)
  const complete = attempt => {
    edge.complete(attempt.id)
    const { charge } = edge.sessions.get(attempt.id)
    charge.created = Date.parse(captured) / 1000
    objects.set('/v1/charges/' + charge.id, charge)
    return charge
  }
  const charge = complete(first)
  await h.restart(applied)
  edge.setFault('wrong-customer')
  await finish(first, 409)
  await read(first, 404)
  edge.setFault(null)
  const receipt = await finish(first)
  assert.equal(receipt.status, 'complete')
  const { orderId } = receipt
  assert.match(orderId, /^[A-Za-z0-9_-]{1,128}$/)
  assert.ok(![first.id, receipt.customer, receipt.invoice, receipt.payment, charge.id, charge.payment_intent, body.attempt_token].includes(orderId))
  assert.deepEqual(await finish(first), receipt)
  const html = await (await h.raw(first.returnPath, { cookie: first.cookie })).text()
  assert.ok(html.includes(`data-order-id="${orderId}"`))
  const browser = await (await h.raw(first.returnPath, { cookie: first.cookie, headers: { accept: 'application/json' } })).json()
  assert.deepEqual(browser, receipt)
  assert.doesNotMatch(html + JSON.stringify(browser), /release_42|click-7|purchasedAt|paidStart|refundedMinor|attribution/)
  assert.equal((await h.raw(first.returnPath)).status, 401)
  for (const auth of [owner, reader]) await h.api(path(first), auth, undefined, 403)
  await h.api(path(first), undefined, undefined, 401)
  await h.api(path(first, { id: orderId }), server, undefined, 404)
  await h.api(path({ id: orderId }), server, undefined, 404)
  const order = await read(first)
  const signed = await manager(h, owner)
  const evidence = await signed.read(receipt.customer)
  // Receiver handoff consent and an editable campaign are not marketing answers.
  assert.deepEqual([evidence.marketingChoice, evidence.identityProof, evidence.settlement], ['unknown', 'unknown', 'unknown'])
  assert.deepEqual(evidence.capture, { capturedAt: captured, allocatedAt: applied, amountCents: 7500,
    recordedRefundCents: 0, recordedReversalCents: 0 })
  const checkRefund = async recordedRefundCents => {
    assert.deepEqual(await signed.read(receipt.customer), { ...evidence, capture: { ...evidence.capture, recordedRefundCents } })
  }
  assert.match(order.paidStart.eventId, /^[A-Za-z0-9_-]{1,128}$/)
  assert.deepEqual(order, { orderId, amountMinor: 7500, currency: 'USD', purchasedAt: captured, refundedMinor: 0,
    paidStart: { eventId: order.paidStart.eventId, occurredAt: applied }, attribution: ids })
  const day = value => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Los_Angeles' }).format(new Date(value))
  assert.equal(day(order.purchasedAt), '2026-10-21')
  assert.equal(day(order.paidStart.occurredAt), '2026-10-22')
  assert.notEqual(order.paidStart.eventId, orderId)
  assert.ok(!html.includes(order.paidStart.eventId))
  assert.doesNotMatch(JSON.stringify(await api('audit')), /click-7|release_42/)

  const second = await claim(await payload('second'), {})
  const otherCharge = complete(second)
  assert.equal((await h.raw(second.returnPath, { cookie: first.cookie })).status, 401)
  const secondReceipt = await finish(second)
  const other = await read(second)
  assert.equal(other.attribution, null)
  assert.notEqual(other.paidStart.eventId, order.paidStart.eventId)
  assert.notEqual(other.orderId, orderId)
  const refund = (target, id, amount, status = 'succeeded') => {
    const created = Date.parse(applied) / 1000, debit = 'txn_' + id
    const value = { object: 'refund', id, amount, currency: 'usd', status, created, livemode: false,
      charge: target.id, payment_intent: target.payment_intent, balance_transaction: debit }
    objects.set('/v1/refunds/' + id, value)
    objects.set('/v1/balance_transactions/' + debit, { id: debit, object: 'balance_transaction', type: 'refund', source: id,
      amount: -amount, fee: 25, net: -amount - 25, status: 'available', currency: 'usd', created, available_on: created })
    return value
  }
  const deliver = (id, value, status = 200) => {
    const type = value.object === 'payout' ? 'payout.paid' : 'refund.updated'
    const event = { object: 'event', id, type, account, livemode: false, created: value.created, data: { object: value } }
    objects.set('/v1/events/' + id, event)
    const delta = (Date.parse(h.vars.NECTAR_LOCAL_TIME) - Date.parse('2026-10-22T12:00:00Z')) / 1000
    return deliverProcessorEvent(h, event, { delta, status })
  }
  await deliver('other', refund(otherCharge, 'other_return', 500))
  assert.deepEqual(await read(second), { ...other, refundedMinor: 500 })
  const conflict = refund(charge, 'wrong_intent', 400)
  conflict.payment_intent = otherCharge.payment_intent
  await deliver('conflict', conflict, 409)
  const twenty = refund(charge, 'partial', 2000, 'pending')
  await deliver('pending', twenty)
  await deliver('failed', refund(charge, 'declined', 1000, 'failed'))
  await checkRefund(0)
  assert.deepEqual(await read(first), order)
  twenty.status = 'succeeded'
  const debit = twenty.balance_transaction
  twenty.balance_transaction = null
  await deliver('incomplete', twenty)
  await read(first, 409)
  await checkRefund(null)
  twenty.balance_transaction = debit
  await deliver('twenty', twenty)
  assert.deepEqual(await read(first), { ...order, refundedMinor: 2000 })
  await h.restart('2026-10-22T07:02:00.000Z')
  assert.equal((await deliver('twenty', twenty)).replayed, true)
  await deliver('twenty_again', twenty)
  await checkRefund(2000)
  assert.deepEqual(await read(first), { ...order, refundedMinor: 2000 })
  const ten = refund(charge, 'another', 1000)
  // A reconciled payout can prove the same debit before its refund event.
  const payout = { object: 'payout', id: 'batch', automatic: true, livemode: false, status: 'paid',
    amount: 6475, currency: 'usd', created: ten.created, balance_transaction: 'batch_debit' }
  const debitRow = objects.get('/v1/balance_transactions/' + ten.balance_transaction)
  objects.set('/v1/payouts/batch', payout)
  objects.set('/v1/balance_transactions/batch_debit', { ...debitRow, type: 'payout', id: 'batch_debit',
    source: payout.id, amount: -6475, fee: 0, net: -6475 })
  objects.set('/v1/balance_transactions', { object: 'list', has_more: false, data: [
    { ...debitRow, source: ten }, { ...debitRow, source: null, type: 'charge', id: 'batch_item', amount: 7500, fee: 0, net: 7500 },
  ] })
  await deliver('payout', payout)
  assert.deepEqual(await read(first), { ...order, refundedMinor: 3000 })
  await deliver('ten', ten)
  await deliver('ten', ten)
  await deliver('reassigned', refund(otherCharge, ten.id, ten.amount), 409)
  assert.deepEqual(await read(first), { ...order, refundedMinor: 3000 })
  assert.deepEqual(await read(second), { ...other, refundedMinor: 500 })
  assert.deepEqual(await finish(first), receipt)
  assert.equal(edge.calls.filter(row => row.operation === 'checkout').length, 2)
  await h.assertStorageExcludes(['synthetic-raw-reference','private@example.test'])
  // A later invoice and different receipt on this account cannot move the start or the refund.
  const customer = receipt.customer
  const line = await api('charge.add', { customer, amount: '20', description: 'Separate order', effective_date: '2026-10-22' })
  const { id: invoice } = await api('invoice.manual', { customer, charges: [line.charge], service_date: '2026-10-22' })
  await api('invoice.approve', { invoice, acknowledge: true })
  await api('invoice.finalise', { invoice, issue_date: '2026-10-22' })
  const { payment } = await api('payment.record', { customer, amount: '20', received_on: '2026-10-22', method: 'check', reference: 'separate' })
  await api('payment.allocate', { invoice, payment, amount: '20' })
  assert.deepEqual(await read(first), { ...order, refundedMinor: 3000 })

  await checkRefund(3000)
  const product = (await api('product.create', { code: 'trial', name: 'Trial' })).id
  const price = (await api('price.create', { product, kind: 'flat', unit_amount: '75' })).id
  const trial = await api('payment_link.create', { name: 'Trial', price: [price], trial_days: 7, months: 1,
    auto_renew: true, uplift_percent: '0', notice_days: 7, confirm_single: true, confirm: true })
  const trialBody = await payload('trial', trial)
  await claim({ ...trialBody, attribution }, server, 400, trial)
  const setup = await claim(trialBody, {}, 201, trial)
  edge.complete(setup.id)
  assert.equal((await finish(setup)).orderId, undefined)
  await h.api(path(setup, trial), server, undefined, 404)

  const optional = { consent: true, releaseId: 'release_only' }
  const withdrawal = { ...await payload('withdraw'), attribution: optional }
  const third = await claim(withdrawal)
  complete(third)
  await finish(third)
  const before = await read(third)
  assert.deepEqual(before.attribution, { releaseId: 'release_only' })
  const target = { link: link.id, attempt: third.id }
  await h.api('checkout.withdraw', reader, target, 403)
  await h.api('checkout.withdraw', server, { ...target, link: trial.id }, 409)
  assert.deepEqual(await read(third), before)
  await h.api('checkout.withdraw', server, target)
  await claim(withdrawal, server, 409)
  assert.deepEqual(await read(third), { ...before, attribution: null })
  assert.deepEqual(await read(first), { ...order, refundedMinor: 3000 })
  await deliver('excess', refund(otherCharge, 'excess', 7500))
  await read(second, 409)
  assert.equal((await signed.read(secondReceipt.customer)).capture.recordedRefundCents, null)
  await checkRefund(3000)

  const privacy = await api('erasure.request', { customer: receipt.customer })
  const mail = h.mails.findLast(value => [value.to].flat().includes(body.billing_email))
  const confirmation = new URL(`${mail.text} ${mail.html}`.match(/https?:\/\/[^\s"<]+\/erase\/[a-f0-9]{64}/)[0]).pathname
  assert.equal((await h.raw(confirmation, { form: new URLSearchParams({ confirm: 'yes' }) })).status, 200)
  await api('erasure.approve', { request: privacy.id, confirm: true })
  await h.restart()
  await finish(first, 401)
  await read(first, 404)
  await h.assertStorageExcludes([ids.clickId, ids.releaseId, optional.releaseId, orderId])
  assert.deepEqual(await read(third), { ...before, attribution: null })
  await h.restart('2026-10-24T12:00:00.000Z')
  await finish(third, 401)
  assert.deepEqual(await read(third), { ...before, attribution: null })
  await api('mfa.verify', { code: totp(factor.secret, Date.parse(h.vars.NECTAR_LOCAL_TIME)) })
  await api('credential.revoke', { key: receiver.id })
  await read(third, 401)
  await checkoutAssent(h, owner, edge, signed, factor)
}
