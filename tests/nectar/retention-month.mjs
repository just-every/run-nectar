import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { accessToken, autonomousPolicy, heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { auditRows } from '../../src/modules/agent-door/conformance/audit-rows.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { schemaErrors } from '../../src/modules/agent-door/conformance/schema.mjs'
import { stripeHistoryCapture } from '../fixtures/stripe-history.mjs'
import { pairedAgent } from './billing-summary.mjs'
import { harnessOptions as persistent } from './delegated-reads.mjs'
import { file } from './harness.mjs'
import { retentionControls } from './retention-authority.mjs'
import { datedBillsLeftOut } from './retention-dated-bills.mjs'

const name = 'nectar.retention.month', scope = 'read.retention_month', period = '2026-03'
const args = { period }, base = process.env.NECTAR_RETENTION_BASE
const dates = { from: '2026-03-01T08:00:00Z', to: '2026-04-01T07:00:00Z', asOf: '2026-04-01T07:00:00Z' }
const report = month => 'reports/normalized-mrr?period=' + month
const facts = { kind: 'retention_month', measure: 1 }

export function harnessOptions() {
  return { ...persistent(), localTime: '2026-04-01T06:59:59Z' }
}

async function manager(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  const agent = await pairedAgent(h, owner), consent = randomUUID()
  const grant = { token: await accessToken(agent, { scope, consent }) }
  const list = async (options = grant) => (await agent.mcp('tools/list', {}, options)).result.tools
  const call = (input = args, options) => agent.tool(name, input, { ...grant, ...options })
  const [tool] = await list()
  assert.deepEqual((await list()).map(t => t.name), [name])
  assert.equal(tool.annotations.readOnlyHint, true)
  assert.equal(tool._meta['com.runeditrun/scope'], scope)
  assert.ok(agent.resourceScopes.includes(scope))
  const read = async (month = period, options) => {
    const answer = await call({ period: month }, options)
    assert.equal(errorCode(answer), null)
    const value = answer.result.structuredContent
    assert.deepEqual(schemaErrors(tool.outputSchema, value), [])
    assert.equal(value.period, month)
    assert.doesNotMatch(JSON.stringify(value), /@|private|synthetic|href|\/app\/|subscriptionId|customerId|sourceReference|[a-f0-9]{8}-[a-f0-9]{4}-/i)
    return value
  }
  const state = async () => {
    const tables = ['nc_privacy_generation', 'nc_items', 'nc_subscriptions', 'nc_invoices', 'nc_payments',
      'nc_company_number_reports', 'nc_report_deliveries', 'nc_webhook_deliveries', 'nc_notifications']
    const rows = await h.database.batch(tables.map(table => h.database.prepare('SELECT * FROM ' + table + ' ORDER BY rowid')))
    return { records: rows.map(row => row.results), runs: await api('runs'), proposals: await api('proposals'),
      notices: await api('notices'), tasks: await api('tasks'), audit: await api('audit'), mail: h.mails.length }
  }
  return { agent, api, consent, grant, list, call, tool, read, state, scope, args, base }
}

async function account(api, label, amount, currency = 'USD', pricing) {
  const { id: customer } = await api('customer.create', { external_id: label, name: 'Private ' + label, billing_email: label + '@example.test', currency })
  const { id: product } = await api('product.create', { code: label, name: 'Private service ' + label })
  const { id: price } = await api('price.create', { product, currency, ...(pricing ?? { kind: 'flat', unit_amount: amount }) })
  const start = async (start_date, options) => (await api('subscription.create', { customer, start_date, price: [price], ...options })).id
  return { customer, price, start }
}

async function book(api) {
  const a = await account(api, 'expand', '100')
  const b = await account(api, 'contract', '60')
  const c = await account(api, 'depart', '40')
  const d = await account(api, 'return', '30')
  const e = await account(api, 'convert', '40.02')
  const jan = '2026-01-01'
  await a.start(jan)
  await a.start('2026-03-01', { price: [c.price, c.price] })
  const discount = await api('amendment.propose', { subscription: await b.start(jan), kind: 'discount_percent',
    value: '50', effective_from: '2026-03-01', note: 'Private exception', clause: 'Half price' })
  await api('amendment.decide', { amendment: discount.amendment, decision: 'approved' })
  const change = async subscription => ({ subscription, revision: (await api('subscriptions/' + subscription)).revision, reason: 'Private terms' })
  await api('subscription.cancel', { ...await change(await c.start(jan)), mode: 'immediate', effective_date: '2026-03-31' })
  await api('subscription.pause', { ...await change(await d.start(jan)), effective_date: '2026-02-01', resume_date: '2026-03-01', access: 'suspend' })
  await e.start('2025-12-01', { trial_end: '2026-03-31' })
  return a
}

const amounts = ['openingCustomers', 'payingCustomers', 'openingMrrCents', 'newMrrCents', 'expansionMrrCents',
  'contractionMrrCents', 'churnMrrCents', 'reactivationMrrCents', 'closingMrrCents', 'arpaCents']
const rates = ['logoChurn', 'revenueChurn', 'netRetention', 'grossRetention']
async function reconcile({ api, read }, month, options) {
  const native = (await api(report(month))).saas.months.at(-1)
  const row = await read(month, options)
  assert.deepEqual([row.available, row.coverage, row.currency, row.timezone, native.period], [true, 'complete', 'USD', 'America/Los_Angeles', month])
  for (const field of [...amounts, ...rates]) assert.deepEqual(row[field], native[field], month + ' ' + field)
  assert.deepEqual(row.movementCustomers, Object.fromEntries(['new', 'expansion', 'contraction', 'churn', 'reactivation']
    .map(kind => [kind, native.movements.filter(m => m.kind === kind).length])))
  assert.equal(row.openingMrrCents + row.newMrrCents + row.expansionMrrCents + row.contractionMrrCents
    + row.churnMrrCents + row.reactivationMrrCents, row.closingMrrCents)
  return row
}

async function boundaries(h, { agent, grant, tool, call, list }, march) {
  assert.equal((await call(args, { token: null })).status, 401)
  assert.equal((await call(args, { token: await accessToken(agent, { scope, consent: '' }) })).status, 401)
  const old = agent.resourceScopes.filter(s => s !== scope).join(' ')
  for (const limited of ['read.reports', 'read.revenue_month', old]) {
    const options = { token: await accessToken(agent, { scope: limited }) }
    assert.ok(!(await list(options)).some(t => t.name === name))
    const refused = await call(args, options)
    assert.deepEqual([refused.status, errorCode(refused), refused.result], [403, 'insufficient_scope', undefined])
    assert.ok(refused.headers.get('www-authenticate').includes(scope))
  }
  for (const input of [{}, dates, { period: null }, { period: [period] }, { period: '2026-3' },
    { period: '2026-13' }, { period: '0000-01' }, { period: '9999-12' }, { period: '2026-03&plan=private' }]) {
    assert.equal(errorCode(await call(input)), 'invalid_arguments')
  }
  const extra = { period, customer: randomUUID(), segment: 'private', plan: 'private', entity: randomUUID(), approve: true }
  assert.ok(schemaErrors(tool.inputSchema, extra).length)
  const ignored = await call(extra)
  assert.deepEqual(ignored.result.structuredContent, march)
  const entry = (await auditRows(agent)).rows.find(row => row.id === ignored.decision.id)
  assert.deepEqual(entry.ignored_arguments, ['approve', 'customer', 'entity', 'plan', 'segment'])
  assert.deepEqual(entry.scopes, [scope])
  assert.deepEqual(entry.classes, [{ class: 'sensitive', facts }])
  assert.equal(entry.resource.kind, facts.kind)
  assert.match(entry.resource.id, /^[0-9a-f]{64}$/)
  await h.api(report(period), { bearer: grant.token }, undefined, 401)
  await h.api('billrun.prepare', { bearer: grant.token }, args, 401)
  for (const [tool, input, permission] of [
    ['nectar.revenue.month', args, 'read.revenue_month'],
    ['nectar.billing.summary', { ...dates, metric: 'paid_starts' }, 'read.reports'],
    ['nectar.billing.summary', { ...dates, metric: 'confirmed_collections' }, 'read.reports'],
    ['nectar.collections.detail', dates, 'read.collection_detail'],
  ]) {
    assert.equal((await agent.tool(tool, input, grant)).status, 403)
    const separate = await agent.tool(tool, input, { token: await accessToken(agent, { scope: permission }) })
    assert.equal(errorCode(separate), null)
    const value = separate.result.structuredContent
    if (tool === 'nectar.revenue.month') assert.equal(value.recognizedCents, 0)
    else {
      assert.equal(value.coverage, 'no_source')
      assert.equal(input.metric === 'paid_starts' ? value.numerator : value.amounts, null)
    }
  }
}

export async function retentionMonthFlow(h, owner) {
  const lab = await manager(h, owner)
  const { agent, api, call, list, read, state } = lab
  if (base) await h.restart(undefined, base)
  const a = await book(api)
  const before = await state()
  if (base) {
    assert.deepEqual(await list(), [])
    assert.equal(errorCode(await call()), 'tool_not_found')
    assert.equal((await api(report(period))).totalCents, 28002)
    await h.restart(undefined, 'dist/server')
  }
  assert.deepEqual(await read('2025-11'), { period: '2025-11', available: false, coverage: 'no_source', reason: 'no_contract_history' })
  const trial = await reconcile(lab, '2025-12')
  assert.deepEqual([trial.payingCustomers, trial.closingMrrCents, trial.arpaCents], [0, 0, null])
  const first = await reconcile(lab, '2026-01')
  assert.deepEqual([first.openingCustomers, first.payingCustomers, first.newMrrCents], [0, 4, 23000])
  for (const rate of rates) assert.deepEqual(first[rate], { numerator: 0, denominator: 0, value: null })
  const feb = await reconcile(lab, '2026-02')
  assert.deepEqual([feb.churnMrrCents, feb.closingMrrCents], [-3000, 20000])
  assert.deepEqual(await read(), { period, available: false, coverage: 'partial', reason: 'month_not_ended' })
  await agent.adopt(heldPolicy())
  const boundary = await call()
  await h.advanceClock(dates.to)
  const { approval } = (await agent.decideApproval(boundary)).body
  assert.deepEqual([approval.state, approval.code], ['refused', 'approval_evidence_changed'])
  await agent.adopt(autonomousPolicy())
  const march = await reconcile(lab, period)
  assert.deepEqual(amounts.map(field => march[field]), [3, 4, 20000, 4002, 8000, -3000, -4000, 3000, 28002, 7001])
  assert.deepEqual([march.logoChurn.numerator, march.logoChurn.denominator], [1, 3])
  assert.deepEqual([march.revenueChurn.numerator, march.revenueChurn.denominator], [7000, 20000])
  assert.deepEqual(march.movementCustomers, { new: 1, expansion: 1, contraction: 1, churn: 1, reactivation: 1 })
  assert.deepEqual(rates.map(field => march[field].value), [1 / 3, 0.35, 1.05, 0.65])
  await boundaries(h, lab, march)
  assert.deepEqual(await state(), before)
  await retentionControls(h, lab, a, march, reconcile)
  assert.deepEqual(agent.points.filter(point => !point.ok), [])
  console.log('Signed March normalized MRR, native parity and access passed', amounts.map(field => march[field]))
}

export async function retentionRefusalsFlow(h, owner) {
  const lab = await manager(h, owner), { agent, api, call, read, state } = lab
  const valid = await account(api, 'valid', '100')
  await valid.start('2025-12-01')
  await datedBillsLeftOut(h, lab)
  const tiered = await account(api, 'tiered', null, 'USD', { kind: 'seat', pricing_model: 'graduated',
    tiers: [{ up_to: '5', unit_amount: '8' }, { up_to: null, unit_amount: '6' }] })
  const tierSub = await tiered.start('2026-02-01', { quantity: ['6'] })
  const cad = await account(api, 'cad', '200', 'CAD')
  const cadSub = await cad.start('2026-01-01')
  const refusal = async (month, code, hidden, said) => {
    const snapshot = await state()
    const native = await api(report(month), undefined, 409)
    assert.equal(native.error, code)
    const denied = await call({ period: month })
    assert.deepEqual([errorCode(denied), denied.result.structuredContent], [code, undefined])
    if (said) {
      assert.match(JSON.stringify(denied.body), said)
      assert.match(JSON.stringify(denied.body), new RegExp(`next\\W+Tell the owner this reason.*detail\\.unsupported at /api/nectar/reports/normalized-mrr\\?period=${month}`))
      assert.deepEqual(native.detail.unsupported.map(row => row.subscription), hidden.slice(1, 2), 'a person with the report finds the subscription')
    }
    for (const value of [...hidden, 'private', 'synthetic', 'exclusions', 'customerId', 'closingMrrCents', '/app/']) {
      assert.ok(!JSON.stringify(denied.body).includes(value))
    }
    assert.equal(await h.database.prepare('SELECT 1 FROM agent_door_usage WHERE decision_id=?').bind(denied.decision.id).first(), null)
    assert.deepEqual(await state(), snapshot)
  }
  assert.equal((await read('2025-12')).closingMrrCents, 10000)
  await refusal('2026-01', 'normalized_instrument_unsupported', [cad.customer, cadSub, cad.price], /for 2026-01\. At its end 1 subscription bills in CAD, and the report adds only USD\./)
  const remove = await api('erasure.request', { customer: cad.customer })
  await api('erasure.verify', { request: remove.id, reason: 'Synthetic check', evidence: file('proof.txt', 'Synthetic', 'text/plain') })
  await api('erasure.approve', { request: remove.id, confirm: true })
  assert.equal((await read('2026-01')).closingMrrCents, 10000)
  await refusal('2026-02', 'normalized_instrument_unsupported', [tiered.customer, tierSub, tiered.price], /At its end 1 subscription has a seat price in tiers or blocks/)
  assert.equal((await api(report('2026-02') + '&plan=' + valid.price)).totalCents, 10000, 'one supported plan is answered alone')

  // Invoice history cannot fill a missing contract snapshot.
  const data = stripeHistoryCapture()
  data.subscription_events.data.shift()
  data.manifest.files.subscription_events.count--
  const files = Object.fromEntries(Object.entries(data).map(([key, value]) => [key, file(key + '.json', JSON.stringify(value), 'application/json')]))
  const preview = await api('import.preview', files)
  assert.deepEqual(preview.rejected, [])
  await api('import.apply', { ...files, fingerprint: preview.fingerprint })
  await refusal('2025-06', 'normalized_history_evidence_required', [data.subscriptions.data[0].id])
  assert.deepEqual(agent.points.filter(point => !point.ok), [])
  console.log('Retention refused mixed currency, tiered pricing and incomplete history without disclosing rows')
}
