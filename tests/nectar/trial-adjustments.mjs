import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { harnessOptions as persistent } from './delegated-reads.mjs'
import { processorEdge } from './processor-edge.mjs'
import { deliverProcessorEvent, webhookSecret } from './processor-events.mjs'
import { adjustments } from './reminder-recovery-evidence.mjs'
import { allocationReads, checkTrialApplications } from './allocation-reads.mjs'
import { trialManager } from './trial-outcomes.mjs'

let edge
export function harnessOptions() {
  const secret = randomUUID()
  edge = processorEdge({ secret })
  return { ...persistent(), localTime: '2026-10-22T10:00:00Z', stripeFetch: edge.fetch,
    stripeSecret: secret, stripeWebhookSecret: webhookSecret }
}

export async function trialAdjustmentsFlow(h, owner) {
  const { api, agent, read, state } = await trialManager(h, owner, { from: '2026-09-01', to: '2026-09-02' })
  const { id: customer } = await api('customer.create', { external_id: 'adjustments', name: 'Private adjustments',
    billing_email: 'adjustments@example.test' })
  const { id: product } = await api('product.create', { code: 'adjustments', name: 'Private service' })
  const { id: price } = await api('price.create', { product, kind: 'flat', unit_amount: '150', taxable: false })
  for (let n = 0; n < 3; n++) {
    const { id: subscription } = await api('subscription.create', { customer, start_date: '2026-08-01', price: [price],
      trial_end: '2026-09-01', trial_payment: 'card' })
    await api('trial.resolve', { subscription })
  }
  const run = await api('billrun.prepare', { period: '2026-09' })
  const { invoices } = await api('runs/' + run.id)
  assert.equal(invoices.length, 3)
  for (const { id: invoice, total_cents } of invoices) {
    assert.equal(total_cents, 15000)
    await api('invoice.approve', { invoice, acknowledge: true })
    await api('invoice.finalise', { invoice, issue_date: '2026-10-01' })
  }
  await api('collection.customer.bind', { customer, account_ref: edge.account, stripe_customer_ref: edge.customerRef, confirm: true })
  const [c, d] = invoices
  const prior = edge.seed(d.id, 1000, 'prior')
  const event = edge.event('synthetic-prior', 'charge.succeeded', prior.charge)
  assert.equal((await deliverProcessorEvent(h, event, { delta: -7200 })).replayed, false)
  const observe = async () => {
    const before = await state(), calls = edge.calls.length
    const result = await read()
    assert.equal(edge.calls.length, calls)
    assert.deepEqual(await state(), before)
    return result
  }
  const initial = await observe()
  assert.equal(initial.totals.withAppliedPayment, 1)

  // The same signed webhook fixtures as reminder recovery, now applied to
  // sibling recurring invoices. One refund success has no debit until update.
  await adjustments(h, api, edge, { c, d, prior }, async () => {
    const { book, evidence } = await allocationReads(agent, api)
    const asOf = h.vars.NECTAR_LOCAL_TIME
    const incomplete = await book({ from: '2026-10-22T10:00:00Z', to: asOf, asOf })
    assert.deepEqual([incomplete.coverage, incomplete.amounts[0].atCutoff.refundedCents,
      incomplete.amounts[0].atCutoff.allocatedCents], ['partial', null, 20000])
    assert.equal((await evidence({ invoice: c.id, asOf })).evidence.refunds, null)
    const { available, coverage, reasons, totals } = await observe()
    assert.deepEqual([available, coverage, reasons], [false, 'partial', ['refund_evidence_incomplete']])
    assert.deepEqual([totals.due, totals.withAppliedPayment, totals.withVerifiedRefund, totals.refundUncertain], [3, 2, 0, 1])
  })
  await h.restart()
  const { available, coverage, reasons, totals } = await observe()
  assert.deepEqual([available, coverage, reasons], [true, 'complete', []])
  assert.deepEqual(totals, { ...initial.totals, convertedWithPayment: 2, withAppliedPayment: 2,
    convertedWithoutPayment: 1, withVerifiedRefund: 2, withReversal: 1, withAnyReturn: 2 })
  await checkTrialApplications(agent, api, invoices, h.vars.NECTAR_LOCAL_TIME, totals)
  assert.equal((await api('payments')).length, 3)
  // The extension crosses the 25-hour Los Angeles day. UTC midnight and
  // the previous offset both put it in the wrong cohort.
  const { id: extension } = await api('subscription.create', { customer, start_date: '2026-10-01', price: [price],
    trial_end: '2026-10-31', trial_payment: 'none' })
  await api('trial.extend', { subscription: extension, days: 2 })
  const november = { from: '2026-11-02', to: '2026-11-03' }
  await h.advanceClock('2026-11-02T07:59:59.999Z')
  const before = await read(november)
  assert.deepEqual([before.observedOn, before.coverage, before.totals], ['2026-11-01', 'partial', null])
  assert.equal((await read({ from: '2026-10-31', to: november.from })).coverage, 'no_source')
  await h.advanceClock('2026-11-02T08:00:00Z')
  await api('trial.resolve', { subscription: extension })
  const after = await read(november)
  assert.deepEqual([after.observedOn, after.totals.due, after.totals.endedUnpaid], [november.from, 1, 1])

  // A second positive paid period on the same trial cannot grow any count.
  const october = await api('billrun.prepare', { period: '2026-10' })
  const { id: invoice } = (await api('runs/' + october.id)).invoices.find(i => i.subscription_id === c.subscription_id)
  await api('invoice.approve', { invoice, acknowledge: true })
  await api('invoice.finalise', { invoice, issue_date: '2026-11-02' })
  const { payment } = await api('payment.record', { customer, amount: '150', method: 'bank_transfer',
    received_on: '2026-11-02', reference: 'private-renewal' })
  await api('payment.allocate', { invoice, payment, amount: '150' })
  assert.equal((await api('invoices/' + invoice)).paidCents, 15000)
  assert.deepEqual((await observe()).totals, totals)
  assert.deepEqual(agent.points.filter(point => !point.ok), [])
  console.log('Two trials with applications, two with verified refunds, one with a reversal, one sibling without payment')
}
