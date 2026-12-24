import assert from 'node:assert/strict'
import { accessToken, autonomousPolicy, heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { schemaErrors } from '../../src/modules/agent-door/conformance/schema.mjs'
import { summaryAgent } from './billing-summary.mjs'
import { harnessOptions as collectionOptions, withReceiver } from './confirmed-collections.mjs'
import { deliverProcessorEvent } from './processor-events.mjs'
import { prepaidRefundEdge } from './prepaid-refunds.mjs'

export const businessTimezone = 'UTC'
const from = '2026-11-22T00:00:00Z', to = '2026-11-24T00:00:00Z'
const window = { from, to, asOf: to }
const detail = 'nectar.collections.detail'
let edge, event
export function harnessOptions() {
  edge = prepaidRefundEdge()
  event = null
  return { ...collectionOptions(), localTime: '2026-11-21T00:00:00Z',
    stripeFetch: request => new URL(request.url).pathname === '/v1/events/' + event?.id
      ? Response.json(event) : edge.fetch(request) }
}

async function reader(h, owner) {
  const { agent, read } = await summaryAgent(h, owner)
  const signed = async (name, args, options = {}) => {
    const scope = agent.listed.get(name)._meta['com.runeditrun/scope']
    return agent.tool(name, args, { token: await accessToken(agent, { scope }), ...options })
  }
  const book = async (name, args, options) => {
    const answer = await signed(name, args, options)
    assert.equal(errorCode(answer), null, name + ' ' + errorCode(answer))
    const result = answer.result.structuredContent
    assert.deepEqual(schemaErrors(agent.listed.get(name).outputSchema, result), [])
    assert.doesNotMatch(JSON.stringify(result), /@|synthetic|stripe|recipient|example\.test/i)
    return result
  }
  const old = { token: await accessToken(agent, { scope: 'setup:read read.reports read.customers read.subscriptions read.invoices read.payments' }) }
  const listed = (await agent.mcp('tools/list', {}, old)).result.tools
  assert.deepEqual(listed.map(t => t.name), ['nectar.billing.summary', 'nectar.customer.billing', 'nectar.setup.status'])
  for (const step of agent.surface.journey.filter(step => step.expect[0].class === 'sensitive')) {
    assert.equal((await agent.tool(step.tool, step.args, old)).status, 403)
  }
  return { agent, read, signed, book }
}

/** An open bill says which charge the bank refused and the day the customer promised, beside its amounts. */
async function openBillFacts(api, agent) {
  const { id: customer } = await api('customer.create', { external_id: 'card', name: 'Customer card', billing_email: 'card@example.test' })
  const { charge } = await api('charge.add', { customer, amount: '100', description: 'Synthetic service', effective_date: '2026-11-21', taxable: false })
  const { id: invoice } = await api('invoice.manual', { customer, charges: [charge], service_date: '2026-11-21' })
  await api('invoice.approve', { invoice, acknowledge: true })
  await api('invoice.finalise', { invoice, issue_date: '2026-11-21' })
  const token = await accessToken(agent, { scope: 'read.bills read.open_bills' })
  const read = async () => {
    const answer = await agent.tool('nectar.bills.read', { open: true, customer: 'card' }, { token })
    assert.equal(errorCode(answer), null, JSON.stringify(answer.result ?? answer.body))
    assert.deepEqual(schemaErrors(agent.listed.get('nectar.bills.read').outputSchema, answer.result.structuredContent), [])
    const [bill] = answer.result.structuredContent.customers[0].bills
    return [bill.billedCents, bill.taxCents, bill.paidCents, bill.creditedCents, bill.owedCents, bill.chargeRefused, bill.promisedThrough]
  }
  assert.deepEqual(await read(), [10000, 0, 0, 0, 10000, null, null])
  await api('collection.customer.bind', { customer, account_ref: edge.native.accounts.get(1), stripe_customer_ref: 'synthetic-nectar-native-customer-1', confirm: true })
  edge.native.refuseNext('card_declined')
  assert.equal((await api('collection.confirm', (await api('collection.prepare', { invoice })).instructions.confirm)).status, 'declined')
  await api('payment.allocate', { invoice, amount: '30', payment: (await api('payment.record', { customer, amount: '30', received_on: '2026-11-21', method: 'bank_transfer', reference: 'PART' })).payment })
  await api('credit.issue', { invoice, amount: '20', reason: 'Synthetic smaller job' })
  // The latest promise counts.
  for (const pay_date of ['2026-12-20', '2026-12-28']) await api('cadence.promise', { invoice, pay_date, note: 'Said so on the phone' })
  assert.deepEqual(await read(), [10000, 0, 3000, 2000, 5000, { on: '2026-11-21', reason: 'card_declined' }, '2026-12-28'])
}

export async function bookPlanningFlow(h, owner) {
  const { agent, signed, book } = await reader(h, owner)
  const api = (name, args) => h.api(name, owner, args)
  const { id: customer } = await api('customer.create', { external_id: 'plan', name: 'Synthetic', billing_email: 'plan@example.test' })
  const { id: product } = await api('product.create', { code: 'plan', name: 'Synthetic service' })
  const { id: price } = await api('price.create', { product, kind: 'flat', unit_amount: '30.00', taxable: false })
  const period = '2026-09'
  const { id: subscription } = await api('subscription.create', { customer, start_date: period + '-01', anchor_day: 1, price: [price] })
  const before = await api('runs'), mails = h.mails.length
  const preview = () => book('nectar.invoice.preview', { subscription, period })
  const quote = (await preview()).invoices[0]
  assert.deepEqual([quote.state, quote.totalCents], ['preview', 3000])
  assert.deepEqual(await api('runs'), before)
  const run = await api('billrun.prepare', { period })
  const invoice = (await api('runs/' + run.id)).invoices[0].id
  await api('invoice.approve', { invoice, acknowledge: true })
  await api('invoice.finalise', { invoice, issue_date: '2026-10-01' })
  assert.deepEqual((await preview()).invoices[0], { ...quote, state: 'issued' })
  const revenue = await book('nectar.revenue.month', { period })
  assert.deepEqual([revenue.openingCents, revenue.netBillingsCents, revenue.recognizedCents, revenue.closingCents], [0, 0, 3000, -3000])
  assert.equal(revenue.closingCents, (await api('revenue?period=' + period)).closingCents)
  await openBillFacts(api, agent)
  await moneyReceivedFacts(h, owner, { agent, signed, book })
  const plan = 'nectar.reminder.plan'
  assert.equal((await signed(plan, { customer }, { token: null })).status, 401)
  assert.equal(errorCode(await agent.tool('nectar.invoice.approve', { invoice })), 'tool_not_found')
  const bearer = await accessToken(agent)
  await h.api('checkout-orders/' + subscription + '/' + invoice, { bearer }, undefined, 401)
  await h.api('invoice.refund.execute', { bearer }, { invoice, confirm: true }, 401)
  const proposed = await book(plan, { customer })
  assert.deepEqual(proposed.overdue, [{ dueDate: '2026-10-31', daysOverdue: 21, balanceCents: 3000, cause: 'unknown' }])
  await agent.adopt(heldPolicy())
  const pending = await signed(plan, { customer, approve: true })
  assert.equal(pending.result.resultType, 'input_required')
  assert.equal(pending.result.structuredContent, undefined)
  assert.equal((await agent.decideApproval(pending)).body.approval.state, 'executed')
  const resume = () => book(plan, { customer }, { requestState: pending.result.requestState })
  assert.deepEqual(await resume(), proposed)
  await api('cadence.promise', { invoice, pay_date: '2026-11-30', note: 'Synthetic promise' })
  const { next: heldNext, ...heldNow } = await resume()
  assert.deepEqual(heldNow, { available: false, reason: 'nothing_overdue' }, 'approved read rechecks current holds')
  assert.match(heldNext, /promise.*Send no reminder/)
  await agent.adopt({ ...autonomousPolicy(), rules: [{ id: 'restricted', class: '*', do: 'blocked' }] })
  await h.restart()
  const blocked = await signed(plan, { customer }, { requestState: pending.result.requestState })
  assert.equal(errorCode(blocked), 'policy_blocked', 'the present policy decides a later read')
  const fresh = await signed(plan, { customer })
  assert.equal(errorCode(fresh), 'policy_blocked')
  assert.deepEqual(fresh.decision.classes[0].facts, {})
  assert.equal(fresh.result.structuredContent, undefined)
  assert.equal(blocked.result.structuredContent, undefined)
  assert.equal(h.mails.length, mails)
  assert.deepEqual(await api('notices'), [])
}

/** What came in between two days adds up by itself, whenever the payments were typed in. */
async function moneyReceivedFacts(h, owner, { agent, signed, book }) {
  const api = (name, args, status) => h.api(name, owner, args, status), received = 'nectar.money.received'
  const customer = async (external_id, currency) => (await api('customer.create', { external_id, name: 'Customer ' + external_id, billing_email: external_id + '@example.test', currency })).id
  const pay = async (customer, amount, received_on, reference) => (await api('payment.record', { customer, amount, received_on, method: 'bank_transfer', reference })).payment
  const home = await customer('home', 'USD'), abroad = await customer('abroad', 'GBP')
  const { charge } = await api('charge.add', { customer: home, amount: '100', description: 'Workshop', effective_date: '2026-11-10', taxable: false })
  const { id: invoice } = await api('invoice.manual', { customer: home, charges: [charge], service_date: '2026-11-10' })
  await api('invoice.approve', { invoice, acknowledge: true })
  await api('invoice.finalise', { invoice, issue_date: '2026-11-10' })
  await pay(home, '7.00', '2026-11-12', 'BEFORE')
  const paid = await pay(home, '100.00', '2026-11-13', 'FRIDAY'), held = await pay(home, '40.50', '2026-11-16', 'HELD')
  await pay(home, '9.00', '2026-11-16', 'SAME-DAY')
  await pay(abroad, '250.00', '2026-11-20', 'ABROAD')
  await pay(home, '3.00', '2026-11-21', 'AFTER')
  await api('payment.allocate', { payment: paid, invoice, amount: '100.00' })
  // One return of a paid bill and one out of the balance, each on the day the money left.
  await api('payment.return', { payment: paid, amount: '25.00', returned_on: '2026-11-17', reason: 'Half a day less', reference: 'BACK-1' })
  await api('balance.return', { customer: home, payment: held, amount: '10.50', returned_on: '2026-11-18', reason: 'Paid too much', reference: 'BACK-2' })
  const range = { from: '2026-11-13', to: '2026-11-20' }, day = (date, receivedCents, payments, givenBackCents = 0, returns = 0) => ({ date, receivedCents, payments, givenBackCents, returns })
  const answer = await book(received, range)
  assert.deepEqual(answer.currencies, [
    { currency: 'GBP', receivedCents: 25000, payments: 1, givenBackCents: 0, returns: 0, days: [day('2026-11-20', 25000, 1)] },
    { currency: 'USD', receivedCents: 14950, payments: 3, givenBackCents: 3550, returns: 2,
      days: [day('2026-11-13', 10000, 1), day('2026-11-16', 4950, 2), day('2026-11-17', 0, 0, 2500, 1), day('2026-11-18', 0, 0, 1050, 1)] },
  ])
  assert.equal(answer.unclearReturns, 0)
  const { available, ...same } = answer
  assert.deepEqual(await api('money-received?from=2026-11-13&to=2026-11-20'), same)
  assert.deepEqual((await book(received, { from: '2026-11-19', to: '2026-11-19' })).currencies, [])
  for (const wrong of [{ from: '2026-11-20', to: '2026-11-13' }, { from: '2026-11-13', to: '2026-11-22' }, { from: '2025-11-13', to: '2026-11-20' }])
    assert.equal(errorCode(await signed(received, wrong)), 'invalid_arguments')
  // A report of a whole month never answers a question about two days, and the list keeps to them.
  for (const metric of ['collections', 'refunds', 'normalized-mrr']) {
    const refused = await api(`reports/${metric}?from=2026-11-13&to=2026-11-20`, undefined, 400)
    assert.equal(refused.error, 'report_takes_a_month')
    assert.match(refused.next, /money-received\?from=/)
  }
  const list = await api('payments?from=2026-11-13&to=2026-11-20')
  // Payments of one day can be recorded in the same instant, so only which ones come back is certain.
  assert.deepEqual((list.items ?? list).map(row => row.reference).sort(), ['ABROAD', 'FRIDAY', 'HELD', 'SAME-DAY'])
  assert.equal((await api('payments?from=13-11-2026', undefined, 400)).error, 'invalid_from')
  assert.equal((await api('money-received?from=2026-11-13', undefined, 400)).error, 'invalid_period')
  assert.equal((await agent.tool(received, range, { token: await accessToken(agent, { scope: 'read.reports' }) })).status, 403)
}

export async function bookReconciliationFlow(h, owner) {
  const { agent, read, signed, book } = await reader(h, owner)
  const api = (name, args) => h.api(name, owner, args)
  const tick = async () => {
    const time = Date.parse(h.vars.NECTAR_LOCAL_TIME)
    assert.equal((await h.raw('/cdn-cgi/local/scheduled?time=' + time + '&cron=' + encodeURIComponent('* * * * *'))).status, 200)
  }
  await withReceiver(async relay => {
    const base = process.env.NECTAR_BASE_SERVER
    if (base) await h.restart(undefined, base)
    await h.setBindings({ MAIL_PROVIDER: 'rer', MAIL_RELAY_URL: 'https://relay.example.test/api/managed-mail/send' })
    await tick()
    const date = '2026-11-21'
    const { id: customer } = await api('customer.create', { external_id: 'cash', name: 'Synthetic', billing_email: 'cash@example.test' })
    const { charge } = await api('charge.add', { customer, amount: '30', description: 'Synthetic service', effective_date: date, taxable: false })
    const { id: invoice } = await api('invoice.manual', { customer, charges: [charge], service_date: date })
    await api('invoice.approve', { invoice, acknowledge: true })
    await api('invoice.finalise', { invoice, issue_date: date })
    await api('collection.customer.bind', { customer, account_ref: edge.native.accounts.get(1), stripe_customer_ref: 'synthetic-nectar-native-customer-1', confirm: true })
    await h.advanceClock(from)
    edge.at(from)
    const collection = await api('collection.prepare', { invoice })
    await api('collection.confirm', collection.instructions.confirm)
    const params = { invoice, amount: '10', destination: 'original' }
    const { basis } = await api('invoice.refund.preview', params)
    edge.loseNext()
    const claim = await api('invoice.refund.execute', { ...params, basis, reason: 'Synthetic return', confirm: true })
    assert.equal(claim.status, 'uncertain')
    if (base) assert.equal(errorCode(await signed(detail, window)), 'tool_not_found')
    await h.restart(undefined, 'dist/server')
    const status = () => book('nectar.refund.status', { invoice })
    assert.equal((await status()).requests[0].status, 'uncertain')
    // Processor evidence arrives first, a day after the native refund.
    const refund = [...edge.refunds.values()][0].value
    const debit = '2026-11-23T00:00:00Z'
    edge.debitAt(refund, debit)
    const transaction = refund.balance_transaction
    // The Worker verifies the event with a second network read of the refund.
    refund.balance_transaction = null
    event = { object: 'event', account: edge.native.accounts.get(1), id: 'synthetic-created', type: 'refund.created',
      livemode: false, created: refund.created, data: { object: refund } }
    const received = '2026-11-23T00:01:00Z'
    await h.advanceClock(received)
    const intake = () => deliverProcessorEvent(h, event, { delta: (Date.parse(received) - Date.parse('2026-10-22T12:00:00Z')) / 1000 })
    await intake()
    const partial = await book(detail, window)
    assert.deepEqual([partial.coverage, partial.amounts, partial.reasons[0].code], ['partial', null, 'refund_evidence_incomplete'])
    refund.balance_transaction = transaction
    event = { ...event, id: 'synthetic-updated', type: 'refund.updated', data: { object: refund } }
    await intake()
    assert.equal((await intake()).replayed, true)
    await h.restart(to)
    assert.equal((await api('invoice.refund.reconcile', { refund: claim.id })).status, 'completed')
    assert.deepEqual((await status()).requests, [{ status: 'completed', mode: 'test', destination: 'original', amountCents: 1000,
      delivery: 'sent', completedAt: new Date(refund.created * 1000).toISOString() }])
    await tick()
    assert.equal(relay.effects.size, 3)
    const summary = () => read('confirmed_collections', window)
    const first = await summary()
    assert.deepEqual(first.amounts, [{ currency: 'USD', paymentCount: 1, grossCents: 3000, refundCount: 1, refundedCents: 1000, netCents: 2000 }])
    const snapshot = () => [edge.native.calls.length, edge.calls.length, relay.attempts.length, h.mails.length]
    const before = snapshot()
    await h.restart()
    const result = await book(detail, window)
    assert.equal(result.coverage, 'complete')
    assert.deepEqual(result.amounts.map(row => [row.basis, row.netCents]), [['application', 3000], ['processor', -1000]])
    assert.deepEqual((await book(detail, { ...window, to: debit })).amounts.map(row => row.netCents), [3000])
    assert.deepEqual((await book(detail, { ...window, from: debit })).amounts.map(row => row.netCents), [-1000])
    assert.equal([...relay.effects.values()].find(row => row.type === 'billing.refund').source_day, debit.slice(0, 10))
    if (base) {
      await h.restart(undefined, base)
      assert.deepEqual(await summary(), first)
      assert.equal(errorCode(await signed(detail, window)), 'tool_not_found')
      await tick()
      await h.restart(undefined, 'dist/server')
    }
    const policy = autonomousPolicy()
    policy.rules.push({ id: 'review-books', class: 'sensitive', do: 'review' })
    policy.reviewers = ['sponsor']
    await agent.adopt(policy)
    const reviewed = await signed(detail, window)
    assert.deepEqual(reviewed.result.structuredContent, result)
    const review = reviewed.result._meta['com.runeditrun/review']
    assert.ok((await agent.personJson('/agents/api/reviews')).reviews.some(r => r.id === review.id && r.tool === detail))
    await agent.adopt({ ...policy, rules: [{ id: 'other', class: 'standard', do: 'autonomous' }] })
    assert.equal(errorCode(await signed(detail, window)), 'policy_unset')
    await agent.adopt({ ...policy, rules: [{ id: 'block', class: '*', do: 'blocked' }] })
    assert.equal(errorCode(await signed(detail, window)), 'policy_blocked')
    await agent.adopt(policy, { paused: true })
    assert.equal(errorCode(await signed(detail, window)), 'agents_paused')
    const priorGrant = { token: await accessToken(agent, { scope: 'read.collection_detail' }) }
    await agent.adopt(policy, { revoked: { agents: [], consents: [agent.consent] } })
    await h.restart()
    assert.equal((await signed(detail, window, priorGrant)).status, 401)
    await tick()
    assert.deepEqual(snapshot(), before, 'no processor calls, reporting replay or mail')
    assert.equal(edge.calls.filter(call => call.method === 'POST').length, 1)
    // The customer's bank can return a refund after it completed. Support must see that.
    Object.assign(refund, { status: 'failed', failure_reason: 'lost_or_stolen_card' })
    event = { ...event, id: 'synthetic-returned', data: { object: refund } }
    await h.restart(received)
    await intake()
    const [returned] = (await api('invoices/' + invoice)).refunds
    assert.deepEqual([returned.status, returned.delivery, returned.processor.code], ['completed', 'failed', 'lost_or_stolen_card'])
  })
}
