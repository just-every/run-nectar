import assert from 'node:assert/strict'
import { totp } from './mfa.mjs'
import { harnessOptions as nativeOptions } from './native-collection.mjs'
import { retryEdge } from './retry-edge.mjs'
import { trialManager } from './trial-outcomes.mjs'

const start = '2026-10-22T10:00:00Z'
let edge, calls
export function harnessOptions() {
  edge = retryEdge()
  calls = 0
  return { ...nativeOptions(), localTime: start, stripeFetch: request => {
    calls++
    return edge.fetch(request)
  } }
}

export async function trialRetryFlow(h, owner) {
  const { agent, api, read, state } = await trialManager(h, owner, { from: '2026-09-01', to: '2026-09-02' })
  const factor = await api('mfa.totp.start', {})
  await api('mfa.totp.confirm', { factor: factor.factor, code: totp(factor.secret, Date.parse(start)) })
  await api('portal.configure', { hosts: [h.origin], parents: [] })
  const { id: customer } = await api('customer.create', { external_id: 'retry', name: 'Private retry',
    billing_email: 'retry@example.test' })
  const { id: product } = await api('product.create', { code: 'retry', name: 'Private service' })
  const { id: price } = await api('price.create', { product, kind: 'flat', unit_amount: '100', taxable: false })
  const { id: subscription } = await api('subscription.create', { customer, start_date: '2026-08-01', price: [price],
    trial_end: '2026-09-01', trial_payment: 'card' })
  await api('trial.resolve', { subscription })
  const run = await api('billrun.prepare', { period: '2026-09' })
  const [{ id: invoice }] = (await api('runs/' + run.id)).invoices
  const view = () => api('invoices/' + invoice)
  edge.rules.set('synthetic-nectar-native-card-1', { code: 'processing_error', recoverAt: 2 })
  await api('collection.customer.bind', { customer, account_ref: 'synthetic-nectar-native-account-1',
    stripe_customer_ref: 'synthetic-nectar-native-customer-1', confirm: true })
  const issue_date = '2026-10-22'
  const request = await api('automatic.collection.prepare', { invoice, issue_date, enable_retries: true })
  const session = await api('portal.session.issue', { customer, origin: h.origin, audience: 'hosted' })
  const path = '/portal/automatic-collections/' + request.id + '?session=' + encodeURIComponent(session.token)
  const consent = { request: request.id, basis_hash: request.basis }
  assert.equal((await h.raw(path, { body: { ...consent, accept: true } })).status, 200)
  await api('automatic.collection.decide', { ...consent, decision: 'approved', confirm: true, confirm_single: true })
  await api('invoice.approve', { invoice, acknowledge: true })
  const check = async (paid, uncertain) => {
    const before = await state(), network = calls
    const { coverage, available, reasons, totals } = await read()
    assert.deepEqual([coverage, available, reasons], uncertain
      ? ['partial', false, ['payment_evidence_incomplete']] : ['complete', true, []])
    assert.deepEqual([totals.due, totals.converted, totals.withAppliedPayment, totals.paidOnRetry,
      totals.convertedWithoutPayment, totals.paymentUncertain], [1, 1, paid, paid, 1 - paid, uncertain])
    assert.equal(calls, network)
    assert.deepEqual(await state(), before)
  }
  await check(0, 0)
  await api('invoice.finalise', { invoice, issue_date })
  const failed = await view()
  const at = Date.parse(start) + 4 * 3600000
  assert.deepEqual([failed.attempt_count, failed.next_payment_attempt, failed.paidCents], [1, at, 0])
  await check(0, 0)

  // A lost response leaves only a claim. Reading cannot settle it or retry.
  const tick = async () => assert.equal((await h.raw('/cdn-cgi/local/scheduled?time=' + at +
    '&cron=' + encodeURIComponent('* * * * *'))).status, 200)
  edge.setTime(at)
  await h.advanceClock(new Date(at).toISOString())
  edge.lose()
  await tick()
  assert.equal(edge.writes.length, 2)
  assert.equal((await view()).allocations.length, 0)
  await check(0, 1)
  await tick()
  await tick()
  const paid = await view()
  assert.deepEqual([paid.paidCents, paid.allocations.length, paid.attempt_count, edge.writes.length], [10000, 1, 2, 2])
  await check(1, 0)
  assert.deepEqual(agent.points.filter(point => !point.ok), [])
  console.log('Approved draft, retry schedule and lost response produced no payment count until native application')
}
