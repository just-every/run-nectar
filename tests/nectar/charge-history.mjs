import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { accessToken, autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { schemaErrors } from '../../src/modules/agent-door/conformance/schema.mjs'
import { summaryAgent } from './billing-summary.mjs'
import { harnessOptions as persistent } from './delegated-reads.mjs'
import { processorCashReturnEdge } from './processor-cash-return.mjs'
import { processorEdge } from './processor-edge.mjs'
import { historyControls } from './charge-history-controls.mjs'

const name = 'nectar.customer.charges', scope = 'read.charge_history', current = 'nectar.customer.billing'
const existing = 'read.customers read.subscriptions read.invoices read.payments'
const date = '2026-10-22', dayBefore = '2026-10-21', account = 'synthetic-nectar-native-account-1'
export const businessTimezone = 'UTC'
let edge, calls
export function harnessOptions() {
  calls = 0
  edge = processorCashReturnEdge(processorEdge({ account }))
  return { ...persistent(), localTime: '2026-10-28T10:00:00Z', stripeSecret: 'synthetic-nectar-1',
    stripeFetch: request => { calls++; return edge.fetch(request) } }
}

async function customerInvoice(api, external_id, currency, remote) {
  // Even the exact same address and name do not select an account.
  const billing_email = 'private-lab@example.test'
  const { id: customer } = await api('customer.create', { external_id, currency, name: 'Private lab', billing_email })
  const { charge } = await api('charge.add', { customer, amount: '200', description: 'Private service',
    effective_date: dayBefore, taxable: false })
  const { id: invoice } = await api('invoice.manual', { customer, charges: [charge], service_date: dayBefore })
  await api('invoice.approve', { invoice, acknowledge: true })
  await api('invoice.finalise', { invoice, issue_date: dayBefore })
  edge.addReturnCustomer(remote, billing_email)
  await api('collection.customer.bind', { customer, account_ref: account, stripe_customer_ref: remote, confirm: true })
  return { customer, invoice, remote, currency }
}

async function books(api) {
  const a = await customerInvoice(api, 'lab-a', 'USD', edge.customerRef)
  const b = await customerInvoice(api, a.customer, 'CAD', 'synthetic-nectar-peer')
  const consume = async event => {
    const args = { account_ref: account, event_ref: event }
    assert.equal((await api('processor.event.consume', args)).replayed, false)
    assert.equal((await api('processor.event.consume', args)).replayed, true)
  }
  const observe = (id, type, object) => consume(edge.event('synthetic-' + id, type, object).id)
  function seed(row, amount, suffix, day = date) {
    const { charge, intent, transaction } = edge.seed(row.invoice, amount, suffix)
    charge.customer = intent.customer = row.remote
    charge.currency = intent.currency = transaction.currency = row.currency.toLowerCase()
    charge.created = transaction.created = Date.parse(day + 'T10:00:00Z') / 1000
    if (suffix === 'bank') charge.payment_method_details.type = 'us_bank_account'
    return { charge, transaction }
  }
  const { charge: earlier } = seed(a, 7900, 'old', dayBefore)
  const { charge: bank } = seed(a, 2700, 'bank')
  await observe('old', 'charge.succeeded', earlier)
  await observe('bank', 'charge.succeeded', bank)
  await observe('latest', 'charge.succeeded', seed(a, 6400, 'latest').charge)

  // The payout identifies the other account before there is a receipt.
  const { charge: peer, transaction } = seed(b, 8123, 'peer')
  const payout = { object: 'payout', id: 'synthetic-payout', status: 'paid', amount: transaction.net,
    currency: transaction.currency, automatic: true, livemode: false, balance_transaction: 'synthetic-payout-debit' }
  edge.objects.set(payout.id, payout)
  edge.transactions.set(payout.balance_transaction, { ...transaction, id: payout.balance_transaction,
    type: 'payout', source: payout.id, amount: -payout.amount, fee: 0, net: -payout.amount })
  edge.payoutMembers.set(payout.id, [transaction.id])
  await observe('payout', 'payout.paid', payout)
  const collectPeer = () => observe('peer', 'charge.succeeded', peer)
  const { payment } = await api('payment.record', { customer: a.customer, amount: '1.23', received_on: '2026-10-27',
    method: 'card_external', reference: 'private-manual' })
  await api('payment.allocate', { invoice: a.invoice, payment, amount: '1.23' })
  const reverse = () => observe('failed', 'charge.failed', Object.assign(bank, {
    status: 'failed', paid: false, captured: false, amount_captured: 0, failure_code: 'insufficient_funds',
  }))
  const refund = { object: 'refund', id: 'synthetic-refund', charge: earlier.id, payment_intent: earlier.payment_intent,
    status: 'succeeded', amount: 1250, currency: 'usd', created: edge.at, livemode: false, balance_transaction: null }
  edge.objects.set(refund.id, refund)
  const notice = () => observe('notice', 'refund.created', refund)
  const debit = async () => {
    refund.balance_transaction = 'synthetic-debit'
    edge.transactions.set(refund.balance_transaction, { object: 'balance_transaction', id: refund.balance_transaction,
      type: 'refund', source: refund.id, amount: -1250, fee: 0, net: -1250, currency: 'usd',
      status: 'available', created: edge.at, available_on: edge.at })
    await observe('debit', 'refund.updated', refund)
    await observe('matched', 'charge.refunded', earlier)
  }
  const unlinked = async () => {
    edge.fundReturnCustomer(a.remote, 5300)
    await consume(edge.returnEvent(a.remote))
    const args = { customer: a.customer, account_ref: account, currency: 'usd', amount: '5.50' }
    const { basis } = await api('processor.cash.return.preview', args)
    const { id } = await api('processor.cash.return.prepare', { ...args, basis, confirm: true })
    const returned = await api('processor.cash.return.execute', { request: id, basis, confirm: true })
    assert.equal(returned.status, 'requires_action')
    edge.setReturnStatus(returned.refundRef, 'succeeded')
    await consume(edge.refundEvent(returned.refundRef))
  }
  return { a, b, collectPeer, reverse, notice, debit, unlinked }
}

const charge = (grossCents, netCents, refundedCents = 0, reversedCents = 0, day = date, currency = 'USD') => ({
  date: day, currency, grossCents, refundedCents, reversedCents, netCents,
  adjustmentCount: Number(!!(refundedCents || reversedCents)),
  adjustments: refundedCents || reversedCents ? [{ kind: refundedCents ? 'refund' : 'reversal', date,
    amountCents: refundedCents || reversedCents }] : [],
})
const latest = charge(6400, 6400)
const oldResult = { available: true, subscriptions: [], lastCharge: { date, currency: 'USD', amountCents: 6400, adjustments: [] } }
const totals = [{ currency: 'USD', chargeCount: 3, grossCents: 17000, refundedCents: 1250, reversedCents: 2700,
  netCents: 13050, unlinkedRefundedCents: 0, unlinkedReversedCents: 0 }]

export async function chargeHistoryFlow(h, owner) {
  const { agent } = await summaryAgent(h, owner)
  const api = (path, body) => h.api(path, owner, body)
  const grant = { token: await accessToken(agent, { scope }) }
  const old = { token: await accessToken(agent, { scope: existing }) }
  const list = async options => (await agent.mcp('tools/list', {}, options)).result.tools.map(t => t.name)
  assert.deepEqual(await list(grant), [name])
  assert.deepEqual(await list(old), [current])
  const { a, b, collectPeer, reverse, notice, debit, unlinked } = await books(api)
  const args = { customer: a.customer, limit: 1 }
  const call = (input = args, options) => agent.tool(name, input, { ...grant, ...options })
  const previous = async () => (await agent.tool(current, { customer: a.customer }, old)).result.structuredContent
  const state = async () => ({ generation: (await h.database.prepare('SELECT value FROM nc_privacy_generation WHERE id=1').first()).value,
    calls, mail: h.mails.length, notices: await api('notices') })
  const read = async (input = args, options) => {
    const before = await state(), answer = await call(input, options)
    assert.equal(errorCode(answer), null)
    const value = answer.result.structuredContent
    assert.deepEqual(schemaErrors(agent.listed.get(name).outputSchema, value), [])
    assert.doesNotMatch(JSON.stringify(value), /@|synthetic|private|stripe|reference|chargeRef|invoice|href|[a-f0-9]{8}-[a-f0-9]{4}-/i)
    assert.deepEqual(await state(), before)
    return value
  }
  const missing = await read({ customer: randomUUID() })
  assert.deepEqual(missing, { available: false })
  assert.deepEqual(await read({ customer: b.customer }), { available: true, coverage: 'partial',
    reasons: ['charge_evidence_incomplete'], charges: [], accountTotals: [], nextCursor: null })
  assert.equal((await read({ customer: a.customer })).coverage, 'complete')
  await collectPeer()
  const peer = await read({ customer: b.customer })
  assert.deepEqual(peer, { available: true, coverage: 'complete', reasons: [], nextCursor: null,
    charges: [charge(8123, 8123, 0, 0, date, 'CAD')], accountTotals: [{ ...totals[0], currency: 'CAD', chargeCount: 1,
      grossCents: 8123, refundedCents: 0, reversedCents: 0, netCents: 8123 }] })
  assert.deepEqual(await previous(), oldResult)
  const first = await read()
  assert.deepEqual(first.charges, [latest])
  assert.deepEqual(first.reasons, ['more_pages'])
  assert.match(first.nextCursor, /^v1\.1\.[a-f0-9]{64}$/)
  await notice()
  const pending = await read({ customer: a.customer })
  assert.deepEqual([pending.coverage, pending.reasons], ['partial', ['return_evidence_incomplete']])
  assert.equal(pending.accountTotals[0].netCents, null)
  assert.deepEqual(pending.charges, [latest, charge(2700, 2700), charge(7900, 7900, 0, 0, dayBefore)])
  await debit()
  await reverse()
  assert.deepEqual(await previous(), oldResult)
  const stale = await call({ ...args, cursor: first.nextCursor })
  assert.equal(errorCode(stale), 'cursor_stale')
  assert.equal(stale.result.structuredContent, undefined)
  const full = await read({ customer: a.customer })
  assert.deepEqual(full, { available: true, coverage: 'complete', reasons: [], nextCursor: null, accountTotals: totals,
    charges: [latest, charge(2700, 0, 0, 2700), charge(7900, 6650, 1250, 0, dayBefore)] })
  assert.equal((await api('invoices/' + a.invoice)).balanceCents, 5577)
  assert.deepEqual((await api('customers/' + a.customer)).ledger.paidCents, 14423)
  const pages = [await read()]
  await h.restart()
  for (let i = 1; i < 3; i++) pages.push(await read({ ...args, cursor: pages[i - 1].nextCursor }))
  assert.deepEqual(pages.flatMap(p => p.charges), full.charges)
  assert.deepEqual(pages.map(p => p.accountTotals), [totals, totals, totals])
  assert.deepEqual(pages.map(p => p.coverage), ['partial', 'partial', 'complete'])
  assert.equal(pages[2].nextCursor, null)
  assert.deepEqual(await read({ customer: b.customer }), peer)
  console.log('Same UUID, current call and history', JSON.stringify(oldResult), JSON.stringify(full))

  await historyControls(h, { api, agent, name, scope, args, b, old, current, grant, list, call, read,
    state, pages, previous, oldResult, unlinked, peer, missing })
  assert.deepEqual(agent.points.filter(point => !point.ok), [])
}

// Equal dates and amounts leave only the native receipt sequence to tell
// these payments apart. The first one has more returns than fit in detail.
export async function chargeLimitsFlow(h, owner) {
  const { agent } = await summaryAgent(h, owner)
  const api = (path, body) => h.api(path, owner, body)
  const { customer, invoice } = await customerInvoice(api, 'limits', 'USD', edge.customerRef)
  const grant = { token: await accessToken(agent, { scope }) }
  const read = async args => {
    const answer = await agent.tool(name, { customer, ...args }, grant)
    assert.equal(errorCode(answer), null)
    const value = answer.result.structuredContent
    assert.deepEqual(schemaErrors(agent.listed.get(name).outputSchema, value), [])
    return value
  }
  const observe = (id, type, object) => api('processor.event.consume', {
    account_ref: account, event_ref: edge.event('synthetic-' + id, type, object).id,
  })
  const first = edge.seed(invoice, 1000, 'first')
  const reference = first.charge.balance_transaction
  first.charge.balance_transaction = null
  await observe('incomplete', 'charge.succeeded', first.charge)
  const unknown = await read()
  assert.deepEqual(unknown, { available: true, coverage: 'partial', reasons: ['charge_evidence_incomplete'],
    charges: [], accountTotals: [], nextCursor: null })
  first.charge.balance_transaction = reference
  await observe('complete', 'charge.succeeded', first.charge)
  for (let i = 1; i <= 10; i++) await observe('tie-' + i, 'charge.succeeded', edge.seed(invoice, 1000, 'tie-' + i).charge)
  const initial = await read()
  assert.equal(initial.charges.length, 5)
  assert.equal(initial.accountTotals[0].chargeCount, 11)
  for (let i = 1; i <= 21; i++) {
    const id = 'synthetic-part-' + i, debit = 'synthetic-debit-' + i
    const refund = { object: 'refund', id, charge: first.charge.id, payment_intent: first.intent.id, status: 'succeeded',
      amount: i, currency: 'usd', created: edge.at + i, livemode: false, balance_transaction: debit }
    edge.objects.set(id, refund)
    edge.transactions.set(debit, { object: 'balance_transaction', id: debit, type: 'refund', source: id,
      amount: -i, fee: 0, net: -i, currency: 'usd', status: 'available', created: edge.at + i, available_on: edge.at + i })
    await observe('part-' + i, 'refund.created', refund)
  }
  const observed = calls
  const stale = await agent.tool(name, { customer, cursor: initial.nextCursor }, grant)
  assert.equal(errorCode(stale), 'cursor_stale')
  const head = await read({ limit: 10 })
  assert.deepEqual(head.charges, Array(10).fill(charge(1000, 1000)))
  assert.deepEqual(head.reasons, ['more_pages', 'adjustment_limit'])
  const tail = await read({ limit: 10, cursor: head.nextCursor })
  assert.deepEqual([tail.nextCursor, tail.coverage, tail.reasons], [null, 'partial', ['adjustment_limit']])
  assert.deepEqual(tail.charges, [{ ...charge(1000, 769, 231), adjustmentCount: 21,
    adjustments: Array.from({ length: 20 }, (_, i) => ({ kind: 'refund', date, amountCents: i + 1 })) }])
  assert.deepEqual(tail.accountTotals, head.accountTotals)
  assert.deepEqual(tail.accountTotals, [{ ...totals[0], chargeCount: 11, grossCents: 11000, refundedCents: 231,
    reversedCents: 0, netCents: 10769 }])
  assert.equal(calls, observed)
  const usage = async () => (await h.database.prepare('SELECT classes FROM agent_door_usage ORDER BY rowid').all())
    .results.map(row => JSON.parse(row.classes))
  const one = [{ class: 'sensitive', facts: { kind: 'charge_history', measure: 1 } }]
  assert.deepEqual(await usage(), Array(4).fill(one))
  await agent.adopt({ ...autonomousPolicy(), rules: [
    { id: 'five', seed: 'nectar', class: 'sensitive', max_per_day: 5, do: 'autonomous' },
    { id: 'stop', class: '*', do: 'blocked' },
  ] })
  assert.deepEqual((await read({ limit: 10 })).charges, head.charges)
  const denied = await agent.tool(name, { customer }, grant)
  assert.equal(errorCode(denied), 'policy_blocked')
  assert.equal(denied.result.structuredContent, undefined)
  assert.deepEqual(await usage(), Array(5).fill(one))
  console.log('Eleven tied receipts, 21 separate adjustments, unknown capture and signed daily page budget passed.')
}
