import assert from 'node:assert/strict'
import { callback, issued, rule } from './cadences.mjs'
import { deliverProcessorEvent } from './processor-events.mjs'

export const window = { from: '2026-09-28T07:00:00Z', to: '2026-10-03T00:00:00Z', asOf: '2026-10-23T00:00:00Z' }
export const second = '2026-10-02T07:00:00Z'

// Every invoice, hold, reservation and application goes through the native Worker.
export async function attempts(h, owner, edge) {
  const api = (path, body) => h.api(path, owner, body)
  const policy = async require_human => {
    const { request } = await api('cadence.policy.prepare', { enabled: true, require_human, rules: [rule] })
    await api('cadence.policy.decide', { request, decision: 'approved', confirm_single: true })
  }
  await policy(false)
  const issue = (label, sibling) => issued(h, owner, label, undefined, sibling)
  const a = await issue('mixed'), b = await issue('older', a), outside = await issue('outside', a)
  const c = await issue('card'), d = await issue('bank', c)
  const e = await issue('uncertain'), f = await issue('rejected')
  const promise = await issue('promise'), dispute = await issue('dispute')
  for (const row of [a, b, c, d, e, f, promise, dispute]) {
    await api('cadence.enroll', { invoice: row.id, segment: rule.segment, transfer_terms: 'Private synthetic terms' })
  }
  const pause = invoice => api('cadence.promise', { invoice, pay_date: '2026-10-31', note: 'Private hold' })
  await pause(promise.id)
  for (const line of dispute.lines) {
    await api('cadence.dispute', { invoice: dispute.id, line: line.id, amount_cents: line.amount_cents, reason: 'Private dispute' })
  }
  const record = async (row, amount, reference) => (await api('payment.record', {
    customer: row.customer, amount, reference, method: 'bank_transfer', received_on: '2026-09-27',
  })).payment
  const allocate = (payment, row, amount, held) => api('payment.allocate', { payment, invoice: row.id, amount, ...(held ? { held } : {}) })
  const waiting = async row => (await api('invoices/' + row.id)).heldMoney
  // Nobody is reminded while money of theirs is undecided. A person says it is not for this bill, and the reminder goes.
  const decide = async row => {
    const money = await waiting(row)
    assert.equal(money.undecided, true)
    await api('balance.keep_apart', { invoice: row.id, held: money.basis })
    assert.equal((await waiting(row)).undecided, false)
  }
  await h.advanceClock('2026-09-27T18:00:00Z')
  const old = await record(a, '50', 'private-old')
  await allocate(old, a, '10')
  await api('collection.customer.bind', { customer: c.customer, account_ref: edge.account,
    stripe_customer_ref: edge.customerRef, confirm: true })
  const prior = edge.seed(d.id, 1000, 'prior')
  const recorded = Date.parse('2026-09-27T18:00:00Z') / 1000
  prior.charge.created = recorded
  Object.assign(prior.transaction, { created: recorded, available_on: recorded })
  await observe(h, edge, 'prior', 'charge.succeeded', prior.charge, recorded)
  await h.advanceClock(window.from)
  h.mailResponses.push({ to: e.email, status: 500, body: { name: 'provider_error' } },
    { to: f.email, status: 400, body: { name: 'validation_error' } })
  await api('cadence.run', {})
  // A's 40.00 left over may pay A or its sibling B, so neither is asked yet. The other four are.
  const asked = async stage => (await api('cadences')).deliveries.filter(row => row.stage === stage).map(row => row.invoice_id).sort()
  assert.deepEqual(await asked(-3), [c, d, e, f].map(row => row.id).sort())
  assert.deepEqual((await waiting(b)).sources.map(row => [row.id, row.cents]), [[old, 4000]])
  for (const row of [a, b]) await decide(row)
  await api('cadence.run', {})
  // A tied instant cannot establish that the payment followed the attempt.
  await allocate(await record(b, '2', 'private-tie'), b, '2')
  const stages = (await api('cadences')).deliveries
  assert.equal(stages.length, 6)
  const first = row => stages.find(s => s.invoice_id === row.id && s.stage === -3)
  assert.deepEqual([a, b, c, d, e, f].map(row => first(row).status),
    ['accepted', 'accepted', 'accepted', 'accepted', 'uncertain', 'rejected'])
  const evidence = async () => {
    await h.advanceClock('2026-09-29T12:00:00Z')
    const bounce = row => callback(h, 'email.bounced', first(row), '2026-09-29T11:00:00Z')
    for (const row of [a, a, b]) assert.equal(await bounce(row), 204)
    for (const row of [a, c]) assert.equal(await callback(h, 'email.delivered', first(row), '2026-09-28T08:00:00Z'), 204)
    await pause(b.id)
    // The 40.00 was kept apart from both bills, so using it takes the review of that decision.
    await assert.rejects(allocate(old, a, '15'), /held_money_kept_apart/)
    for (const [row, amount] of [[a, '15'], [b, '5']]) await allocate(old, row, amount, (await waiting(row)).basis)
    // One new payment, two applications on A, a sibling outside the cohort
    // and an unallocated remainder. Its receipt day predates its recording.
    const fresh = await record(a, '80', 'private-split')
    await allocate(fresh, a, '20.01')
    await allocate(fresh, a, '9.99')
    await allocate(fresh, outside, '20')
    await policy(true)
    await h.advanceClock(second)
    await api('cadence.run', {})
    // What is left of both payments is a new question for A. The other four go on.
    assert.deepEqual(await asked(1), [c, d, e, f].map(row => row.id).sort())
    await decide(a)
    await api('cadence.run', {})
    const pending = (await api('cadences')).deliveries.filter(row => row.stage === 1)
    assert.equal(pending.length, 5)
    const { id, recipient, subject, body } = pending.find(row => row.invoice_id === a.id)
    await api('cadence.approve', { delivery: id, recipient, subject, body })
    await api('cadence.run', {})
    await api('cadence.run', {})
    assert.equal((await api('cadences')).deliveries.filter(row => row.status === 'awaiting_approval').length, 4)
  }
  const boundary = async () => {
    await h.advanceClock(window.asOf)
    await allocate(await record(f, '3.21', 'private-cutoff'), f, '3.21')
    await h.advanceClock('2026-10-23T00:00:00.001Z')
    await allocate(await record(f, '1', 'private-late'), f, '1')
  }
  return { a, b, c, d, e, f, promise, dispute, evidence, boundary, prior }
}

// Only the processor network is simulated. The Worker verifies the signed
// events, fetches the underlying objects and saves its own financial facts.
async function observe(h, edge, suffix, type, object, at) {
  await h.advanceClock(new Date(at * 1000).toISOString())
  const event = edge.event('synthetic-' + suffix, type, object, at)
  const deliver = () => deliverProcessorEvent(h, event, { delta: at - Date.parse('2026-10-22T12:00:00Z') / 1000 })
  assert.equal((await deliver()).replayed, false)
  assert.equal((await deliver()).replayed, true)
}

export async function adjustments(h, api, edge, { c, d, prior }, partial) {
  const event = (suffix, type, object, offset) => observe(h, edge, suffix, type, object, edge.at + offset)
  const card = edge.seed(c.id, 15000, 'card'), bank = edge.seed(d.id, 4000, 'bank')
  bank.charge.payment_method_details.type = 'us_bank_account'
  await event('card', 'charge.succeeded', card.charge, 0)
  await event('bank', 'charge.succeeded', bank.charge, 0)
  const refund = { object: 'refund', id: 'synthetic-refund', charge: card.charge.id, payment_intent: card.intent.id,
    status: 'succeeded', amount: 2500, currency: 'usd', created: edge.at + 1, livemode: false, balance_transaction: null }
  edge.objects.set(refund.id, refund)
  await event('notice', 'refund.created', refund, 1)
  await partial()
  refund.balance_transaction = 'synthetic-debit'
  edge.transactions.set(refund.balance_transaction, { object: 'balance_transaction', id: refund.balance_transaction,
    type: 'refund', source: refund.id, amount: -2500, fee: 0, net: -2500, currency: 'usd',
    status: 'available', created: edge.at + 2, available_on: edge.at + 2 })
  await event('verified', 'refund.updated', refund, 3)
  await event('matched', 'charge.refunded', card.charge, 4)
  Object.assign(bank.charge, { status: 'failed', paid: false, failure_code: 'insufficient_funds',
    outcome: { network_decline_code: 'R01' }, failure_balance_transaction: 'synthetic-return' })
  edge.transactions.set(bank.charge.failure_balance_transaction, { object: 'balance_transaction', id: bank.charge.failure_balance_transaction,
    type: 'payment_failure_refund', source: bank.charge.id, amount: -4000, fee: 0, net: -4000, currency: 'usd',
    status: 'available', created: edge.at + 5, available_on: edge.at + 5 })
  await event('failed', 'charge.failed', bank.charge, 5)
  const older = { ...refund, id: 'synthetic-older', charge: prior.charge.id, payment_intent: prior.intent.id,
    amount: 400, created: edge.at + 4, balance_transaction: 'synthetic-older-debit' }
  edge.objects.set(older.id, older)
  edge.transactions.set(older.balance_transaction, { object: 'balance_transaction', id: older.balance_transaction,
    type: 'refund', source: older.id, amount: -400, fee: 0, net: -400, currency: 'usd',
    status: 'available', created: edge.at + 4, available_on: edge.at + 4 })
  await event('older-refund', 'refund.created', older, 6)
  assert.equal((await api('invoices/' + c.id)).balanceCents, 0)
  const bankInvoice = await api('invoices/' + d.id)
  assert.deepEqual([bankInvoice.balanceCents, bankInvoice.processorReversals.length], [14000, 1])
}
