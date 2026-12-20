import assert from 'node:assert/strict'
import { deliverProcessorEvent } from './processor-events.mjs'

// Payout facts can identify an invoice before any payment was recorded.
// No payment on a sibling invoice or with a matching amount can stand in.
export async function missingPayment(h, api, edge, { book, evidence }, customer, sibling) {
  const day = '2026-09-01'
  const { charge: item } = await api('charge.add', { customer, amount: '64', description: 'Separate invoice', effective_date: day, taxable: false })
  const { id: invoice } = await api('invoice.manual', { customer, charges: [item], service_date: day })
  await api('invoice.approve', { invoice, acknowledge: true })
  await api('invoice.finalise', { invoice, issue_date: day })
  const from = '2026-10-22T11:05:00Z', to = '2026-10-22T11:06:00Z', asOf = '2026-10-22T11:07:00Z'
  const at = Date.parse(from) / 1000
  const { charge, intent, transaction } = edge.seed(invoice, 6400, 'separate')
  charge.created = at
  Object.assign(transaction, { created: at, available_on: at })
  const refund = { object: 'refund', id: 'synthetic-refund', charge: charge.id, payment_intent: intent.id,
    status: 'succeeded', amount: 500, currency: 'usd', created: at + 1, livemode: false, balance_transaction: 'synthetic-debit' }
  const payout = { object: 'payout', id: 'synthetic-payout', status: 'paid', amount: transaction.net - refund.amount,
    currency: 'usd', automatic: true, livemode: false, balance_transaction: 'synthetic-payout-debit' }
  for (const [source, amount] of [[refund, -refund.amount], [payout, -payout.amount]]) {
    edge.objects.set(source.id, source)
    const id = source.balance_transaction
    edge.transactions.set(id, { id, type: source.object, object: 'balance_transaction', source: source.id, amount,
      fee: 0, net: amount, currency: 'usd', status: 'available', created: at + 1, available_on: at + 1 })
  }
  edge.payoutMembers.set(payout.id, [transaction.id, refund.balance_transaction, payout.balance_transaction])
  const observe = async (object, type, time) => {
    await h.advanceClock(time)
    const event = edge.event('synthetic-event-' + object.object, type, object, at + 2)
    const delta = (Date.parse(time) - Date.parse('2026-10-22T12:00:00Z')) / 1000
    for (const replayed of [false, true]) assert.equal((await deliverProcessorEvent(h, event, { delta })).replayed, replayed)
  }
  await observe(payout, 'payout.paid', to)
  const missing = await book({ from, to, asOf: to })
  assert.deepEqual([missing.coverage, missing.reasons[0].code, missing.amounts.map(r => r.activity.refundedCents)],
    ['partial', 'refund_evidence_incomplete', [0, null]])
  const unlinked = await evidence({ invoice, asOf: to })
  assert.deepEqual([unlinked.coverage, unlinked.evidence.applications, unlinked.evidence.refunds], ['partial', [], null])
  assert.deepEqual((await evidence({ invoice: sibling, asOf: to })).evidence.refunds, [])
  await observe(refund, 'refund.created', asOf)
  await h.restart()
  const result = await book({ from, to, asOf })
  const usd = result.amounts.find(row => row.currency === 'USD')
  assert.deepEqual([result.coverage, usd.activity.refunds, usd.activity.refundedCents, usd.activity.appliedCents,
    usd.atCutoff.allocatedCents], ['complete', 1, 500, 0, 14800])
  const linked = (await evidence({ invoice, asOf })).evidence
  assert.deepEqual([linked.refunds.length, linked.refunds[0].payment, linked.allocatedCents, linked.balanceCents],
    [1, linked.applications[0].payment, 6400, 0])
  assert.deepEqual((await evidence({ invoice: sibling, asOf })).evidence.refunds, [])
  assert.equal((await evidence({ invoice, asOf: to })).coverage, 'partial', 'later application cannot complete an earlier cutoff')
}
