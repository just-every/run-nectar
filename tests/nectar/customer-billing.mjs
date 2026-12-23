import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { auditRows } from '../../src/modules/agent-door/conformance/audit-rows.mjs'
import { accessToken, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { schemaErrors } from '../../src/modules/agent-door/conformance/schema.mjs'
import { pairedAgent } from './billing-summary.mjs'
import { file } from './harness.mjs'
import { prepaidRefundEdge } from './prepaid-refunds.mjs'
import { processorEdge } from './processor-edge.mjs'
import { applyPolicy } from './policy-helper.mjs'

const name = 'nectar.customer.billing'
const scopes = ['read.customers', 'read.subscriptions', 'read.invoices', 'read.payments']
const localTime = '2026-10-22T18:00:00Z'
export const businessTimezone = 'UTC'
let edge, bank, received
export function harnessOptions() {
  bank = null
  edge = prepaidRefundEdge()
  edge.at(localTime)
  const persistence = mkdtempSync(join(tmpdir(), 'nectar-customer-'))
  process.once('exit', () => rmSync(persistence, { recursive: true, force: true }))
  return { persistence, localTime, stripeFetch: request => (bank ?? edge).fetch(request), stripeSecret: 'synthetic-nectar-1' }
}

export async function customerBillingFlow(h, owner) {
  const api = (path, body) => h.api(path, owner, body)
  const agent = await pairedAgent(h, owner)
  const auth = async scope => ({ token: await accessToken(agent, { scope }) })
  const full = await auth(scopes.join(' '))
  const discover = async options => (await agent.mcp('tools/list', {}, options)).result.tools.find(t => t.name === name)
  const tool = await discover(full)
  assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(), ['customer', 'external_id'])
  assert.equal(tool.annotations.readOnlyHint, true)
  assert.equal(tool._meta['com.runeditrun/scope'], scopes[0])
  for (const scope of scopes) assert.ok(agent.resourceScopes.includes(scope))
  const read = customer => lookup({ customer })
  const external = external_id => lookup({ external_id })
  const lookup = async args => {
    const counts = [edge.calls.length, edge.native.calls.length, bank?.calls.length, h.mails.length]
    const response = await agent.tool(name, args, full)
    assert.equal(errorCode(response), null)
    const { payments, olderPayments, ...result } = response.result.structuredContent
    assert.deepEqual(schemaErrors(tool.outputSchema, response.result.structuredContent), [])
    assert.equal(olderPayments, false)
    received = payments
    assert.doesNotMatch(JSON.stringify(response.result.structuredContent), /@|synthetic|4242|stripe|card|secret|reference|customer/i)
    assert.deepEqual([edge.calls.length, edge.native.calls.length, bank?.calls.length, h.mails.length], counts)
    return result
  }
  const create = async code => (await api('customer.create', {
    external_id: code, name: 'Synthetic ' + code, billing_email: code + '@example.test',
  })).id
  const a = await create('lab-a'), b = await create(a)
  const nothingOwed = { owed: [], openInvoices: [], moreOpenInvoices: false }
  const empty = { subscriptions: [], lastCharge: null, ...nothingOwed }
  const unavailable = { available: false, ...empty, reason: 'no_live_billing', next: (await read(randomUUID())).next }
  assert.ok(unavailable.next, 'a missing account says what to check')
  assert.deepEqual(await read(randomUUID()), unavailable)
  assert.deepEqual(await read(a), { ...empty, available: true })
  assert.deepEqual(await external('lab-a'), unavailable, 'no live billing yet')
  for (const args of [{}, { customer: a, external_id: 'lab-a' }, { email: 'lab-a@example.test' },
    ...['', ' lab-a', 'lab-a@example.test', 'Synthetic lab-a', 'lab%', 'x'.repeat(81), ['lab-a']].map(external_id => ({ external_id }))]) {
    assert.equal(errorCode(await agent.tool(name, args, full)), 'invalid_arguments')
  }
  for (const customer of ['lab-a', 'lab-a@example.test', a.slice(0, 8), [a, b]]) {
    assert.equal(errorCode(await agent.tool(name, { customer }, full)), 'invalid_arguments')
  }
  for (const scope of ['setup:read', 'read.reports', ...scopes.map(missing => scopes.filter(s => s !== missing).join(' '))]) {
    const options = await auth(scope)
    assert.equal(await discover(options), undefined)
    assert.equal((await agent.tool(name, { external_id: 'lab-a' }, options)).status, 403)
    const denied = await agent.tool(name, { customer: a }, options)
    assert.equal(denied.status, 403)
    assert.equal(errorCode(denied), 'insufficient_scope')
    assert.ok(denied.headers.get('www-authenticate').includes(`scope="${scopes.join(' ')}"`))
  }
  const subscribe = async (customer, code, amount, terms = {}, start_date = '2026-09-01') => {
    const product = (await api('product.create', { code, name: code })).id
    const price = (await api('price.create', { product, kind: 'flat', unit_amount: amount, taxable: false, ...terms })).id
    return (await api('subscription.create', { customer, price: [price], start_date, anchor_day: 1 })).id
  }
  const first = await subscribe(a, 'basic', '45'), second = await subscribe(b, 'plus', '90')
  for (const ref of ['lab', 'LAB-A', b]) assert.deepEqual(await external(ref), unavailable)
  const run = await api('billrun.prepare', { period: '2026-09' })
  const invoices = (await api(`runs/${run.id}`)).invoices
  const collect = async (customer, subscription, number, decline) => {
    const invoice = invoices.find(i => i.subscription_id === subscription).id
    await api('invoice.approve', { invoice, acknowledge: true })
    await api('invoice.finalise', { invoice, issue_date: '2026-10-01' })
    await api('collection.customer.bind', { customer, account_ref: 'synthetic-nectar-native-account-1',
      stripe_customer_ref: 'synthetic-nectar-native-customer-' + number, confirm: true })
    const request = await api('collection.prepare', { invoice })
    if (!decline) assert.equal((await external('lab-a')).lastCharge, null)
    if (decline) edge.native.refuseNext('card_declined')
    assert.equal((await api('collection.confirm', request.instructions.confirm)).status, decline ? 'declined' : 'collected')
    return invoice
  }
  const invoice = await collect(a, first, 1, false)
  const declined = await collect(b, second, 3, true)
  const estimate = amountCents => ({ kind: 'estimated', date: '2026-11-01', amountCents, currency: 'USD' })
  const charge = { mode: 'test', date: '2026-10-22', amountCents: 4500, currency: 'USD', adjustments: [] }
  assert.deepEqual(await read(a), { available: true, lastCharge: charge, ...nothingOwed,
    subscriptions: [{ plans: ['basic'], status: 'active', nextInvoice: estimate(4500) }] })
  const { number, due_date: dueDate } =await api(`invoices/${declined}`)
  assert.deepEqual(await read(b), { available: true, lastCharge: null, moreOpenInvoices: false,
    owed: [{ currency: 'USD', amountCents: 9000, overdueCents: 0 }],
    openInvoices: [{ id: declined, number, dueOn: dueDate, overdue: false, totalCents: 9000, owedCents: 9000, currency: 'USD' }],
    subscriptions: [{ plans: ['plus'], status: 'past_due', nextInvoice: estimate(9000) }] })
  assert.deepEqual(await external('lab-a'), await read(a))
  assert.deepEqual(await external(a), await read(b))
  const window = { from: '2026-10-22T00:00:00Z', to: '2026-10-23T00:00:00Z', asOf: '2026-10-23T00:00:00Z' }
  const starts = await agent.tool('nectar.billing.summary', { metric: 'paid_starts', ...window }, await auth('read.reports'))
  assert.equal(starts.result.structuredContent.coverage, 'complete')
  assert.equal(starts.result.structuredContent.numerator, 1)
  await applyPolicy(h, owner, 'credit.policy', { two_person_above: '1000' })
  const refund = { invoice, amount: '10', destination: 'original' }
  const { basis } = await api('invoice.refund.preview', refund)
  const completed = await api('invoice.refund.execute', { ...refund, basis, confirm: true, reason: 'Synthetic correction' })
  assert.equal(completed.status, 'completed')
  charge.adjustments.push({ kind: 'refund', amountCents: 1000, date: '2026-10-22' })
  assert.deepEqual((await external('lab-a')).lastCharge, charge)
  const annual = await subscribe(a, 'extra', '150', { billing_interval: 'annual', billing_timing: 'advance' }, '2026-10-01')
  const october = await api('billrun.prepare', { period: '2026-10' })
  const issued = (await api(`runs/${october.id}`)).invoices.find(i => i.subscription_id === annual).id
  await api('invoice.approve', { invoice: issued, acknowledge: true })
  await api('invoice.finalise', { invoice: issued, issue_date: '2026-10-03' })
  const manual = await api('payment.record', { customer: a, method: 'card_external', amount: '12',
    reference: 'synthetic-receipt', received_on: '2026-10-22' })
  await api('payment.allocate', { payment: manual.payment, invoice: issued, amount: '12' })
  await api('subscription.cancel', { subscription: first, revision: (await api(`subscriptions/${first}`)).revision,
    mode: 'immediate', effective_date: '2026-10-22', reason: 'Synthetic end' })
  const before = await api('audit')
  const after = await read(a)
  assert.deepEqual(await api('audit'), before)
  assert.deepEqual(after.lastCharge, charge)
  assert.deepEqual([after.owed, after.openInvoices.map(row => [row.id, row.totalCents, row.owedCents])], [[{ currency: 'USD', amountCents: 13800, overdueCents: 0 }], [[issued, 15000, 13800]]], 'Paid in part, the rest is owed')
  // Both were recorded at the same instant, so only their IDs order them.
  assert.deepEqual(received.toSorted((a, b) => a.amountCents - b.amountCents).map(p => [p.id === manual.payment, p.amountCents, p.method, p.beforeTaxCents, p.taxCents, p.unallocatedCents, p.invoices.map(i => i.id), p.refunds]), [
    [true, 1200, 'taken_outside', 1200, 0, 0, [issued], []],
    [false, 4500, 'payment_processor', 4500, 0, 0, [invoice], [{ kind: 'refund', date: '2026-10-22', amountCents: 1000 }]],
  ])
  assert.deepEqual(after.subscriptions, [
    { plans: ['basic'], status: 'ended', nextInvoice: null },
    { plans: ['extra'], status: 'active', nextInvoice: { kind: 'issued', date: '2026-10-03', amountCents: 15000, currency: 'USD' } },
  ])
  const decision = agent.calls.at(-1).decision.id
  await h.restart()
  const audit = (await auditRows(agent)).rows.find(row => row.id === decision)
  assert.deepEqual([audit.tool, audit.outcome], [name, 'done'])
  assert.deepEqual(await read(a), after)
  assert.deepEqual(await external('lab-a'), after)
  assert.equal((await api('invoice.refund.reconcile', { refund: completed.id })).status, 'completed')
  assert.equal(edge.calls.filter(call => call.method === 'POST').length, 1)
  assert.deepEqual(await external('lab-a'), after)
  // The payout itemization proves an additional refund before its own event arrives.
  bank = processorEdge({ account: 'synthetic-nectar-native-account-1' })
  const card = bank.seed(issued, 13800, 'annual')
  card.charge.customer = card.intent.customer = 'synthetic-nectar-native-customer-1'
  const consume = async (type, object) => {
    const event = bank.event('synthetic-nectar-' + object.id + '-' + type.replace('.', '-'), type, object)
    await api('processor.event.consume', { account_ref: bank.account, event_ref: event.id })
  }
  await consume('charge.succeeded', card.charge)
  const returned = { object: 'refund', id: 'annual-refund', status: 'succeeded', amount: 1100, currency: 'usd',
    charge: card.charge.id, balance_transaction: 'annual-return', livemode: false, created: bank.at }
  const payout = { object: 'payout', id: 'annual-payout', status: 'paid', amount: card.transaction.net - returned.amount,
    currency: 'usd', automatic: true, balance_transaction: 'annual-debit', livemode: false }
  for (const object of [returned, payout]) {
    bank.objects.set(object.id, object)
    bank.transactions.set(object.balance_transaction, { ...card.transaction, type: object.object, id: object.balance_transaction,
      source: object.id, amount: -object.amount, fee: 0, net: -object.amount })
  }
  bank.payoutMembers.set(payout.id, [card.transaction.id, returned.balance_transaction])
  await consume('payout.paid', payout)
  const args = { metric: 'confirmed_collections', ...window }
  const denied = await agent.tool('nectar.billing.summary', args, full)
  assert.deepEqual([denied.status, errorCode(denied)], [403, 'insufficient_scope'])
  const summary = await agent.tool('nectar.billing.summary', args, await auth('read.reports'))
  assert.deepEqual(summary.result.structuredContent.amounts, [
    { currency: 'USD', paymentCount: 3, grossCents: 19500, refundCount: 2, refundedCents: 2100, netCents: 17400 },
  ])
  const annualCharge = { ...charge, amountCents: 13800, adjustments: [{ kind: 'refund', date: '2026-10-22', amountCents: 1100 }] }
  assert.deepEqual((await read(a)).lastCharge, annualCharge)
  assert.deepEqual((await external('lab-a')).lastCharge, annualCharge)
  await consume('refund.created', returned)
  assert.deepEqual((await external('lab-a')).lastCharge, annualCharge)
  assert.deepEqual((await read(a)).lastCharge, annualCharge)

  // The second customer then pays by bank and the bank returns the funds.
  const source = bank.seed(declined, 9000)
  source.charge.customer = source.intent.customer = 'synthetic-nectar-native-customer-3'
  source.charge.payment_method_details.type = 'us_bank_account'
  await consume('charge.succeeded', source.charge)
  const paid = { mode: 'test', date: '2026-10-22', amountCents: 9000, currency: 'USD', adjustments: [] }
  assert.deepEqual((await read(b)).lastCharge, paid)
  Object.assign(source.charge, { status: 'failed', paid: false, captured: false, amount_captured: 0 })
  await consume('charge.failed', source.charge)
  paid.adjustments.push({ kind: 'reversal', date: '2026-10-22', amountCents: 9000 })
  assert.deepEqual((await read(b)).lastCharge, paid)
  const request = (await api('erasure.request', { customer: b })).id
  await api('erasure.verify', { request, reason: 'Synthetic verification', evidence: file('proof.txt', 'Synthetic proof', 'text/plain') })
  await api('erasure.approve', { request, confirm: true })
  assert.deepEqual(await read(b), unavailable)
  assert.deepEqual(await external(a), unavailable)
  assert.deepEqual((await read(a)).lastCharge, annualCharge)
  await h.advanceClock('2026-11-01T18:00:00Z')
  assert.deepEqual((await read(a)).subscriptions[1].nextInvoice,
    { kind: 'estimated', date: '2027-10-01', amountCents: 15000, currency: 'USD' })
  const { issuer, installationId, privateKey, kid } = agent.signer, iat = seconds()
  const settings = await signJws(privateKey, kid, 'rer-business-settings+jwt', {
    v: 1, iss: issuer, aud: h.origin, sub: installationId, business: agent.business, email: agent.person.email,
    owner_id: agent.person.sub, jti: randomUUID(), iat, exp: iat + 300, rev: 2, values: {}, logo: null, team: null, detached: true,
  })
  assert.equal((await h.raw('/api/rer/business-settings', { body: { settings } })).status, 200)
  assert.equal((await agent.mcp('tools/list', {}, full)).status, 401)
  assert.equal((await agent.tool(name, { customer: a }, full)).status, 401)
  assert.equal((await agent.tool(name, { external_id: 'lab-a' }, full)).status, 401)
  console.log('Customer billing passed through scoped MCP discovery, reads, restart, erasure and disconnect.')
}
