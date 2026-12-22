import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { accessToken, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { summaryAgent } from './billing-summary.mjs'
import { prepaidRefundEdge } from './prepaid-refunds.mjs'
import { deliverProcessorEvent, webhookSecret } from './processor-events.mjs'

export const businessTimezone = 'UTC'
const from = '2026-10-21T00:00:00Z', midnight = '2026-10-22T00:00:00Z', to = '2026-10-23T00:00:00Z'
const period = { from, to, asOf: to }
const metric = 'confirmed_collections'
let edge, second, event, receiver
export function harnessOptions() {
  const persistence = mkdtempSync(join(tmpdir(), 'nectar-collections-'))
  process.once('exit', () => rmSync(persistence, { recursive: true, force: true }))
  edge = prepaidRefundEdge()
  second = prepaidRefundEdge()
  return {
    persistence, localTime: '2026-10-21T23:57:00Z', stripeSecret: 'synthetic-nectar-1', stripeWebhookSecret: webhookSecret,
    stripeFetch: request => {
      const processor = request.headers.get('authorization') === 'Bearer synthetic-nectar-2' ? second : edge
      if (new URL(request.url).pathname === '/v1/events/' + event?.id) return Response.json(event)
      return processor.fetch(request)
    },
    relayFetch: async request => {
      assert.equal(request.headers.get('content-type'), 'application/json')
      return fetch(receiver + new URL(request.url).pathname, { method: request.method, body: await request.arrayBuffer() })
    },
  }
}

// Match the Business contract at a loopback HTTP boundary. Compare raw bytes
// so any change to order, date, amount or optional fields conflicts.
export async function withReceiver(run) {
  const attempts = [], effects = new Map()
  const committed = new Map()
  let lose = false
  const server = createServer(async (request, response) => {
    if (request.url !== '/api/managed-mail/events' || request.method !== 'POST') return response.writeHead(404).end()
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = Buffer.concat(chunks), fact = JSON.parse(body)
    const prior = committed.get(fact.idempotency_key)
    const result = !prior ? 201 : prior.equals(body) ? 200 : 409
    if (!prior) {
      committed.set(fact.idempotency_key, body)
      effects.set(fact.idempotency_key, fact)
    }
    const status = lose ? 503 : result
    lose = false
    attempts.push({ body, status, result })
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(
      status === 409 ? { code: 'idempotency_conflict' } : { status: status === 200 ? 'duplicate' : status === 201 ? 'recorded' : 'unavailable' }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  receiver = 'http://127.0.0.1:' + server.address().port
  try {
    const post = body => fetch(receiver + '/api/managed-mail/events', { method: 'POST', body })
    await run({ attempts, effects, post, loseNext: () => { lose = true } })
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
}

export async function confirmedCollectionsFlow(h, owner) {
  await withReceiver(relay => reconcile(h, owner, relay))
}

async function reconcile(h, owner, { attempts, effects, post, loseNext }) {
  const { agent, read } = await summaryAgent(h, owner)
  const bothReads = { token: await accessToken(agent, { scope: 'read.reports read.customers read.subscriptions read.invoices read.payments' }) }
  const lastCharge = async customer => {
    const response = await agent.tool('nectar.customer.billing', { customer }, bothReads)
    assert.equal(errorCode(response), null)
    if (customer === card.customer) {
      const external = await agent.tool('nectar.customer.billing', { external_id: 'card' }, bothReads)
      assert.equal(errorCode(external), null)
      assert.deepEqual(external.result.structuredContent, response.result.structuredContent)
    }
    return response.result.structuredContent.lastCharge
  }
  const absent = await read(metric, period)
  assert.deepEqual([absent.coverage, absent.amounts], ['no_source', null])
  const api = (path, body) => h.api(path, owner, body)
  const tick = async () => {
    const response = await h.raw('/cdn-cgi/local/scheduled?time=' + Date.parse(h.vars.NECTAR_LOCAL_TIME) + '&cron=' + encodeURIComponent('* * * * *'))
    assert.equal(response.status, 200, await response.text())
  }
  await h.setBindings({ MAIL_PROVIDER: 'rer', MAIL_RELAY_URL: 'https://relay.example.test/api/managed-mail/send' })
  await tick()
  const issue = async (name, amount, currency = 'USD') => {
    const date = '2026-10-20'
    const customer = (await api('customer.create', { external_id: name, name, billing_email: name + '@example.test', currency })).id
    const { charge } = await api('charge.add', { customer, amount, description: 'Synthetic service', effective_date: date, taxable: false })
    const { id: invoice } = await api('invoice.manual', { customer, charges: [charge], service_date: date })
    await api('invoice.approve', { invoice, acknowledge: true })
    await api('invoice.finalise', { invoice, issue_date: date })
    return { customer, invoice }
  }
  const pay = async ({ customer, invoice }, amount, reference, write_off) => {
    const { payment } = await api('payment.record', { customer, amount, received_on: h.vars.NECTAR_LOCAL_TIME.slice(0, 10), method: 'bank_transfer', reference })
    if (write_off) await api('writeoff.recover', { payment, amount, write_off })
    else await api('payment.allocate', { payment, invoice, amount })
  }
  const repeat = await issue('repeat', '20'), recovery = await issue('recovery', '20')
  const card = await issue('card', '30'), cad = await issue('canadian', '40', 'CAD')
  const opening = await read(metric, { ...period, from: '2026-10-19T00:00:00Z', to: from })
  assert.deepEqual([opening.coverage, opening.amounts, opening.reasons[0].code], ['partial', null, 'billing_started'])
  const quiet = await read(metric, period)
  assert.deepEqual([quiet.coverage, quiet.amounts], ['complete', []])
  const loss = await api('writeoff.issue', { invoice: recovery.invoice, amount: '20', reason: 'Synthetic loss' })
  const account = edge.native.accounts.get(1)
  await api('collection.customer.bind', { customer: card.customer, account_ref: account, stripe_customer_ref: 'synthetic-nectar-native-customer-1', confirm: true })
  await h.advanceClock('2026-10-21T23:59:00Z')
  edge.at(h.vars.NECTAR_LOCAL_TIME)
  const collection = await api('collection.prepare', { invoice: card.invoice })
  await api('collection.confirm', collection.instructions.confirm)
  await pay(repeat, '10', 'first')
  await h.advanceClock(midnight)
  await pay(repeat, '10', 'second')
  await pay(recovery, '20', 'recovered', loss.writeOff)
  await pay(cad, '40', 'cad')
  // A clock behind the evidence cannot send a future day, or clamp it
  // onto today. Both sides of midnight wait for the delayed run.
  await h.advanceClock('2026-10-21T23:58:00Z')
  await tick()
  assert.equal(attempts.length, 0)
  await h.restart('2026-10-22T00:05:00Z')
  await tick()
  const sent = type => [...effects.values()].filter(fact => fact.type === 'billing.' + type)
  assert.equal(sent('paid_start').length, 4)
  assert.deepEqual(sent('payment').map(row => [row.currency, row.amount_minor]).sort(), [
    ['CAD', 4000], ['USD', 1000], ['USD', 1000], ['USD', 2000], ['USD', 3000],
  ])

  await h.advanceClock('2026-10-22T12:00:00Z')
  edge.at(h.vars.NECTAR_LOCAL_TIME)
  const params = { invoice: card.invoice, amount: '30', destination: 'original' }
  const { basis } = await api('invoice.refund.preview', params)
  edge.loseNext()
  const claim = await api('invoice.refund.execute', { ...params, basis, reason: 'Synthetic return', confirm: true })
  assert.equal(claim.status, 'uncertain')
  await tick()
  assert.equal(sent('refund').length, 0)
  const charged = { mode: 'test', date: '2026-10-21', amountCents: 3000, currency: 'USD', adjustments: [] }
  assert.deepEqual(await lastCharge(card.customer), charged)
  const refund = [...edge.refunds.values()][0].value
  const debited = '2026-10-22T12:00:10Z'
  edge.debitAt(refund, debited)
  event = { object: 'event', account, id: 'synthetic-refund-event', type: 'refund.created', livemode: false, created: refund.created, data: { object: refund } }
  const received = '2026-10-22T12:01:00Z'
  await h.advanceClock(received)
  await deliverProcessorEvent(h, event, { signature: false, status: 401 })
  const debit = refund.balance_transaction
  refund.balance_transaction = null
  await deliverProcessorEvent(h, event)
  const missing = await read(metric, period)
  assert.deepEqual([missing.coverage, missing.amounts, missing.reasons[0].code], ['partial', null, 'refund_evidence_incomplete'])
  await tick()
  assert.equal(sent('refund').length, 0)
  assert.deepEqual(await lastCharge(card.customer), charged)
  refund.balance_transaction = debit
  event = { ...event, id: 'synthetic-refund-update', type: 'refund.updated' }
  await deliverProcessorEvent(h, event)
  assert.equal((await deliverProcessorEvent(h, event)).replayed, true)
  charged.adjustments.push({ kind: 'refund', date: '2026-10-22', amountCents: 3000 })
  assert.deepEqual(await lastCharge(card.customer), charged)
  const cutoff = '2026-10-22T12:00:30Z'
  const beforeDebit = { from: midnight, to: debited, asOf: received }
  const earlier = await read(metric, beforeDebit)
  assert.equal(earlier.coverage, 'complete')
  assert.ok(earlier.amounts.every(row => row.refundCount === 0))
  const early = await read(metric, { from: midnight, to: cutoff, asOf: cutoff })
  assert.deepEqual([early.coverage, early.amounts], ['partial', null])
  assert.equal((await read(metric, { from: midnight, to: cutoff, asOf: received })).coverage, 'complete')
  const report = () => api('reports/refunds?period=2026-10')
  const before = await report()
  assert.deepEqual([before.totalCents, before.entries[0].sourceKind], [-3000, 'processor_refund'])
  await h.advanceClock('2026-10-23T00:01:00Z')
  loseNext()
  await tick()
  assert.equal(sent('refund').length, 1)
  assert.deepEqual(sent('refund').map(r => [r.currency, r.amount_minor]), [['USD', 3000]])
  for (const fact of effects.values()) {
    const fields = fact.type === 'billing.paid_start' ? [] : ['amount_minor', 'currency']
    assert.deepEqual(Object.keys(fact).sort(), [...fields, 'idempotency_key', 'source_day', 'type'])
    assert.ok(/^[A-Za-z0-9_-]{1,96}$/.test(fact.idempotency_key))
  }
  assert.doesNotMatch(JSON.stringify([...effects.values()]), /synthetic|example\.test|recovered/)
  const refundKey = 'refund-' + createHash('sha256').update(JSON.stringify([account, refund.id])).digest('base64url')
  assert.equal(attempts.at(-1).body.toString(), JSON.stringify({ type: 'billing.refund', amount_minor: 3000,
    currency: 'USD', idempotency_key: refundKey, source_day: '2026-10-22' }))
  assert.deepEqual([attempts.at(-1).result, attempts.at(-1).status], [201, 503])
  const first = await read(metric, period)
  assert.deepEqual(first.amounts, [
    { currency: 'CAD', paymentCount: 1, grossCents: 4000, refundCount: 0, refundedCents: 0, netCents: 4000 },
    { currency: 'USD', paymentCount: 4, grossCents: 7000, refundCount: 1, refundedCents: 3000, netCents: 4000 },
  ])
  // Nobody here joined through a link, so each currency's cash and refund sit in one unattributed row.
  assert.deepEqual(first.bySource, first.amounts.map(({ currency, grossCents, refundedCents, netCents }) =>
    ({ source: null, medium: null, campaign: null, via: 'other', currency, grossCents, refundedCents, netCents })))
  await h.restart()
  assert.equal((await api('invoice.refund.reconcile', { refund: claim.id })).status, 'completed')
  const after = await report()
  assert.deepEqual([after.totalCents, after.entries.length, after.entries[0].sourceKind], [-3000, 1, 'invoice_refund'])
  await tick()
  assert.deepEqual(attempts.map(a => a.status), [...Array(9).fill(201), 503, 200])
  assert.ok(attempts.at(-1).body.equals(attempts.at(-2).body), 'retry after native matching is byte-identical')
  await h.restart()
  await tick()
  assert.equal(attempts.length, 11)
  assert.equal(effects.size, 10)
  assert.deepEqual(await read(metric, period), first)
  assert.deepEqual(await read(metric, beforeDebit), earlier, 'Matching the native creation time cannot move a debit earlier')
  assert.equal(first.coverage, 'complete')
  assert.deepEqual((await agent.tool('nectar.billing.summary', { metric, ...period }, bothReads)).result.structuredContent, first)
  assert.deepEqual(await lastCharge(card.customer), charged)
  assert.equal(await lastCharge(repeat.customer), null)
  assert.doesNotMatch(JSON.stringify(first), /synthetic|example\.test|account_ref|payment_id/)
  const day1 = { ...period, to: midnight }, day2 = { ...period, from: midnight }
  assert.deepEqual((await read(metric, day1)).amounts, [
    { currency: 'USD', paymentCount: 2, grossCents: 4000, refundCount: 0, refundedCents: 0, netCents: 4000 },
  ])
  assert.deepEqual((await read(metric, day2)).amounts, [first.amounts[0],
    { currency: 'USD', paymentCount: 2, grossCents: 3000, refundCount: 1, refundedCents: 3000, netCents: 0 },
  ])
  for (const [window, count] of [[day1, 2], [day2, 2], [period, 4]]) assert.equal((await read('paid_starts', window)).numerator, count)
  await compareDay(day1)
  await compareDay(day2)
  const recovered = await read('net_recoveries', day2)
  assert.deepEqual([recovered.coverage, recovered.amounts], ['partial', [
    { currency: 'USD', recoveredCents: 2000, deductedCents: null, netCents: null },
  ]])
  const setup = { token: await accessToken(agent, { scope: 'setup:read' }) }
  const denied = await agent.tool('nectar.billing.summary', { metric, ...period }, setup)
  assert.deepEqual([denied.status, errorCode(denied)], [403, 'insufficient_scope'])
  assert.doesNotMatch(JSON.stringify(denied.body), /amounts|7000|4000/)

  // A separate day and account reuse the same provider references. Here the
  // completed native refund and its acknowledgement precede signed intake.
  const next = '2026-10-23T12:00:00Z'
  await h.setBindings({ NECTAR_LOCAL_TIME: next, STRIPE_BILLING_SECRET: 'synthetic-nectar-2', STRIPE_SECONDARY_SECRET_KEY: 'synthetic-nectar-1' })
  second.at(next)
  const other = await issue('other', '12')
  await api('collection.customer.bind', { customer: other.customer, account_ref: second.native.accounts.get(2), stripe_customer_ref: 'synthetic-nectar-native-customer-2', confirm: true })
  const capture = await api('collection.prepare', { invoice: other.invoice })
  await api('collection.confirm', capture.instructions.confirm)
  const request = { invoice: other.invoice, amount: '12', destination: 'original' }
  const preview = await api('invoice.refund.preview', request)
  const native = await api('invoice.refund.execute', { ...request, basis: preview.basis, reason: 'Another return', confirm: true })
  assert.equal(native.refundRef, refund.id)
  await tick()
  assert.deepEqual(sent('refund').map(r => r.amount_minor), [3000, 1200])
  // A relay may have committed this native return under 0173 without replying.
  const previous = 'refund-' + createHash('sha256').update(native.id).digest('base64url')
  assert.ok(effects.has(previous), 'A pending native retry must keep its 0173 wire identity')
  const recorded = attempts.length
  await h.restart()
  const object = second.refunds.get(refund.id).value
  event = { ...event, account: second.native.accounts.get(2), created: object.created, data: { object } }
  assert.equal((await deliverProcessorEvent(h, event, { delta: 86400 })).replayed, false)
  await tick()
  assert.equal(attempts.length, recorded)
  assert.deepEqual(await lastCharge(card.customer), charged)
  assert.deepEqual(await lastCharge(other.customer), { mode: 'test', date: '2026-10-23', amountCents: 1200, currency: 'USD',
    adjustments: [{ kind: 'refund', date: '2026-10-23', amountCents: 1200 }] })
  const both = await report()
  assert.deepEqual([both.totalCents, both.entries.length, new Set(both.entries.map(row => row.processor.accountRef)).size], [-4200, 2, 2])
  assert.deepEqual(await read(metric, period), first)
  const end = '2026-10-24T00:00:00Z'
  assert.deepEqual((await read(metric, { from: to, to: end, asOf: end })).amounts, [
    { currency: 'USD', paymentCount: 1, grossCents: 1200, refundCount: 1, refundedCents: 1200, netCents: 0 },
  ])
  await compareDay({ from: to, to: end, asOf: end })
  assert.equal(effects.size, 13)
  assert.equal(attempts.filter(a => a.result === 201).length, 13)
  assert.equal(attempts.filter(a => a.result === 200).length, 1)
  const changed = await post(JSON.stringify({ ...effects.get(previous), source_day: '2026-10-22' }))
  assert.equal(changed.status, 409)
  assert.equal((await changed.json()).code, 'idempotency_conflict')
  assert.equal(effects.get(previous).source_day, '2026-10-23')

  // Stop with actual new work waiting. Neither the signed read nor the
  // scheduled outbound path may continue after detachment and restart.
  const held = await issue('held', '5')
  await pay(held, '5', 'held')
  const { issuer, installationId, privateKey, kid } = agent.signer, iat = seconds()
  const settings = await signJws(privateKey, kid, 'rer-business-settings+jwt', {
    v: 1, iss: issuer, aud: h.origin, sub: installationId, business: agent.business, email: agent.person.email,
    owner_id: agent.person.sub, jti: randomUUID(), iat, exp: iat + 300, rev: 2, values: {}, logo: null, team: null, detached: true,
  })
  assert.equal((await h.raw('/api/rer/business-settings', { body: { settings } })).status, 200)
  await h.restart()
  assert.equal((await agent.tool('nectar.billing.summary', { metric, ...period }, bothReads)).status, 401)
  const stoppedAt = attempts.length
  await tick()
  assert.equal(attempts.length, stoppedAt)

  async function compareDay(window) {
    const day = window.from.slice(0, 10)
    const rows = new Map()
    let starts = 0
    for (const fact of effects.values()) {
      if (fact.source_day !== day) continue
      if (fact.type === 'billing.paid_start') { starts++; continue }
      const { currency, amount_minor: amount } = fact
      const row = rows.get(currency) ?? { currency, paymentCount: 0, grossCents: 0, refundCount: 0, refundedCents: 0, netCents: 0 }
      if (fact.type === 'billing.payment') { row.paymentCount++; row.grossCents += amount }
      else { assert.equal(fact.type, 'billing.refund'); row.refundCount++; row.refundedCents += amount }
      row.netCents = row.grossCents - row.refundedCents
      rows.set(currency, row)
    }
    const totals = await read(metric, window), paid = await read('paid_starts', window)
    assert.ok(totals.available && paid.available)
    assert.deepEqual([...rows.values()].sort((a, b) => a.currency.localeCompare(b.currency)), totals.amounts)
    assert.equal(starts, paid.numerator)
    console.log('Matched signed UTC summary', day, starts, 'starts', JSON.stringify(totals.amounts))
  }
}
