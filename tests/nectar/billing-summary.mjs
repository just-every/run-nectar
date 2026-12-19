import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import surface from '../../agent-surface.json' with { type: 'json' }
import { createProtocol, errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { listedDoor } from '../../src/modules/agent-door/conformance/discovery.mjs'
import { schemaErrors } from '../../src/modules/agent-door/conformance/schema.mjs'
import { auditRows } from '../../src/modules/agent-door/conformance/audit-rows.mjs'
import { accessToken, autonomousPolicy, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { netRecoveries, paidAccounts } from '../../src/nectar/billing-metrics.ts'

const name = 'nectar.billing.summary'
const period = { from: '2026-09-01T00:00:00Z', to: '2026-10-01T00:00:00Z', asOf: '2026-10-15T00:00:00Z' }

export function harnessOptions() {
  const persistence = mkdtempSync(join(tmpdir(), 'nectar-summary-'))
  process.once('exit', () => rmSync(persistence, { recursive: true, force: true }))
  return { persistence, localTime: '2026-08-31T12:00:00Z' }
}

// Pair this disposable installation through the ordinary signed Business doors.
async function pairedAgent(h, owner) {
  const issuer = 'https://business.example.test', installationId = randomUUID(), kid = randomUUID()
  const { privateKey, publicKey } = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const { kty, crv, x, y } = await crypto.subtle.exportKey('jwk', publicKey)
  await h.setBindings({
    RER_OWNER_CLAIM_ISSUER: issuer, RER_OWNER_CLAIM_INSTALLATION_ID: installationId,
    RER_OWNER_CLAIM_PUBLIC_KEYS: JSON.stringify({ [kid]: { kty, crv, x, y, kid, alg: 'ES256', use: 'sig' } }),
  })
  const person = { email: h.vars.OWNER_EMAIL, sub: randomUUID(), cookie: owner }
  const business = 'synthetic', iat = seconds()
  const settings = await signJws(privateKey, kid, 'rer-business-settings+jwt', {
    v: 1, iss: issuer, aud: h.origin, sub: installationId, business, email: person.email, owner_id: person.sub,
    jti: randomUUID(), iat, exp: iat + 300, rev: 1, values: {}, logo: null, team: null,
  })
  assert.equal((await h.raw('/api/rer/business-settings', { body: { settings } })).status, 200)
  const agent = createProtocol({ fetch, origin: h.origin, surface, signer: { issuer, installationId, kid, privateKey },
    person, business, consent: randomUUID(), points: [], agentId: randomUUID(), seq: 0, revision: 0 })
  await agent.adopt(autonomousPolicy())
  return agent
}

export async function billingSummaryFlow(h, owner) {
  const agent = await pairedAgent(h, owner)
  await listedDoor(agent)
  assert.deepEqual(agent.points.filter(point => !point.ok), [])
  const tool = agent.listed.get(name)
  assert.equal(tool.annotations.readOnlyHint, true)
  assert.equal(tool._meta['com.runeditrun/scope'], 'read.reports')
  const read = async (metric, dates = period) => {
    const response = await agent.tool(name, { metric, ...dates }, { token: await accessToken(agent, { scope: 'read.reports' }) })
    assert.equal(errorCode(response), null)
    const result = response.result.structuredContent
    assert.deepEqual(schemaErrors(tool.outputSchema, result), [])
    assert.deepEqual([result.metric, result.from, result.to, result.asOf], [metric, dates.from, dates.to, dates.asOf])
    assert.ok(result.source && result.definition && result.needs)
    assert.equal(result.available, false)
    return result
  }
  const args = { metric: 'net_recoveries', ...period }
  const empty = await read(args.metric)
  assert.equal(empty.coverage, 'partial')
  assert.deepEqual(empty.deniedSources, ['stripe'])
  assert.equal(empty.amounts, null)
  for (const changes of [{ metric: 'collections' }, { from: period.to }, { asOf: period.from },
    { from: '2026-02-30T00:00:00Z' }, { from: '2026-09-01T00:00:00-07:00' }]) {
    assert.equal(errorCode(await agent.tool(name, { ...args, ...changes })), 'invalid_arguments')
  }

  const api = (action, body) => h.api(action, owner, body)
  const customer = (await api('customer.create', { external_id: 'summary', name: 'Test account', billing_email: 'test@example.test' })).id
  const product = (await api('product.create', { code: 'summary', name: 'Test plan' })).id
  const price = (await api('price.create', { product, kind: 'flat', unit_amount: '150.00', taxable: false })).id
  await api('subscription.create', { customer, start_date: '2026-03-01', anchor_day: '1', price: [price] })
  const run = await api('billrun.prepare', { period: '2026-03' })
  const invoice = (await api(`runs/${run.id}`)).invoices[0].id
  await api('invoice.approve', { invoice, acknowledge: true })
  await api('invoice.finalise', { invoice, issue_date: '2026-04-01' })
  const payment = { customer, amount: '50.00', received_on: '2026-08-31', method: 'bank_transfer', reference: 'test-receipt' }
  const receipt = await api('payment.record', payment)
  await h.api('payment.record', owner, payment, 409)
  await api('payment.allocate', { invoice, payment: receipt.payment, amount: '50.00' })
  const earlier = { ...period, from: '2026-08-01T00:00:00Z', to: period.from }
  assert.equal((await read(args.metric, earlier)).amounts, null, 'ordinary collections cannot recover a failure')
  const loss = await api('writeoff.issue', { invoice, amount: '100.00', reason: 'Uncollectable' })
  await h.advanceClock(period.from)
  const recovered = { ...payment, amount: '100.00', received_on: '2026-09-01', reference: 'test-recovery' }
  const cash = await api('payment.record', recovered)
  await h.api('payment.record', owner, recovered, 409)
  await api('writeoff.recover', { write_off: loss.writeOff, payment: cash.payment, amount: '100.00' })

  const partial = await read(args.metric)
  const decision = agent.calls.at(-1).decision.id
  assert.equal(partial.coverage, 'partial')
  assert.deepEqual(partial.deniedSources, ['stripe'])
  assert.doesNotMatch(JSON.stringify(partial), /test-recovery|test-receipt|example.test/)
  assert.deepEqual(await read(args.metric, { ...period, coverage: 'complete', adjustments: [], provider: 'stripe' }), partial)
  assert.deepEqual(partial.amounts, [{ currency: 'USD', recoveredCents: 10000, deductedCents: null, netCents: null }])
  assert.equal((await read(args.metric, earlier)).amounts, null, 'recovery exactly at to is excluded')
  for (const metric of ['paid_starts', 'paid_conversion']) {
    const result = await read(metric)
    assert.deepEqual([result.coverage, result.numerator, result.denominator], ['no_source', null, null])
  }
  const setup = { token: await accessToken(agent, { scope: 'setup:read' }) }
  assert.equal(errorCode(await agent.tool('nectar.setup.status', {}, setup)), null)
  const forbidden = await agent.tool(name, args, setup)
  assert.equal(forbidden.status, 403)
  assert.equal(errorCode(forbidden), 'insufficient_scope')
  assert.doesNotMatch(JSON.stringify(forbidden.body), /10000|amounts|numerator|denominator/)
  assert.equal((await agent.tool(name, args, { token: null })).status, 401)

  await h.restart()
  const audit = (await auditRows(agent)).rows.find(row => row.id === decision)
  assert.equal(audit.tool, name)
  assert.equal(audit.outcome, 'done')
  assert.deepEqual(await read(args.metric), partial, 'reopening the same D1 preserves the evidence')
  // Exercise a storage outage without adding, deleting or fabricating billing facts.
  await h.database.prepare('ALTER TABLE nc_write_off_recoveries RENAME TO unavailable_recoveries').run()
  try {
    const failed = await read(args.metric)
    assert.deepEqual([failed.coverage, failed.amounts], ['read_failure', null])
    assert.doesNotMatch(JSON.stringify(failed), /D1_ERROR|nc_write_off|test-receipt/)
  } finally {
    await h.database.prepare('ALTER TABLE unavailable_recoveries RENAME TO nc_write_off_recoveries').run()
  }
  assert.deepEqual(await read(args.metric), partial)
  completeEvidenceExamples()
  console.log('Billing summary passed through MCP and after restart. Covered arithmetic uses synthetic facts only.')
}

// Arithmetic for evidence the installation lacks. These inputs never go on the wire.
function completeEvidenceExamples() {
  const window = { from: 10, to: 20, asOf: 30 }
  const recovered = { allocation: 'a', failedAt: 2, recoveredAt: 10, currency: 'USD', cents: 10000 }
  const reversal = { id: 'r', allocation: 'a', at: 30, kind: 'reversal', cents: 2000 }
  const evidence = {
    coverage: 'complete',
    recoveries: [recovered, recovered, { ...recovered, allocation: 'before', recoveredAt: 9 },
      { ...recovered, allocation: 'end', recoveredAt: 20 }, { ...recovered, allocation: 'ordinary', failedAt: null },
      { ...recovered, allocation: 'b', currency: 'EUR' }],
    adjustments: [reversal, reversal, { ...reversal, id: 'late', at: 31 }, { ...reversal, id: 'open', kind: 'dispute_open' }, { ...reversal, id: 'other', allocation: 'end' },
      { ...reversal, id: 'refund', allocation: 'b', kind: 'refund' }, { ...reversal, id: 'lost', allocation: 'b', kind: 'dispute_lost' }],
  }
  assert.deepEqual(netRecoveries(window, evidence).amounts, [
    { currency: 'EUR', recoveredCents: 10000, deductedCents: 4000, netCents: 6000 },
    { currency: 'USD', recoveredCents: 10000, deductedCents: 2000, netCents: 8000 },
  ])
  assert.deepEqual(netRecoveries(window, { ...evidence, recoveries: [] }), { coverage: 'complete', amounts: [] })

  const purchase = (account, settledAt, cents = 100, trial = false) => ({ account, settledAt, cents, trial })
  const history = { sinceInception: true, through: 30, purchases: [
    purchase('a', 10), purchase('a', 10), purchase('a', 12), purchase('b', 15), purchase('b', 9),
    purchase('c', 20), purchase('d', 30), purchase('e', 31), purchase('f', 11, 0), purchase('f', 13, 100, true), purchase('f', null),
  ] }
  const signup = (account, at, eligible = true) => ({ account, at, eligible })
  const cohort = { linkageAuthorized: true, from: 10, to: 20, signups: [
    signup('a', 10), signup('a', 10), signup('b', 10), signup('c', 20), signup('d', 19),
    signup('e', 11), signup('f', 10, false), signup('g', 9),
  ] }
  const starts = source => paidAccounts('paid_starts', window, source)
  const conversion = (source, members) => paidAccounts('paid_conversion', window, source, members)
  assert.deepEqual(starts(history), { coverage: 'complete', numerator: 1, denominator: null })
  assert.equal(starts({ ...history, purchases: [] }).numerator, 0)
  assert.equal(starts({ ...history, sinceInception: false }).numerator, null)
  assert.equal(starts({ ...history, through: 19 }).coverage, 'partial')
  assert.deepEqual(conversion(history, cohort), { coverage: 'complete', numerator: 2, denominator: 4 })
  assert.deepEqual(conversion(history, { ...cohort, signups: [] }), { coverage: 'complete', numerator: 0, denominator: 0 })
  assert.equal(conversion(history, { ...cohort, linkageAuthorized: false }).coverage, 'denied')
  assert.equal(conversion(history, { ...cohort, from: 11 }).coverage, 'partial')
  assert.equal(conversion({ ...history, through: 29 }, cohort).coverage, 'partial')
  assert.equal(conversion(history, undefined).denominator, null)
}
