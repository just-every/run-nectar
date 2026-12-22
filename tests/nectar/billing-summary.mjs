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
import { netRecoveries } from '../../src/nectar/billing-metrics.ts'
import { paymentLinksEdge } from './payment-links.mjs'
import { totp } from './mfa.mjs'

const name = 'nectar.billing.summary'
const period = { from: '2026-09-01T00:00:00Z', to: '2026-10-01T00:00:00Z', asOf: '2026-10-15T00:00:00Z' }

let edge
export function harnessOptions() {
  edge = paymentLinksEdge()
  const persistence = mkdtempSync(join(tmpdir(), 'nectar-summary-'))
  process.once('exit', () => rmSync(persistence, { recursive: true, force: true }))
  return { persistence, localTime: '2026-08-31T12:00:00Z', stripeFetch: edge.fetch, stripeSecret: 'synthetic-nectar-1' }
}

// Pair this disposable installation through the ordinary signed Business doors.
export async function pairedAgent(h, owner) {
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
  agent.resourceScopes = (await (await h.raw('/.well-known/oauth-protected-resource/mcp')).json()).scopes_supported
  return agent
}

export async function summaryAgent(h, owner) {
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
    assert.equal(result.available, result.coverage === 'complete')
    return result
  }
  return { agent, read }
}

export async function billingSummaryFlow(h, owner) {
  const { agent, read } = await summaryAgent(h, owner)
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
  // A read still answers, and its structured result says which arguments were left out.
  const { _notice, ...answered } = await read(args.metric, { ...period, coverage: 'complete', adjustments: [], provider: 'stripe' })
  assert.deepEqual(answered, partial)
  assert.match(_notice, /does not take adjustments, coverage, provider\..*The tool takes metric, from, to, asOf\./)
  assert.deepEqual(partial.amounts, [{ currency: 'USD', recoveredCents: 10000, deductedCents: null, netCents: null }])
  assert.equal((await read(args.metric, earlier)).amounts, null, 'recovery exactly at to is excluded')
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
  await sourcedJoins(h, owner, read, price)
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
}

// Which visit source led to a paid join: a join link carries the source (utm_*), the payment link keeps it on the
// join, and the summary counts joins and first paid starts by it. Only the Stripe network edge is faked.
async function sourcedJoins(h, owner, read, price) {
  const api = (action, body, status) => h.api(action, owner, body, status)
  const codes = result => result.reasons.map(reason => reason.code)
  const window = (from, to) => ({ from: `${from}T00:00:00Z`, to: `${to}T00:00:00Z`, asOf: period.asOf })
    const none = await read('paid_conversion')
  assert.deepEqual([none.coverage, none.numerator, none.bySource, codes(none)], ['no_source', null, null, ['no_join_links']])
  // The first invoice is dated 1 April; the account created through the API first paid on 31 August.
  const before = await read('paid_starts', window('2026-02-01', '2026-03-01'))
  assert.deepEqual([before.coverage, before.numerator, codes(before)], ['no_source', null, ['billing_not_started']])
  const opening = await read('paid_starts', window('2026-03-15', '2026-04-15'))
  assert.deepEqual([opening.coverage, opening.numerator, codes(opening)], ['partial', 0, ['billing_started']])
  const other = await read('paid_starts', window('2026-08-01', '2026-09-01'))
  assert.deepEqual([other.coverage, other.numerator, other.reasons], ['complete', 1, []])
  assert.deepEqual(other.bySource, [{ source: null, medium: null, campaign: null, via: 'other', numerator: 1, denominator: null }])

  const joinedAt = Date.parse('2026-09-02T09:00:00Z')
  await h.advanceClock(new Date(joinedAt).toISOString())
  const factor = await api('mfa.totp.start', {})
  await api('mfa.totp.confirm', { factor: factor.factor, code: totp(factor.secret, joinedAt) })
  const team = await api('payment_link.create', { name: 'Team plan', price: [price], quantity: ['1'], trial_days: 0, months: 1, auto_renew: true,
    notice_days: 7, uplift_percent: '0', confirm: true, confirm_single: true })
  const workshop = await api('payment_link.create', { name: 'Workshop', kind: 'one_time', amount: '40', description: 'Workshop seat', taxable: false, confirm: true })
  const visitor = 'private-visitor-must-never-appear'
  const query = '&utm_source=newsletter&utm_medium=email&utm_campaign=spring&visitor=' + visitor
  const page = await h.page(`/pay-links/${workshop.id}?language=en${query}`)
  for (const [field, value] of [['utm_source', 'newsletter'], ['utm_medium', 'email'], ['utm_campaign', 'spring']]) {
    assert.equal((page.match(new RegExp(`name="${field}" value="${value}"`, 'g')) ?? []).length, 2, `the join page carries ${field} forward`)
  }
  assert.equal(page.includes(visitor), false, 'nothing else from the link is kept')
  const join = async (link, email, carried, operation) => {
    const offer = await (await h.raw(`/pay-links/${link.id}?language=en`, { headers: { accept: 'application/json' } })).json()
    const started = await h.raw(`/pay-links/${link.id}/start`, { body: { name: 'Synthetic join', billing_email: email, address: '1 Synthetic Way', language: 'en',
      offer_hash: offer.offerHash, attempt_token: offer.attemptToken, confirm: true, ...carried } })
    assert.equal(started.status, 201, await started.clone().text())
    const attempt = await started.json(), cookie = started.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
    edge.complete(attempt.id)
    const charge = edge.sessions.get(attempt.id).charge
    if (charge) charge.created = joinedAt / 1000
    const done = await h.raw(`/pay-links/attempts/${attempt.id}/${operation}`, { cookie, body: { confirm: true } })
    const result = await done.json()
    assert.equal(result.status, 'complete', JSON.stringify(result))
    return result
  }
  await join(workshop, 'join-a@example.test', { utm_source: 'newsletter', utm_medium: 'email', utm_campaign: 'spring' }, 'reconcile')
  const google = await join(team, 'join-b@example.test', { utm_source: 'Google' }, 'finish')
  await join(team, 'join-c@example.test', {}, 'finish')

  const newsletter = { source: 'newsletter', medium: 'email', campaign: 'spring', via: 'join_link' }
  const searched = { source: 'Google', medium: null, campaign: null, via: 'join_link' }
  const unsourced = { source: null, medium: null, campaign: null, via: 'join_link' }
  // A paid at the join; B's first invoice (billed in arrears) is paid on 5 October; C never pays.
  await h.advanceClock('2026-10-03T09:00:00Z')
  const run = await api('billrun.prepare', { period: '2026-10' })
  const invoice = (await api(`runs/${run.id}`)).invoices.find(row => row.customer_id === google.customer)
  assert.ok(invoice, JSON.stringify(run.summary))
  await api('invoice.approve', { invoice: invoice.id, acknowledge: true })
  await api('invoice.finalise', { invoice: invoice.id, issue_date: '2026-10-03' })
  await h.advanceClock('2026-10-05T10:00:00Z')
  const owed = ((await api(`invoices/${invoice.id}`)).total_cents / 100).toFixed(2)
  const payment = await api('payment.record', { customer: google.customer, amount: owed, received_on: '2026-10-05', method: 'bank_transfer', reference: 'join-b-first' })
  await api('payment.allocate', { invoice: invoice.id, payment: payment.payment, amount: owed })

  const september = await read('paid_starts')
  assert.deepEqual([september.coverage, september.numerator, september.reasons], ['complete', 1, []])
  assert.deepEqual(september.bySource, [{ ...newsletter, numerator: 1, denominator: null }])
  const october = await read('paid_starts', window('2026-10-01', '2026-10-15'))
  assert.deepEqual([october.coverage, october.numerator, october.bySource], ['complete', 1, [{ ...searched, numerator: 1, denominator: null }]],
    'a September join that first paid in October counts in October under its join source')
  // The same accounts' money, beside the account that joined no link and paid 100.00 on 1 September.
  const money = await read('confirmed_collections', window('2026-09-01', '2026-10-15'))
  const earned = (label, grossCents) => ({ ...label, currency: 'USD', grossCents, refundedCents: 0, netCents: grossCents })
  assert.deepEqual(money.bySource, [earned({ ...unsourced, via: 'other' }, 10000), earned(searched, invoice.total_cents), earned(newsletter, 4000)])
  assert.deepEqual([money.coverage, money.bySourceComplete, money.bySourceRest], ['complete', true, []])
  assert.equal(money.amounts[0].netCents, money.bySource.reduce((sum, row) => sum + row.netCents, 0))
  const joins = await read('paid_conversion')
  assert.deepEqual([joins.coverage, joins.numerator, joins.denominator, codes(joins)], ['partial', 2, 3, ['join_links_started']])
  assert.deepEqual(joins.bySource, [{ ...searched, numerator: 1, denominator: 1 }, { ...newsletter, numerator: 1, denominator: 1 }, { ...unsourced, numerator: 0, denominator: 1 }])
  assert.doesNotMatch(JSON.stringify(joins), /example\.test|join-b-first|Synthetic join/)
  // As of 1 October, B had joined but not yet paid.
  const early = await read('paid_conversion', { ...period, asOf: period.to })
  assert.deepEqual([early.numerator, early.denominator], [1, 3])
  const quiet = await read('paid_starts', { ...window('2026-10-15', '2026-11-01'), asOf: '2026-11-01T00:00:00Z' })
  assert.deepEqual([quiet.coverage, quiet.numerator, quiet.bySource], ['complete', 0, []], 'a window with no first payment is a real zero')

  await h.database.prepare('ALTER TABLE nc_payment_link_attempts RENAME TO unavailable_attempts').run()
  try {
    const failed = await read('paid_conversion')
    assert.deepEqual([failed.coverage, failed.numerator, failed.bySource], ['read_failure', null, null])
    const cash = await read('confirmed_collections')
    assert.deepEqual([cash.coverage, cash.amounts, cash.bySource], ['read_failure', null, null])
  } finally {
    await h.database.prepare('ALTER TABLE unavailable_attempts RENAME TO nc_payment_link_attempts').run()
  }
  assert.deepEqual(await read('paid_conversion'), joins)
}
