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
  assert.equal(report.prepaidActivity, null)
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
  console.log('Job costs through signed MCP passed for outside and prepaid work, time-weighted limits, corrections, coverage, approval and Pause.')
}

async function nativeExample(h, api, read) {
  const email = 'finance@example.test'
  await api('access.give', { email, name: 'Fictional finance', role: 'finance' })
  const finance = await h.signIn(email, { requested: true })
  const { id: meter } = await api('meter.create', { code: 'render', name: 'Render', unit_label: 'jobs' })
  const { id: product } = await api('product.create', { code: 'studio', name: 'Studio' })
  const { id: price } = await api('price.create', { product, kind: 'unit', meter, unit_amount: '2', taxable: false })
  const day = '2026-03-01'
  const issue = async (invoice, issue_date) => {
    await api('invoice.approve', { invoice, acknowledge: true })
    await api('invoice.finalise', { invoice, issue_date })
  }
  async function fund(code, selectedPrice = price, start = day) {
    const { id: customer } = await api('customer.create', { external_id: code, name: code, billing_email: code + '@example.test' })
    const { id: subscription } = await api('subscription.create', { customer, start_date: start, price: [selectedPrice] })
    const { request } = await api('prepaid.prepare', { subscription, mode: 'grant', kind: 'money', source: 'purchase',
      amount: '20', effective_date: start, expires_date: '2027-01-01', priority: 10, expiry_consent: true })
    const { fundingIntent: intent } = await h.api('prepaid.decide', finance, { request, decision: 'approved' })
    const { invoice } = await api('prepaid.purchase.prepare', { intent, issue_date: start })
    await issue(invoice, start)
    const { payment } = await api('payment.record', { customer, amount: '20', received_on: start, method: 'bank_transfer', reference: code })
    await api('payment.allocate', { payment, invoice, amount: '20' })
    await api('prepaid.funding.confirm', { intent, confirm: true })
    return { customer, subscription }
  }
  const paper = await fund('paper'), cedar = await fund('cedar')
  const native = { from: day, to: '2026-04-01', currency: 'USD', useNectarPrepaid: true }
  const reading = { ...native, jobs: { ...jobs, paid: 14 }, cost,
    money: { source: 'bank-and-returns', currency: 'USD', status: 'actual', refunds: '0', cardFees: '0' } }
  const event = (event_id, customer, quantity, occurred_at) => ({ event_id, customer, meter: 'render', quantity, occurred_at })
  const pending = (report, draws, events, reason = 'unissued_usage') => {
    for (const key of ['earned', 'afterFees', 'remainder', 'unusedCredit']) {
      assert.deepEqual(report[key], { value: null, status: 'unknown', reason }, key)
    }
    assert.equal(report.prepaidActivity.recordedDraws.value, draws)
    assert.equal(report.prepaidActivity.unissuedUsageEvents, events)
    assert.equal(report.prepaidActivity.unbilledJobs.value, null)
  }
  await h.advanceClock('2026-03-16T18:00:00Z')
  const open = { ...reading, to: '2026-03-16', jobs: { ...jobs, paid: 13 } }
  const funded = await read({ ...native, to: open.to })
  assert.deepEqual([funded.unusedCredit.value, funded.earned.reason, funded.paidJobs.value], ['40.00', 'no_recorded_drawdown', null])
  const middle = '2026-03-15T07:00:00Z'
  await api('usage.submit', { events: [event('first', 'paper', '1', '2026-03-01T08:00:00Z'), event('batch', 'cedar', '12', middle)] })
  const running = await read(open)
  pending(running, '0.00', 2)
  assert.deepEqual([running.paidJobs.value, running.totalCost.value, running.cost.checkedAt], [13, '0.0375', cost.checkedAt])

  await h.advanceClock('2026-04-01T18:00:00Z')
  await api('usage.submit', { events: [event('last', 'paper', '1', '2026-04-01T06:59:59Z')] })
  const run = await api('billrun.prepare', { period: '2026-03' })
  const { invoices } = await api('runs/' + run.id)
  const bill = account => invoices.find(row => row.customer_id === account.customer).id
  await issue(bill(paper), native.to)
  const state = await api('prepaid/' + paper.subscription)
  const prices = (await api('catalog')).prices
  const partial = await read(reading)
  pending(partial, '4.00', 1)
  assert.deepEqual([partial.totalCost.value, partial.freeCost.value, partial.paidJobs.value], ['0.04', '0.005', 14])
  const before = await read({ ...native, to: '2026-03-15' })
  assert.deepEqual([before.earned.value, before.unusedCredit.value, before.afterFees.value], ['2.00', '38.00', null])
  const later = await read({ ...reading, from: '2026-03-16', jobs: { ...jobs, paid: 1, free: 0 } })
  assert.deepEqual([later.earned.value, later.remainder.value, later.unusedCredit.reason], ['2.00', '1.9975', 'unissued_usage'])
  assert.deepEqual([later.prepaidActivity.unissuedUsageEvents, later.prepaidActivity.earlierUnissuedUsageEvents], [0, 1])
  const separate = await read({ ...outside, from: day, to: native.to })
  assert.deepEqual([separate.afterFees.value, separate.unusedCredit.value], ['8.45', '80.00'])
  assert.equal((await read({ ...native, currency: 'EUR' })).unusedCredit.reason, 'no_purchased_credit_ledger')
  assert.deepEqual(await api('prepaid/' + paper.subscription), state)
  assert.deepEqual((await api('catalog')).prices, prices)

  // Twelve units at two dollars exceed the second customer's twenty dollars of credit.
  await issue(bill(cedar), native.to)
  const mixed = await read(reading)
  assert.deepEqual([mixed.prepaidActivity.recordedDraws.value, mixed.unusedCredit.value], ['24.00', '16.00'])
  for (const key of ['earned', 'afterFees', 'remainder']) assert.equal(mixed[key].reason, 'uncovered_usage')

  // The approved replacement removes that excess and restores credit on the original service day.
  await api('usage.submit', { events: [event('corrected', 'cedar', '2', middle)] })
  const correction = await api('usage.correction.prepare', { subscription: cedar.subscription, from_period: '2026-03',
    through_period: '2026-03', void_event_ids: ['batch'], add_event_ids: ['corrected'],
    reason: 'Duplicate work', explanation: 'The product log confirms two jobs in this batch.' })
  pending(await read(reading), '24.00', 1)
  await h.api('usage.correction.decide', finance, { correction: correction.id, decision: 'approved' })
  const revised = await read({ ...reading, jobs: { ...jobs, source: 'render-log.v2' } })
  assert.deepEqual([revised.earningsBasis, revised.earned.value, revised.unusedCredit.value, revised.remainder.value],
    ['nectar_prepaid', '8.00', '32.00', '7.985'])
  assert.equal(revised.prepaidActivity.unissuedUsageEvents, 0)
  const rechecked = { ...cost, checkedAt: '2026-04-01T17:00:00Z' }
  assert.equal((await read({ ...outside, cost: rechecked })).cost.stale, true)

  // A time-weighted price rules out prepaid totals, even across issued bills.
  const timed = (report, draws) => pending(report, draws, 0, 'time_weighted_meter')
  const { id: level } = await api('meter.create', { code: 'gpus', name: 'GPUs held', unit_label: 'GPUs' })
  const { request } = await api('meter.prepare', { code: 'gpu-hours', name: 'GPU hours', unit_label: 'hours',
    source_meter: level, definition: { aggregation: 'time_weighted', time_unit: 'hour' } })
  for (const period of ['2026-01', '2026-02', '2026-03']) await api('meter.preview', { request, customer: paper.customer, period })
  const hours = await api('meter.activate', { request })
  const compute = await api('product.create', { code: 'compute', name: 'Compute' })
  const hourly = await api('price.create', { product: compute.id, kind: 'unit', meter: hours.id, unit_amount: '0.01', taxable: false })
  const stone = await fund('stone', hourly.id, '2026-04-01')
  await h.advanceClock('2026-05-01T18:00:00Z')
  await api('usage.submit', { events: [{ ...event('holding', 'stone', '1', '2026-04-10T07:00:00Z'), meter: 'gpus' }] })
  const april = { ...reading, from: '2026-04-16', to: '2026-05-01', jobs: { ...jobs, paid: 1, free: 0 } }
  const openTime = await read(april)
  timed(openTime, '0.00')
  assert.equal(openTime.prepaidActivity.earlierUnissuedUsageEvents, 1)
  const aprilRun = await api('billrun.prepare', { period: '2026-04' })
  const aprilBills = (await api('runs/' + aprilRun.id)).invoices
  await issue(aprilBills.find(row => row.customer_id === stone.customer).id, april.to)
  timed(await read(april), '3.60')

  await h.advanceClock('2026-06-01T18:00:00Z')
  await api('usage.submit', { events: [event('two', 'paper', '2', '2026-05-05T10:00:00Z')] })
  const may = { ...april, from: april.to, to: '2026-06-01', jobs: { ...jobs, paid: 3, free: 0 } }
  const mayRun = await api('billrun.prepare', { period: '2026-05' })
  const mayBills = (await api('runs/' + mayRun.id)).invoices
  await issue(mayBills.find(row => row.customer_id === paper.customer).id, may.to)
  const stillOpen = await read(may)
  timed(stillOpen, '4.00')
  assert.equal(stillOpen.prepaidActivity.earlierUnissuedUsageEvents, 0)
  await issue(mayBills.find(row => row.customer_id === stone.customer).id, may.to)
  timed(await read(may), '11.44')
  const reconciled = await read({ ...outside, from: may.from, to: may.to })
  assert.deepEqual([reconciled.afterFees.value, reconciled.unusedCredit.value, reconciled.remainder.value], ['8.45', '80.00', '8.435'])

  // Both bills are issued. An April release reported in June removes May's entire GPU charge.
  await api('usage.submit', { events: [{ ...event('released', 'stone', '0', '2026-04-30T07:00:00Z'), meter: 'gpus' }] })
  const waiting = await read(may)
  timed(waiting, '11.44')
  assert.equal(waiting.prepaidActivity.earlierUnissuedUsageEvents, 1)
  const release = await api('usage.correction.prepare', { subscription: stone.subscription, from_period: '2026-04',
    through_period: '2026-05', void_event_ids: [], add_event_ids: ['released'],
    reason: 'Late reading', explanation: 'The scheduler recorded the release on April 30.' })
  timed(await read(may), '11.44')
  await h.api('usage.correction.decide', finance, { correction: release.id, decision: 'approved' })
  timed(await read(may), '4.00')

  // Once the timed price ends, only the closing balance still depends on it.
  const { revision } = await api('subscriptions/' + stone.subscription)
  await api('subscription.cancel', { subscription: stone.subscription, revision, mode: 'immediate', effective_date: may.to, reason: 'Ended compute' })
  await h.advanceClock('2026-07-01T18:00:00Z')
  await api('usage.submit', { events: [event('june', 'paper', '1', '2026-06-03T10:00:00Z')] })
  const june = { ...april, from: may.to, to: '2026-07-01' }
  const juneRun = await api('billrun.prepare', { period: '2026-06' })
  const juneBills = (await api('runs/' + juneRun.id)).invoices
  await issue(juneBills.find(row => row.customer_id === paper.customer).id, june.to)
  const juneReport = await read(june)
  assert.deepEqual([juneReport.earned.value, juneReport.afterFees.value, juneReport.remainder.value], ['2.00', '2.00', '1.9975'])
  assert.deepEqual(juneReport.unusedCredit, { value: null, status: 'unknown', reason: 'time_weighted_meter' })
}
