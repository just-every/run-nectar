import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { accessToken, autonomousPolicy, heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { schemaErrors } from '../../src/modules/agent-door/conformance/schema.mjs'
import { pairedAgent } from './billing-summary.mjs'
import { harnessOptions as persistent } from './delegated-reads.mjs'
import { trialControls } from './trial-authority.mjs'

const name = 'nectar.trials.outcomes', scope = 'read.trial_outcomes'
const args = { from: '2026-09-15', to: '2026-09-16' }
const base = process.env.NECTAR_TRIAL_BASE
export const harnessOptions = () => ({ ...persistent(), localTime: '2026-09-10T19:00:00Z' })

export async function trialManager(h, owner, window = args) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  const agent = await pairedAgent(h, owner), consent = randomUUID()
  const grant = { token: await accessToken(agent, { scope, consent }) }
  const list = async (options = grant) => (await agent.mcp('tools/list', {}, options)).result.tools
  const call = (input = window, options) => agent.tool(name, input, { ...grant, ...options })
  const tools = await list()
  assert.deepEqual(tools.map(tool => tool.name), [name])
  const [tool] = tools
  assert.equal(tool.annotations.readOnlyHint, true)
  assert.equal(tool._meta['com.runeditrun/scope'], scope)
  assert.ok(agent.resourceScopes.includes(scope))
  const read = async (input = window, options) => {
    const answer = await call(input, options)
    assert.equal(errorCode(answer), null)
    const value = answer.result.structuredContent
    assert.deepEqual(schemaErrors(tool.outputSchema, value), [])
    assert.deepEqual([value.from, value.to], [input.from, input.to])
    assert.doesNotMatch(JSON.stringify(value), /@|synthetic|private|example|stripe|Cents|href|\/app\/|[a-f0-9]{8}-[a-f0-9]{4}-/i)
    const t = value.totals
    if (t) {
      assert.equal(t.due, t.converted + t.endedUnpaid + t.unresolved)
      assert.equal(t.converted, t.convertedWithPayment + t.convertedWithoutPayment)
      assert.equal(t.withAppliedPayment, t.convertedWithPayment + t.endedUnpaidWithPayment + t.unresolvedWithPayment)
    }
    return value
  }
  const state = async () => {
    const tables = ['nc_subscriptions', 'nc_trial_extensions', 'nc_trial_collections', 'nc_native_collections',
      'nc_invoices', 'nc_invoice_lines', 'nc_allocations', 'nc_payments', 'nc_retry_attempts', 'nc_processor_reversals',
      'nc_invoice_refunds', 'nc_processor_events', 'nc_audit', 'nc_notifications', 'nc_webhook_deliveries',
      'nc_notices', 'nc_tasks', 'nc_proposals', 'nc_company_number_reports', 'nc_erased_records']
    const snapshots = await h.database.batch(tables.map(table => h.database.prepare('SELECT count(*) AS n FROM ' + table)))
    const { value } = await h.database.prepare('SELECT value FROM nc_privacy_generation WHERE id=1').first()
    return { generation: value, records: snapshots.map(row => row.results[0].n), mail: h.mails.length }
  }
  return { agent, api, call, list, tool, consent, grant, read, state, scope, args: window, base }
}

async function setup(api) {
  const { id: product } = await api('product.create', { code: 'lab', name: 'Private service' })
  const { id: price } = await api('price.create', { product, kind: 'flat', unit_amount: '300', taxable: false })
  const customer = async label => (await api('customer.create', { external_id: label, name: 'Private ' + label,
    billing_email: label + '@example.test' })).id
  const start = async (customer, trial_end, trial_payment, start_date = '2026-09-01') => (await api('subscription.create', {
    customer, start_date, anchor_day: 1, price: [price], trial_end, trial_payment,
  })).id
  const first = await customer('nocard')
  const unpaid = await start(first, args.from, 'none')
  const peer = await start(first, '2026-12-01', 'card', '2026-11-01')
  const shared = await customer('shared')
  const converted = await start(shared, args.from, 'card', '2026-08-01')
  await api('charge.add', { customer: shared, subscription: converted, amount: '25', taxable: false,
    description: 'Private onboarding', effective_date: '2026-08-05' })
  const paid = await start(shared, '2026-09-13', 'card')
  for (const trialEnd of ['2026-09-14', args.from]) {
    assert.deepEqual(await api('trial.extend', { subscription: paid, days: 1 }), { id: paid, trialEnd })
  }
  const other = await start(shared)
  const unresolved = await start(shared, args.to)
  const later = await start(shared, args.from, 'card')
  await api('trial.extend', { subscription: later, days: 30 })
  const cancelled = await start(shared, args.from, 'card')
  await api('subscription.cancel', { subscription: cancelled, revision: (await api('subscriptions/' + cancelled)).revision,
    mode: 'immediate', effective_date: '2026-09-12', reason: 'Private cancellation during trial' })
  return { shared, unpaid, converted, paid, other, unresolved, later, peer }
}

async function boundary(h, lab, rows) {
  const { api, call, read, agent } = lab
  await h.advanceClock('2026-09-15T06:59:59.999Z')
  const early = await read()
  assert.deepEqual([early.timezone, early.observedOn, early.available, early.coverage, early.reasons, early.totals],
    ['America/Los_Angeles', '2026-09-14', false, 'partial', ['future_dates'], null])
  const prior = await read({ from: '2026-09-13', to: args.from })
  assert.deepEqual([prior.coverage, prior.reasons, prior.totals], ['no_source', ['no_due_trials'], null])
  assert.equal((await api('trial.resolve', { subscription: rows.converted }, 409)).error, 'trial_not_ended')
  await agent.adopt(heldPolicy())
  const held = await call()
  await h.advanceClock('2026-09-15T07:00:00Z')
  const { approval } = (await agent.decideApproval(held)).body
  assert.deepEqual([approval.state, approval.code], ['refused', 'approval_evidence_changed'])
  await agent.adopt(autonomousPolicy())
  const at = await read()
  assert.deepEqual([at.observedOn, at.totals.due, at.totals.unresolved, at.totals.withAppliedPayment], [args.from, 3, 3, 0])
  for (const subscription of [rows.unpaid, rows.converted, rows.paid]) {
    const outcome = subscription === rows.unpaid ? 'ended_unpaid' : 'converted'
    assert.equal((await api('trial.resolve', { subscription })).outcome, outcome)
    assert.equal((await api('subscriptions/' + subscription)).trial_outcome, outcome)
  }
  const tomorrow = await read({ ...args, to: '2026-09-17' })
  assert.deepEqual([tomorrow.coverage, tomorrow.reasons, tomorrow.totals.due], ['partial', ['future_dates'], 3])
  const result = await read()
  assert.deepEqual([result.totals.converted, result.totals.endedUnpaid, result.totals.convertedWithoutPayment], [2, 1, 2])
}

async function billed(h, { api, read }, rows) {
  await h.advanceClock('2026-10-01T07:00:00Z')
  // An older period issued late has a paid one-time fee on this very
  // subscription. Its issue date alone cannot make it a post-trial bill.
  const august = await api('billrun.prepare', { period: '2026-08' })
  const [{ id: prior, total_cents, subscription_id }] = (await api('runs/' + august.id)).invoices
  assert.deepEqual([total_cents, subscription_id], [2500, rows.converted])
  await api('invoice.approve', { invoice: prior, acknowledge: true })
  await api('invoice.finalise', { invoice: prior, issue_date: '2026-10-01' })
  const run = await api('billrun.prepare', { period: '2026-09' })
  const { invoices } = await api('runs/' + run.id)
  const draft = subscription => invoices.find(i => i.subscription_id === subscription)
  assert.equal(draft(rows.unpaid).total_cents, 0)
  assert.equal(draft(rows.later).total_cents, 0)
  const record = async (amount, reference) => (await api('payment.record', { customer: rows.shared,
    method: 'bank_transfer', received_on: '2026-10-01', amount, reference })).payment
  const apply = (subscription, payment, amount) => api('payment.allocate', { invoice: draft(subscription).id, payment, amount })
  for (const subscription of [rows.other, rows.converted, rows.paid, rows.unresolved]) {
    const { id: invoice } = draft(subscription)
    await api('invoice.approve', { invoice, acknowledge: true })
    assert.equal((await read()).totals.withAppliedPayment, 0)
    await api('invoice.finalise', { invoice, issue_date: '2026-10-01' })
  }
  await api('payment.allocate', { invoice: prior, payment: await record('25', 'private-fee'), amount: '25' })
  await api('credit.issue', { invoice: draft(rows.converted).id, amount: '160', reason: 'Private service credit' })
  const credited = await api('invoices/' + draft(rows.converted).id)
  assert.deepEqual([credited.paidCents, credited.balanceCents, credited.creditedCents], [0, 0, 16000])
  await apply(rows.other, await record('300', 'private-sibling'), '300')
  await apply(rows.unresolved, await record('150', 'private-unresolved'), '150')
  const payment = await record('160', 'private-split')
  const before = await read()
  assert.equal(before.totals.withAppliedPayment, 0, 'no attribution across subscriptions or from unapplied money')
  const invoice = () => api('invoices/' + draft(rows.paid).id)
  const issued = await invoice()
  assert.equal(issued.total_cents, 16000)
  assert.equal(issued.lines.find(l => l.kind === 'flat').period_start, args.from)
  await apply(rows.paid, payment, '10')
  assert.equal((await invoice()).paidCents, 1000)
  const second = await read({ from: args.to, to: '2026-09-17' })
  assert.deepEqual([second.totals.unresolved, second.totals.unresolvedWithPayment, second.totals.converted], [1, 1, 0])
  return async () => {
    await apply(rows.paid, payment, '150')
    const updated = await invoice()
    assert.deepEqual([updated.paidCents, updated.allocations.length], [16000, 2])
  }
}

export async function trialOutcomesFlow(h, owner) {
  const lab = await trialManager(h, owner)
  const { api, agent, list, call, read, state } = lab
  if (base) await h.restart(undefined, base)
  const rows = await setup(api)
  if (base) {
    assert.deepEqual(await list(), [])
    assert.equal(errorCode(await call()), 'tool_not_found')
    await h.restart(undefined, 'dist/server')
  }
  await boundary(h, lab, rows)
  const settle = await billed(h, lab, rows)
  const snapshot = await state()
  if (base) {
    await h.restart(undefined, base)
    assert.deepEqual(await list(), [])
    assert.equal(errorCode(await call()), 'tool_not_found')
    assert.equal((await api('subscriptions/' + rows.paid)).trial_outcome, 'converted')
    assert.equal((await api('subscriptions/' + rows.converted)).trial_outcome, 'converted')
    await h.restart(undefined, 'dist/server')
  }
  const current = await read()
  assert.deepEqual([current.available, current.coverage, current.reasons], [true, 'complete', []])
  assert.deepEqual(current.totals, {
    due: 3, converted: 2, endedUnpaid: 1, unresolved: 0, withAppliedPayment: 1,
    convertedWithPayment: 1, convertedWithoutPayment: 1, unresolvedWithPayment: 0, endedUnpaidWithPayment: 0,
    paidOnRetry: 0, withVerifiedRefund: 0, withReversal: 0, withAnyReturn: 0, paymentUncertain: 0, refundUncertain: 0,
  })
  assert.deepEqual(await state(), snapshot)
  console.log('September 15 retained trial outcomes', current.totals)
  await trialControls(h, lab, current, settle, rows.shared, rows.peer)
  assert.deepEqual(agent.points.filter(point => !point.ok), [])
}
