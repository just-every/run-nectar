import { withdrawal } from './allocation-authority.mjs'
import { missingPayment } from './allocation-links.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { accessToken, autonomousPolicy, heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { allocationReads, summary, detail, scope, reportPath, evidencePath } from './allocation-reads.mjs'
import { pairedAgent } from './billing-summary.mjs'
import { harnessOptions as persistent } from './delegated-reads.mjs'
import { processorEdge } from './processor-edge.mjs'
import { deliverProcessorEvent, webhookSecret } from './processor-events.mjs'

const base = process.env.NECTAR_ALLOCATIONS_BASE
const from = '2026-10-22T10:00:00Z', to = '2026-10-22T10:00:02Z'
const effective = '2026-10-22T10:00:05Z', observed = '2026-10-22T10:01:00Z'
const dates = { from, to, asOf: observed }
let edge
export const businessTimezone = 'UTC'
export function harnessOptions() {
  const secret = randomUUID()
  edge = processorEdge({ secret })
  return { ...persistent(), localTime: from, stripeFetch: edge.fetch, stripeSecret: secret, stripeWebhookSecret: webhookSecret }
}

async function bankReturn(h, api) {
  const { id: customer } = await api('customer.create', { external_id: 'bank', name: 'Private lab', billing_email: 'bank@example.test' })
  const { id: product } = await api('product.create', { code: 'lab', name: 'Private service' })
  const { id: price } = await api('price.create', { product, kind: 'flat', unit_amount: '64', taxable: false })
  const { id: subscription } = await api('subscription.create', { customer, start_date: '2026-07-01', price: [price],
    trial_end: '2026-08-01', trial_payment: 'card' })
  await api('trial.resolve', { subscription })
  const run = await api('billrun.prepare', { period: '2026-08' })
  const [{ id: invoice }] = (await api('runs/' + run.id)).invoices
  await api('invoice.approve', { invoice, acknowledge: true })
  await api('invoice.finalise', { invoice, issue_date: '2026-09-01' })
  await api('collection.customer.bind', { customer, account_ref: edge.account, stripe_customer_ref: edge.customerRef, confirm: true })
  const { charge } = edge.seed(invoice, 6400, 'bank')
  charge.payment_method_details.type = 'us_bank_account'
  const send = async (type, seconds) => {
    const event = edge.event('synthetic-' + seconds, type, charge, edge.at + seconds)
    const delta = (Date.parse(h.vars.NECTAR_LOCAL_TIME) - Date.parse('2026-10-22T12:00:00Z')) / 1000
    for (const replayed of [false, true]) assert.equal((await deliverProcessorEvent(h, event, { delta })).replayed, replayed)
  }
  await send('charge.succeeded', 0)
  assert.equal((await api('invoices/' + invoice)).balanceCents, 0)
  await h.advanceClock(observed)
  Object.assign(charge, { status: 'failed', paid: false, failure_code: 'insufficient_funds',
    outcome: { network_decline_code: 'R01' }, failure_balance_transaction: 'synthetic-return' })
  edge.transactions.set(charge.failure_balance_transaction, { object: 'balance_transaction', id: charge.failure_balance_transaction,
    type: 'payment_failure_refund', source: charge.id, amount: -6400, fee: 0, net: -6400, currency: 'usd',
    status: 'available', created: edge.at + 5, available_on: edge.at + 5 })
  await send('charge.failed', 5)
  return { customer, invoice }
}

export async function allocationBalancesFlow(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  const agent = await pairedAgent(h, owner)
  const token = await accessToken(agent, { scope: 'read.reports' })
  async function read(metric, input = dates) {
    const answer = await agent.tool(summary, { metric, ...input }, { token })
    assert.equal(errorCode(answer), null)
    return answer.result.structuredContent
  }
  if (base) await h.restart(undefined, base)
  const { customer, invoice } = await bankReturn(h, api)
  const native = await api('invoices/' + invoice)
  const history = async () => {
    const collections = await read('confirmed_collections')
    const starts = await read('paid_starts')
    assert.deepEqual([collections.amounts[0].netCents, starts.numerator, native.paidCents, native.balanceCents], [6400, 1, 0, 6400])
    console.log('First application net 6400, starts 1, invoice paid 0, due 6400')
  }
  await history()
  if (base) {
    assert.equal(errorCode(await agent.tool(summary, { metric: 'allocation_balances', ...dates }, { token })), 'invalid_arguments')
    await h.restart(undefined, 'dist/server')
    await history()
  }
  const lab = await allocationReads(agent, api)
  const { book, evidence } = lab
  const args = { invoice, asOf: observed }
  const before = await state(h)
  assert.equal((await agent.tool(detail, args, { token: null })).status, 401)
  for (const restricted of ['read.reports', 'read.collection_detail', agent.resourceScopes.filter(r => r !== scope).join(' ')]) {
    const options = { token: await accessToken(agent, { scope: restricted }) }
    assert.ok(!(await lab.list(options)).some(t => t.name === detail))
    const denied = await agent.tool(detail, args, options)
    assert.deepEqual([denied.status, errorCode(denied), denied.result], [403, 'insufficient_scope', undefined])
  }
  await h.api(evidencePath(args), { bearer: lab.grant.token }, undefined, 401)
  await h.api(reportPath(dates), undefined, undefined, 401)
  await api(reportPath(dates) + '&invoice=' + invoice, undefined, 400)
  await api(evidencePath(args) + '&asOf=' + to, undefined, 400)
  for (const asOf of ['2026-02-30T00:00:00Z', '2099-01-01T00:00:00Z', '2026-10-01T00:00:00+01:00']) {
    assert.equal(errorCode(await agent.tool(detail, { invoice, asOf }, lab.grant)), 'invalid_arguments')
    await api(evidencePath({ invoice, asOf }), undefined, 400)
  }
  assert.equal((await evidence({ ...args, invoice: randomUUID() })).coverage, 'no_source')
  const result = await book(dates)
  assert.deepEqual([result.coverage, result.reasons], ['complete', []])
  const [usd] = result.amounts
  assert.deepEqual(usd, {
    currency: 'USD',
    activity: {
      recordedCents: 6400, firstAppliedPayments: 1, firstAppliedPaymentCents: 6400, applications: 1,
      appliedCents: 6400, appliedFromOlderPaymentsCents: 0, reversals: 0, reversedCents: 0,
      reversedFromEarlierApplicationsCents: 0, returnedUnappliedCents: 0, refunds: 0, refundedCents: 0,
    },
    windowApplications: { reversedCents: 6400, allocatedCents: 0 },
    atCutoff: {
      recordedCents: 6400, appliedCents: 6400, reversedCents: 6400, allocatedCents: 0,
      accountsWithAllocations: 0, invoicesWithAllocations: 0, unappliedCents: 0, returnedUnappliedCents: 0,
      refundedCents: 0, reopenedCents: 6400, reopenedInvoices: 1,
    },
  })
  const iso = t => new Date(t).toISOString()
  const current = await evidence(args)
  const [{ payment_id: payment, id: allocation }] = native.allocations
  assert.deepEqual(current.evidence, {
    invoice, currency: 'USD', issueDate: '2026-09-01', dueDate: '2026-10-01', issuedAt: iso(native.issued_at),
    totalCents: 6400, creditsAndNetWriteOffsCents: 0, balanceCents: 6400, appliedCents: 6400,
    reversedCents: 6400, allocatedCents: 0, reopenedCents: 6400,
    applications: [{ allocation, payment, amountCents: 6400, paymentCents: 6400, allocatedCents: 0,
      receivedOn: '2026-10-22', recordedAt: iso(from), firstAppliedAt: iso(from), appliedAt: iso(from), unappliedCents: 0 }],
    reversals: [{ allocation, amountCents: 6400, effectiveAt: iso(effective), firstNoticeAt: iso(observed) }],
    refunds: [],
  })
  assert.deepEqual((await book({ ...dates, asOf: to })).amounts[0].windowApplications, { reversedCents: 0, allocatedCents: 6400 })
  const earlier = (await evidence({ invoice, asOf: to })).evidence
  assert.deepEqual([earlier.allocatedCents, earlier.balanceCents, earlier.reversals], [6400, 0, []])
  const restated = await evidence({ invoice, asOf: effective })
  assert.equal(restated.observedAt, iso(observed))
  assert.deepEqual(restated.evidence, current.evidence, 'late intake restates the effective cutoff inclusively')
  const later = (await book({ from: effective, to: observed, asOf: observed })).amounts[0]
  assert.deepEqual([later.activity.firstAppliedPayments, later.activity.reversals, later.activity.reversedFromEarlierApplicationsCents,
    later.atCutoff], [0, 1, 6400, usd.atCutoff])
  const pre = await book({ ...dates, from: '2026-08-01T00:00:00Z', to: '2026-08-02T00:00:00Z', asOf: '2026-08-02T00:00:00Z' })
  assert.deepEqual([pre.coverage, pre.amounts], ['no_source', null])
  await crossCheck(agent, invoice)
  const page = path => h.page('/app/' + path, owner)
  assert.match(await page('reports/collections?period=2026-10'), /href="\/app\/reports\/allocations"/)
  assert.ok((await page('invoices/' + invoice)).includes('href="/app/reports/allocations/' + invoice + '"'))
  assert.ok((await page(reportPath(dates))).includes('$64.00 reopened'))
  assert.ok((await page('reports/allocations')).includes('$64.00 reopened'))
  const screen = await page(evidencePath(args))
  for (const fact of ['$0.00 remains allocated', '$64.00 is due', iso(effective), iso(observed), allocation, payment]) {
    assert.ok(screen.includes(fact), fact)
  }
  await h.restart()
  assert.deepEqual(await evidence(args), current)
  assert.deepEqual(await book(dates), result)
  assert.deepEqual(await state(h), before)
  assert.deepEqual(await read('allocation_balances', { ...dates, invoice, customer, exposure: effective }), result)
  await agent.adopt(heldPolicy())
  const held = await agent.tool(detail, args, lab.grant), pending = await agent.tool(detail, args, lab.grant)
  assert.equal(held.result.resultType, 'input_required')
  assert.equal(held.result.structuredContent, undefined)
  assert.equal((await agent.decideApproval(held)).body.approval.state, 'executed')
  const resume = { ...lab.grant, requestState: held.result.requestState }
  assert.deepEqual((await agent.tool(detail, args, resume)).result.structuredContent, current)
  assert.equal(errorCode(await agent.tool(detail, { ...args, asOf: to }, resume)), 'invalid_arguments')
  const recorded = '2026-10-22T10:02:00Z'
  await h.advanceClock(recorded)
  const wire = await api('payment.record', { customer, amount: '100', method: 'bank_transfer', reference: 'private-replacement',
    received_on: '2026-10-20' })
  assert.equal((await agent.decideApproval(pending)).body.approval.code, 'approval_evidence_changed')
  assert.equal(errorCode(await agent.tool(detail, args, resume)), 'approval_evidence_changed')
  await agent.adopt(autonomousPolicy())
  await reapply(h, api, lab, read, page, customer, invoice, wire.payment, recorded)
  await missingPayment(h, api, edge, lab, customer, invoice)
  await withdrawal(h, api, agent, lab, customer, invoice, base, () => state(h))
  console.log('Reversal effective at 10:00:05Z, observed at 10:01Z. Allocated 0, reversed 6400, reopened 6400, refunded 0, unapplied 0.')
}

async function state(h) {
  const tables = ['nc_payments', 'nc_allocations', 'nc_processor_reversals', 'nc_processor_events', 'nc_invoice_refunds',
    'nc_privacy_generation', 'nc_company_number_reports', 'nc_notifications', 'nc_webhook_deliveries', 'nc_audit']
  const rows = await h.database.batch(tables.map(name => h.database.prepare('SELECT * FROM ' + name + ' ORDER BY rowid')))
  return { records: rows.map(r => r.results), mails: h.mails.length, calls: edge.calls.length }
}

async function crossCheck(agent, invoice) {
  async function other(name, args, scope) {
    const response = await agent.tool('nectar.' + name, args, { token: await accessToken(agent, { scope }) })
    assert.equal(errorCode(response), null)
    return response.result.structuredContent
  }
  const due = await other('reminder.due', {}, 'read.reminder_due')
  assert.deepEqual(due.invoices.map(r => [r.invoice, r.balanceCents, r.recordedStage]), [[invoice, 6400, null]])
  const recovery = await other('reminder.recovery', dates, 'read.reminder_recovery read.reminder_delivery read.collection_detail')
  assert.deepEqual([recovery.reasons, recovery.totals], [['no_dated_claims'], null])
  const { totals } = await other('trials.outcomes', { from: '2026-08-01', to: '2026-08-02' }, 'read.trial_outcomes')
  assert.deepEqual([totals.due, totals.convertedWithPayment, totals.withReversal, totals.withVerifiedRefund], [1, 1, 1, 0])
}

async function reapply(h, api, { book, evidence }, read, page, customer, invoice, payment, recorded) {
  const first = '2026-10-22T11:00:00Z', second = '2026-10-22T11:02:00Z', end = '2026-10-22T11:03:00Z'
  const allocate = (payment, invoice, amount) => api('payment.allocate', { payment, invoice, amount })
  await h.advanceClock(first)
  await allocate(payment, invoice, '25')
  const window = { from: recorded, to: first, asOf: first }
  const [before] = (await book(window)).amounts
  assert.deepEqual([before.activity.recordedCents, before.activity.applications, before.atCutoff.allocatedCents,
    before.atCutoff.unappliedCents, before.atCutoff.reopenedCents], [10000, 0, 2500, 7500, 3900])
  const partial = (await evidence({ invoice, asOf: first })).evidence
  assert.deepEqual([partial.balanceCents, partial.allocatedCents, partial.reopenedCents], [3900, 2500, 3900])
  assert.equal((await api('invoices/' + invoice)).balanceCents, partial.balanceCents)
  const manual = async (customer, amount) => {
    const day = '2026-09-01'
    const { charge } = await api('charge.add', { customer, amount, description: 'Private lab', effective_date: day, taxable: false })
    const { id: invoice } = await api('invoice.manual', { customer, charges: [charge], service_date: day })
    await api('invoice.approve', { invoice, acknowledge: true })
    await api('invoice.finalise', { invoice, issue_date: day })
    return invoice
  }
  const sibling = await manual(customer, '20')
  const { id: cad } = await api('customer.create', { name: 'Private CAD', external_id: 'cad', currency: 'CAD', billing_email: 'cad@example.test' })
  const foreign = await manual(cad, '8')
  await h.advanceClock(second)
  await allocate(payment, invoice, '39')
  await allocate(payment, sibling, '20')
  await api('balance.return', { customer, payment, amount: '6', reason: 'Partial return', reference: 'private-return' })
  const other = await api('payment.record', { customer: cad, amount: '8', received_on: '2026-10-21', method: 'check', reference: 'foreign' })
  await allocate(other.payment, foreign, '6')
  await h.restart(end)
  const last = { from: second, to: end, asOf: end }
  const result = await book(last)
  assert.deepEqual(result.amounts.map(r => r.currency), ['CAD', 'USD'])
  const [canadian, usd] = result.amounts
  assert.deepEqual([canadian.activity.firstAppliedPaymentCents, canadian.atCutoff.allocatedCents,
    canadian.atCutoff.unappliedCents], [800, 600, 200])
  assert.deepEqual([usd.activity.firstAppliedPaymentCents, usd.activity.appliedCents, usd.activity.appliedFromOlderPaymentsCents,
    usd.activity.returnedUnappliedCents, usd.activity.refundedCents], [0, 5900, 5900, 600, 0])
  assert.deepEqual(usd.atCutoff, {
    recordedCents: 16400, appliedCents: 14800, reversedCents: 6400, allocatedCents: 8400, accountsWithAllocations: 1,
    invoicesWithAllocations: 2, unappliedCents: 1000, returnedUnappliedCents: 600, refundedCents: 0, reopenedCents: 0, reopenedInvoices: 0,
  })
  const split = { from: first, to: second, asOf: end }
  const start = (await book(split)).amounts.find(r => r.currency === 'USD')
  assert.deepEqual([start.activity.firstAppliedPaymentCents, start.activity.appliedCents, start.atCutoff], [10000, 2500, usd.atCutoff])
  assert.equal((await read('paid_starts', split)).numerator, 0, 'same account never starts twice')
  assert.deepEqual((await evidence({ invoice, asOf: first })).evidence, partial)
  const paid = (await evidence({ invoice, asOf: end })).evidence
  assert.deepEqual([paid.balanceCents, paid.applications.length, paid.appliedCents, paid.reversedCents], [0, 3, 12800, 6400])
  const splitPage = await page(evidencePath({ invoice, asOf: end }))
  assert.equal(splitPage.split('$100.00').length - 1, 1, 'show the payment face once across two applications')
  assert.ok(splitPage.includes('$10.00'))
  assert.ok((await page('invoices/' + foreign)).includes('paid CAD 6.00 + owed CAD 2.00'))
  assert.ok((await page(evidencePath({ invoice: foreign, asOf: end }))).includes('CAD 6.00 remains allocated'))
  const [application] = (await evidence({ invoice: sibling, asOf: end })).evidence.applications
  assert.deepEqual([application.payment, application.receivedOn, application.recordedAt, application.firstAppliedAt,
    application.appliedAt, application.unappliedCents], [payment, '2026-10-20', ...[recorded, first, second].map(t => new Date(t).toISOString()), 1000])
  assert.equal((await api('payments')).find(p => p.id === payment).unallocated_cents, 1000)
  assert.equal((await api('invoices/' + invoice)).balanceCents, 0)
}
