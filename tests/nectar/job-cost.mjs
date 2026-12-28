import assert from 'node:assert/strict'
import { accessToken, autonomousPolicy, heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { schemaErrors } from '../../src/modules/agent-door/conformance/schema.mjs'
import { summaryAgent } from './billing-summary.mjs'
import { harnessOptions as persistent } from './delegated-reads.mjs'

export const harnessOptions = () => ({ ...persistent(), localTime: '2026-03-01T18:00:00Z' })
const name = 'nectar.jobs.cost', scope = 'read.job_cost'
const period = { from: '2026-02-01', to: '2026-03-01', currency: 'USD' }
const jobs = { source: 'render-log.v1', paid: 4, free: 2 }
const money = { source: 'outside-seller.v1', currency: 'USD', status: 'actual', earned: '10', refunds: '1.25', cardFees: '0.30', unusedCredit: '80' }
const cost = { ...period, source: 'compute.v1', checkedAt: '2026-03-01T08:00:00Z', basis: 'average', all: '0.0025' }
const outside = { ...period, jobs, money, cost }

function incomplete(result, reason) {
  for (const key of ['totalCost', 'perJob', 'remainder']) {
    assert.deepEqual(result[key], { value: null, status: 'unknown', reason }, key)
  }
}

export async function jobCostFlow(h, owner) {
  const { agent } = await summaryAgent(h, owner)
  const token = await accessToken(agent, { scope })
  const [tool] = (await agent.mcp('tools/list', {}, { token })).result.tools
  assert.equal(tool.name, name)
  assert.equal(tool.annotations.readOnlyHint, true)
  assert.ok(agent.resourceScopes.includes(scope))
  const call = (args, options) => agent.tool(name, args, { token, ...options })
  async function read(args) {
    const response = await call(args)
    assert.equal(errorCode(response), null)
    const result = response.result.structuredContent
    assert.deepEqual(schemaErrors(tool.outputSchema, result), [])
    assert.equal(response.result._meta['com.runeditrun/untrusted'], true)
    return result
  }
  const api = (path, body) => h.api(path, owner, body)
  const snapshot = async () => [await api('audit'), await api('runs'), await api('proposals'), h.mails.length]
  const before = await snapshot()
  const report = await read(outside)
  assert.deepEqual([report.jobSource, report.externalMoneySource, report.earningsBasis], [jobs.source, money.source, 'external'])
  assert.deepEqual([report.paidJobs.value, report.freeJobs.value, report.unusedCredit.value], [4, 2, '80.00'])
  assert.deepEqual(report.afterFees, { status: 'actual', value: '8.45' })
  assert.deepEqual(report.cost, { ...cost, stale: false })
  assert.deepEqual([report.perJob.value, report.totalCost.value], ['0.0025', '0.015'])
  assert.deepEqual(report.remainder, { value: '8.435', status: 'estimate' })

  const { all, ...coverage } = cost
  const paidOnly = { ...coverage, paid: all }
  incomplete(await read({ ...outside, cost: paidOnly }), 'missing_free_cost')
  const noneFree = await read({ ...outside, jobs: { ...jobs, free: 0 }, cost: paidOnly })
  assert.equal(noneFree.totalCost.value, '0.01')
  const freeOnly = await read({ ...outside, cost: { ...coverage, free: '0.000001' } })
  incomplete(freeOnly, 'missing_paid_cost')
  assert.equal(freeOnly.freeCost.value, '0.000002')
  const different = await read({ ...outside, cost: { ...paidOnly, free: '0.004' } })
  assert.deepEqual([different.paidCost.value, different.freeCost.value, different.perJob.value], ['0.01', '0.008', '0.003'])
  const split = { ...period, source: 'compute.v2', checkedAt: cost.checkedAt, basis: 'bill', paid: '2', paidJobs: 4 }
  const partial = await read({ ...outside, cost: split })
  assert.equal(partial.paidPerJob.value, '0.50')
  incomplete(partial, 'missing_free_cost')
  const bill = { ...split, free: '0.01', freeJobs: 2 }
  const corrected = await read({ ...outside, cost: bill })
  assert.deepEqual([corrected.cost.source, corrected.freePerJob.value, corrected.perJob.value], ['compute.v2', '0.005', '0.335'])
  assert.deepEqual(corrected.remainder, { value: '6.44', status: 'actual' })
  const revised = await read({ ...outside, jobs: { ...jobs, source: 'render-log.v2', free: 3 } })
  assert.deepEqual([revised.totalCost.value, revised.remainder.value, revised.jobSource], ['0.0175', '8.4325', 'render-log.v2'])
  assert.deepEqual(await read(outside), report)
  incomplete(await read({ ...outside, cost: { ...bill, from: '2026-02-02' } }), 'bill_period_mismatch')
  incomplete(await read({ ...outside, cost: { ...bill, freeJobs: 1 } }), 'free_bill_count_mismatch')
  incomplete(await read({ ...outside, cost: { ...cost, currency: 'CAD' } }), 'cost_currency_mismatch')
  incomplete(await read({ ...outside, jobs: { source: jobs.source, paid: 4 } }), 'missing_job_count')
  const otherCurrency = await read({ ...outside, money: { ...money, currency: 'EUR' } })
  assert.equal(otherCurrency.remainder.reason, 'money_currency_mismatch')
  assert.equal(otherCurrency.totalCost.value, '0.015')
  const missing = await read({ ...period, money })
  assert.equal(missing.afterFees.value, '8.45')
  incomplete(missing, 'missing_cost')
  const pooled = { ...cost, basis: 'bill', all: '1', paidJobs: 4, freeJobs: 2 }
  const forecast = await read({ ...outside, cost: pooled, money: { ...money, status: 'estimate' } })
  assert.equal(forecast.remainder.status, 'estimate')
  assert.equal(forecast.totalCost.status, 'actual')
  const loss = await read({ ...outside, cost: pooled, money: { ...money, refunds: '11' } })
  assert.deepEqual([loss.perJob.value, loss.paidCost.reason, loss.remainder.value], ['0.166667', 'bill_not_split', '-2.30'])
  const zero = await read({ ...outside, jobs: { ...jobs, paid: 0, free: 0 } })
  assert.equal(zero.perJob.reason, 'no_jobs')
  for (const field of ['cardFees', 'refunds']) {
    const reading = { ...money }
    delete reading[field]
    const result = await read({ ...outside, money: reading })
    assert.equal(result.afterFees.reason, field === 'cardFees' ? 'missing_card_fees' : 'missing_refunds')
    assert.equal(result.remainder.value, null)
    assert.equal(result.totalCost.value, '0.015')
  }
  for (const change of [{ to: period.from }, { from: '2026-02-30' }, { to: '2026-03-02' }, { useNectarPrepaid: true },
    { jobs: { ...jobs, free: 0.5 } }, { money: { ...money, source: '' } }, { cost: { ...cost, all: '1e-3' } },
    { cost: { ...cost, paid: '1' } }, { cost: { ...cost, checkedAt: '2026-03-02T08:00:00Z' } }, { cost: { ...cost, checkedAt: '2026-03-01T07:59:59Z' } }]) {
    assert.equal(errorCode(await call({ ...outside, ...change })), 'invalid_arguments')
  }
  assert.deepEqual(await snapshot(), before)
  await agent.adopt(heldPolicy())
  const held = await call(outside)
  assert.equal(held.result.resultType, 'input_required')
  assert.equal((await agent.decideApproval(held)).body.approval.state, 'executed')
  const resume = { requestState: held.result.requestState }
  assert.deepEqual((await call(outside, resume)).result.structuredContent, report)
  assert.equal(errorCode(await call({ ...outside, cost: bill }, resume)), 'invalid_arguments')
  await agent.adopt(autonomousPolicy(), { paused: true })
  assert.equal(errorCode(await call(outside, resume)), 'agents_paused')
  await agent.adopt(autonomousPolicy())
  await nativeExample(h, api, read)
  const rechecked = { ...cost, checkedAt: '2026-04-01T17:00:00Z' }
  assert.equal((await read({ ...outside, cost: rechecked })).cost.stale, true)
  console.log('Job costs through signed MCP passed for outside and prepaid work, corrections, coverage, approval and Pause.')
}

async function nativeExample(h, api, read) {
  const email = 'finance@example.test'
  await api('access.give', { email, name: 'Fictional finance', role: 'finance' })
  const finance = await h.signIn(email, { requested: true })
  const { id: customer } = await api('customer.create', { external_id: 'paper', name: 'Paper', billing_email: 'paper@example.test' })
  const { id: meter } = await api('meter.create', { code: 'render', name: 'Render', unit_label: 'jobs' })
  const { id: product } = await api('product.create', { code: 'studio', name: 'Studio' })
  const { id: price } = await api('price.create', { product, kind: 'unit', meter, unit_amount: '2', taxable: false })
  const day = '2026-03-01'
  const { id: subscription } = await api('subscription.create', { customer, start_date: day, price: [price] })
  const { request } = await api('prepaid.prepare', { subscription, mode: 'grant', kind: 'money', source: 'purchase',
    amount: '20', effective_date: day, expires_date: '2027-01-01', priority: 10, expiry_consent: true })
  const { fundingIntent: intent } = await h.api('prepaid.decide', finance, { request, decision: 'approved' })
  const issue = async (invoice, issue_date) => {
    await api('invoice.approve', { invoice, acknowledge: true })
    await api('invoice.finalise', { invoice, issue_date })
  }
  const { invoice } = await api('prepaid.purchase.prepare', { intent, issue_date: day })
  await issue(invoice, day)
  const { payment } = await api('payment.record', { customer, amount: '20', received_on: day, method: 'bank_transfer', reference: 'paper-1' })
  await api('payment.allocate', { payment, invoice, amount: '20' })
  await api('prepaid.funding.confirm', { intent, confirm: true })
  await h.advanceClock('2026-04-01T18:00:00Z')
  const native = { from: day, to: '2026-04-01', currency: 'USD', useNectarPrepaid: true }
  const funded = await read(native)
  assert.deepEqual([funded.unusedCredit.value, funded.earned.value, funded.paidJobs.value], ['20.00', null, null])
  await api('usage.submit', { events: ['2026-03-01T08:00:00Z', '2026-04-01T06:59:59Z'].map((occurred_at, i) =>
    ({ event_id: 'job-' + i, customer: 'paper', meter: 'render', quantity: '1', occurred_at })) })
  const run = await api('billrun.prepare', { period: '2026-03' })
  await issue((await api('runs/' + run.id)).invoices[0].id, native.to)
  const state = await api('prepaid/' + subscription)
  const earlier = await read({ ...native, to: '2026-03-31' })
  assert.deepEqual([earlier.earned.value, earlier.unusedCredit.value, earlier.afterFees.value], ['2.00', '18.00', null])
  const result = await read({ ...native, jobs: { ...jobs, paid: 2 }, cost,
    money: { source: 'bank-and-returns', currency: 'USD', status: 'actual', refunds: '0', cardFees: '0' } })
  assert.deepEqual([result.earningsBasis, result.earned.value, result.unusedCredit.value, result.remainder.value],
    ['nectar_prepaid', '4.00', '16.00', '3.99'])
  const separate = await read({ ...outside, from: day, to: native.to })
  assert.deepEqual([separate.afterFees.value, separate.unusedCredit.value], ['8.45', '80.00'])
  assert.equal((await read({ ...native, currency: 'EUR' })).unusedCredit.value, null)
  assert.deepEqual(await api('prepaid/' + subscription), state)
}
