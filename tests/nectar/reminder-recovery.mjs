import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { accessToken, autonomousPolicy, heldPolicy, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { auditRows } from '../../src/modules/agent-door/conformance/audit-rows.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { schemaErrors } from '../../src/modules/agent-door/conformance/schema.mjs'
import { pairedAgent } from './billing-summary.mjs'
import { file } from './harness.mjs'
import { processorEdge } from './processor-edge.mjs'
import { webhookSecret } from './processor-events.mjs'
import { harnessOptions as deliveryOptions } from './reminder-delivery.mjs'
import { adjustments, attempts, second, window } from './reminder-recovery-evidence.mjs'

const name = 'nectar.reminder.recovery', scope = 'read.reminder_recovery'
const delivery = 'read.reminder_delivery', detail = 'read.collection_detail'
const joined = [scope, delivery, detail].join(' ')
const base = process.env.NECTAR_RECOVERY_BASE
let edge
export function harnessOptions() {
  const secret = randomUUID()
  edge = processorEdge({ secret })
  return { ...deliveryOptions(), stripeSecret: secret, stripeFetch: edge.fetch, stripeWebhookSecret: webhookSecret }
}

async function snapshot(h, api) {
  const tables = ['nc_allocations', 'nc_cadence_mail_events', 'nc_invoice_refunds', 'nc_processor_reversals',
    'nc_company_number_reports', 'nc_report_deliveries', 'nc_webhook_deliveries', 'nc_notifications', 'nc_privacy_generation']
  const records = await h.database.batch(tables.map(table => h.database.prepare('SELECT * FROM ' + table)))
  return {
    records: records.map(row => row.results), invoices: await api('invoices'), payments: await api('payments'),
    tasks: await api('tasks'), cadences: await api('cadences'), notices: await api('notices'), proposals: await api('proposals'),
    audit: await api('audit'), processor: edge.calls.length, mails: h.mails.length,
  }
}

async function boundaries(h, agent, tool, call, grant) {
  assert.equal(tool.annotations.readOnlyHint, true)
  assert.equal(tool._meta['com.runeditrun/scope'], scope)
  assert.ok(agent.resourceScopes.includes(scope))
  assert.equal((await call(window, { token: null })).status, 401)
  for (const restricted of [scope, delivery, detail, delivery + ' ' + detail, scope + ' ' + delivery, scope + ' ' + detail,
    'read.reminder_due read.reminder_plan read.refund_status read.reports read.payments read.customers read.invoices']) {
    const options = { token: await accessToken(agent, { scope: restricted }) }
    const list = (await agent.mcp('tools/list', {}, options)).result.tools
    assert.ok(!list.some(tool => tool.name === name))
    const refused = await call(window, options)
    assert.deepEqual([refused.status, errorCode(refused), refused.result], [403, 'insufficient_scope', undefined])
    assert.ok(refused.headers.get('www-authenticate').includes(joined))
  }
  assert.equal((await agent.tool('nectar.reminder.due', {}, grant)).status, 403)
  assert.equal((await agent.tool('nectar.billing.summary', { ...window, metric: 'confirmed_collections' }, grant)).status, 403)
  await h.api('cadence.run', { bearer: grant.token }, {}, 401)
  for (const diff of [{ from: window.to }, { to: window.from }, { asOf: window.from }, { from: '2026-09-31T00:00:00Z' },
    { asOf: '2099-01-01T00:00:00Z' }, { to: undefined }, { to: '2026-10-03T00:00:00-01:00' }]) {
    assert.equal(errorCode(await call({ ...window, ...diff })), 'invalid_arguments')
  }
  const input = { ...window, send: true, approve: true, refundedCents: 100, invoice: randomUUID() }
  assert.ok(schemaErrors(tool.inputSchema, input).length)
  const ignored = await call(input)
  const { _notice, ...answered } = ignored.result.structuredContent
  assert.deepEqual(answered, (await call()).result.structuredContent)
  assert.match(_notice, /does not take approve, invoice, refundedCents, send\./)
  const audit = (await auditRows(agent)).rows.find(row => row.id === ignored.decision.id)
  assert.deepEqual(audit.ignored_arguments, ['approve', 'invoice', 'refundedCents', 'send'])
  assert.deepEqual(audit.scopes.toSorted(), joined.split(' ').sort())
  assert.deepEqual(ignored.decision.classes, [{ class: 'sensitive', rule: 'all', do: 'autonomous', facts: { kind: 'reminder_recovery', measure: 1 } }])
}

const expected = {
  invoices: 6, attempts: 7, multipleStages: 1, invoicesWithPriorPayments: 3, invoicesWithNewPayments: 4,
  invoicesWithLaterApplications: 5, appliedBelowRequest: 4, appliedBeforeOrAtCents: 2200, laterApplications: 7,
  laterAppliedCents: 24321, appliedFromPriorPaymentsCents: 2000,
  refunds: 2, refundedCents: 2900, refundedFromPriorPaymentsCents: 400,
  reversals: 1, reversedCents: 4000, reversedFromPriorPaymentsCents: 0,
}

async function reconcile(read) {
  const result = await read()
  assert.deepEqual([result.available, result.coverage, result.reasons, result.currency], [true, 'complete', [], 'USD'])
  assert.deepEqual(result.totals, expected)
  assert.deepEqual(result.stages.map(s => [s.stage, s.outcome, s.count]), [
    [-3, 'accepted', 1], [-3, 'bounced', 1], [-3, 'delivered', 1], [-3, 'delivered_and_bounced', 1],
    [-3, 'rejected', 1], [-3, 'uncertain', 1], [1, 'accepted', 1], [1, 'not_attempted', 4],
  ])
  assert.deepEqual(result.byFirstOutcome.map(r => [r.outcome, r.invoicesWithNewPayments, r.laterAppliedCents, r.refundedCents, r.reversedCents]), [
    ['accepted', 1, 4000, 400, 4000], ['bounced', 0, 500, 0, 0], ['delivered', 1, 15000, 2500, 0],
    ['delivered_and_bounced', 1, 4500, 0, 0], ['rejected', 1, 321, 0, 0], ['uncertain', 0, 0, 0, 0],
  ])
  for (const [key, value] of Object.entries(expected)) {
    assert.equal(result.byFirstOutcome.reduce((sum, row) => sum + row[key], 0), value, key)
  }
  const earlier = await read({ ...window, to: second, asOf: second })
  assert.equal(earlier.stages.some(row => row.stage === 1), false)
  assert.deepEqual(earlier.totals, { ...expected, attempts: 6, multipleStages: 0, invoicesWithNewPayments: 1,
    invoicesWithLaterApplications: 2, appliedBelowRequest: 2, laterApplications: 4, laterAppliedCents: 5000,
    refunds: 0, refundedCents: 0, refundedFromPriorPaymentsCents: 0, reversals: 0, reversedCents: 0 })
  const later = (await read({ ...window, from: second })).totals
  assert.deepEqual([later.invoices, later.appliedBeforeOrAtCents, later.invoicesWithNewPayments, later.laterAppliedCents], [1, 5500, 0, 0])
  const one = await read({ ...window, to: '2026-09-28T07:00:00.001Z', asOf: '2026-09-28T09:00:00Z' })
  assert.deepEqual(one.stages.map(row => [row.outcome, row.count]), [['accepted', 2], ['delivered', 2], ['rejected', 1], ['uncertain', 1]])
  const debit = await read({ ...window, asOf: '2026-10-22T10:00:02Z' })
  assert.deepEqual([debit.totals.laterAppliedCents, debit.totals.refundedCents, debit.totals.reversedCents], [24000, 2500, 0])
  const late = await read({ ...window, asOf: '2026-10-22T10:00:05Z' })
  assert.deepEqual([late.coverage, late.reasons, late.totals.refundedCents, late.totals.reversedCents],
    ['partial', ['refund_evidence_incomplete'], 2500, 4000])
  const empty = await read({ ...window, from: window.to, to: window.asOf })
  assert.deepEqual([empty.coverage, empty.totals], ['no_source', null])
  return result
}

export async function reminderRecoveryFlow(h, owner) {
  const api = (path, body) => h.api(path, owner, body)
  const agent = await pairedAgent(h, owner), consent = randomUUID()
  const grant = { token: await accessToken(agent, { scope: joined, consent }) }
  const call = (args = window, options) => agent.tool(name, args, { ...grant, ...options })
  const list = async options => (await agent.mcp('tools/list', {}, options ?? grant)).result.tools
  const tool = (await list()).find(t => t.name === name)
  const read = async (args = window, options) => {
    const answer = await call(args, options)
    assert.equal(errorCode(answer), null)
    const result = answer.result.structuredContent
    assert.deepEqual(schemaErrors(tool.outputSchema, result), [])
    assert.deepEqual([result.from, result.to, result.asOf], [args.from, args.to, args.asOf])
    assert.doesNotMatch(JSON.stringify(result), /@|private|synthetic|recipient|provider_ref|subject|example|[a-f0-9]{8}-[a-f0-9]{4}-/i)
    return result
  }
  const empty = await read()
  assert.deepEqual([empty.available, empty.coverage, empty.reasons, empty.totals], [false, 'no_source', ['no_dated_claims'], null])
  if (base) await h.restart(undefined, base)
  const rows = await attempts(h, owner, edge)
  const state = () => snapshot(h, api)
  const before = await state()
  if (base) {
    assert.ok(!(await list()).some(t => t.name === name))
    assert.equal(errorCode(await call()), 'tool_not_found')
    await h.restart(undefined, 'dist/server')
  }
  await boundaries(h, agent, tool, call, grant)
  await agent.adopt(heldPolicy())
  const held = await call()
  assert.equal(held.result.resultType, 'input_required')
  assert.equal(held.result.structuredContent, undefined)
  assert.equal((await agent.decideApproval(held)).body.approval.state, 'executed')
  const resume = { requestState: held.result.requestState }
  const initial = await read(window, resume)
  assert.equal(initial.coverage, 'complete')
  assert.deepEqual(initial.stages.map(row => [row.outcome, row.count]), [['accepted', 4], ['rejected', 1], ['uncertain', 1]])
  assert.deepEqual([initial.totals.invoices, initial.totals.invoicesWithNewPayments, initial.totals.laterAppliedCents], [6, 0, 0])
  assert.equal(errorCode(await call({ ...window, to: second }, resume)), 'invalid_arguments')
  const narrower = { ...resume, token: await accessToken(agent, { scope: scope + ' ' + delivery, consent }) }
  assert.equal((await call(window, narrower)).status, 403)
  const other = { ...resume, token: await accessToken(agent, { scope: joined, consent: randomUUID() }) }
  // A later key carries a consent of its own and collects the same approved read.
  assert.deepEqual(await read(window, other), initial)
  assert.deepEqual(await state(), before)
  await rows.evidence()
  assert.equal((await read(window, resume)).totals.laterAppliedCents, 5000)
  await adjustments(h, api, edge, rows, async () => {
    const partial = await read(window, resume)
    assert.deepEqual([partial.available, partial.coverage, partial.reasons], [false, 'partial', ['refund_date_unknown', 'refund_evidence_incomplete']])
    assert.deepEqual([partial.totals.invoicesWithNewPayments, partial.totals.laterAppliedCents, partial.totals.refunds], [3, 24000, 0])
  })
  await rows.boundary()
  await h.restart()
  const final = await state()
  const replayed = await read(window, resume)
  await agent.adopt(autonomousPolicy())
  assert.deepEqual(await reconcile(read), replayed)
  assert.deepEqual(await state(), final)
  await controls({ h, api, agent, call, read, state, consent, grant, rows, resume, list })
  assert.deepEqual(agent.points.filter(point => !point.ok), [])
  console.log('Signed reminder outcomes, distinct invoices, partial applications, refunds and reversals passed', expected)
}

async function controls({ h, api, agent, call, read, state, consent, grant, rows, resume, list }) {
  const due = await agent.tool('nectar.reminder.due', { limit: 10 }, { token: await accessToken(agent, { scope: 'read.reminder_due' }) })
  const queue = due.result.structuredContent.invoices
  assert.equal(queue.find(row => row.invoice === rows.promise.id).hold, 'promise')
  assert.equal(queue.find(row => row.invoice === rows.dispute.id).hold, 'account_disputed')
  assert.ok(!queue.some(row => row.invoice === rows.c.id), 'paid invoice still in the recovery cohort leaves the overdue queue')
  const check = async row => (await agent.tool('nectar.reminder.delivery', { invoice: row.id, stage: -3 }, grant)).result.structuredContent
  assert.equal((await check(rows.a)).status, 'delivered_and_bounced')
  const detailResult = (await agent.tool('nectar.collections.detail', { ...window, to: window.asOf }, grant)).result.structuredContent
  assert.deepEqual(detailResult.amounts.map(row => [row.basis, row.grossCents, row.refundedCents]),
    [['application', 27200, 0], ['processor', 0, 2900]])

  await agent.adopt({ ...autonomousPolicy(), rules: [{ id: 'block', class: 'sensitive', do: 'blocked' }] })
  assert.equal(errorCode(await call(window, resume)), 'policy_blocked', 'the present policy decides a later read')
  assert.equal(errorCode(await call()), 'policy_blocked')
  await agent.adopt(autonomousPolicy(), { paused: true })
  assert.equal(errorCode(await call(window, resume)), 'agents_paused')
  await agent.adopt(heldPolicy())
  assert.equal(errorCode(await call(window, resume)), 'approval_authority_lost', 'Resume cannot restore authority')
  const current = await call()
  assert.equal((await agent.decideApproval(current)).body.approval.state, 'executed')
  const approved = { requestState: current.result.requestState }
  assert.deepEqual((await read(window, approved)).totals, expected)
  const pending = await call({ ...window, from: second })
  assert.equal(pending.result.resultType, 'input_required')
  const erase = await api('erasure.request', { customer: rows.c.customer })
  await api('erasure.verify', { request: erase.id, reason: 'Synthetic verification', evidence: file('proof.txt', 'Synthetic', 'text/plain') })
  await api('erasure.approve', { request: erase.id, confirm: true })
  await h.restart()
  const reduced = await read(window, approved)
  assert.deepEqual(reduced.totals, { ...expected, invoices: 4, attempts: 5, invoicesWithNewPayments: 2,
    invoicesWithLaterApplications: 3, appliedBelowRequest: 3, laterApplications: 5, laterAppliedCents: 5321,
    invoicesWithPriorPayments: 2, appliedBeforeOrAtCents: 1200,
    refunds: 0, refundedCents: 0, refundedFromPriorPaymentsCents: 0, reversals: 0, reversedCents: 0 })
  assert.deepEqual(reduced.stages.filter(row => row.stage === 1).map(row => row.count), [1, 2])

  const revoked = { agents: [], consents: [consent] }
  await agent.adopt(autonomousPolicy(), { revoked })
  assert.equal((await agent.decideApproval(pending)).body.approval.code, 'approval_authority_lost')
  const retained = await state()
  const checkRevoked = async () => {
    assert.equal((await agent.mcp('tools/list', {}, grant)).status, 401)
    const handle = pending.result._meta['com.runeditrun/approval']
    assert.equal((await agent.personJson('/agents/api/approvals/' + handle.id)).approval.state, 'refused')
    assert.deepEqual(await state(), retained)
  }
  const fresh = { token: await accessToken(agent, { scope: joined, consent: randomUUID() }) }
  if (base) {
    await h.restart(undefined, base)
    await checkRevoked()
    assert.ok(!(await list(fresh)).some(t => t.name === name))
    assert.equal(errorCode(await call(window, fresh)), 'tool_not_found')
    await h.restart(undefined, 'dist/server')
    console.log('Base had no recovery tool. Rollback retained native evidence, erasure, withdrawn approval and revoked consent.')
  } else await h.restart()
  await checkRevoked()
  assert.equal((await call()).status, 401)
  assert.equal((await call(window, resume)).status, 401)
  assert.equal((await call(window, approved)).status, 401)
  assert.deepEqual(await read(window, fresh), reduced)

  await agent.adopt(heldPolicy(), { revoked })
  const stopped = await call(window, fresh)
  assert.equal(stopped.result.resultType, 'input_required')
  const path = '/agents/api/approvals/' + stopped.result._meta['com.runeditrun/approval'].id
  const { approval } = await agent.personJson(path)
  const { issuer, installationId, kid, privateKey } = agent.signer, iat = seconds()
  const settings = await signJws(privateKey, kid, 'rer-business-settings+jwt', {
    v: 1, iss: issuer, aud: h.origin, sub: installationId, business: agent.business, email: agent.person.email,
    owner_id: agent.person.sub, jti: randomUUID(), iat, exp: iat + 300, rev: 2, values: {}, logo: null, team: null, detached: true,
  })
  assert.equal((await h.raw('/api/rer/business-settings', { body: { settings } })).status, 200)
  await h.restart()
  const decision = await agent.personRequest(path + '/approve', { method: 'POST',
    body: JSON.stringify({ revision: approval.revision, summary_sha256: approval.summary_sha256 }) })
  // The owner can still record a decision. Stop prevents its execution.
  const { approval: refused } = await decision.json()
  assert.deepEqual([decision.status, refused.state, refused.code], [200, 'refused', 'sponsor_unavailable'])
  assert.equal((await agent.personJson(path)).approval.state, 'refused')
  assert.equal((await call(window, fresh)).status, 401)
  assert.equal((await call(window, { ...fresh, requestState: stopped.result.requestState })).status, 401)
  assert.deepEqual(await state(), retained)
}
