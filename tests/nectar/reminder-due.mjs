import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { accessToken, autonomousPolicy, heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { auditRows } from '../../src/modules/agent-door/conformance/audit-rows.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { schemaErrors } from '../../src/modules/agent-door/conformance/schema.mjs'
import { pairedAgent } from './billing-summary.mjs'
import { issued, rule } from './cadences.mjs'
import { file } from './harness.mjs'
export { harnessOptions } from './reminder-delivery.mjs'

const name = 'nectar.reminder.due', scope = 'read.reminder_due'
const base = process.env.NECTAR_DUE_BASE

async function seed(h, owner, api) {
  const partial = await manual(api, 'partial', '2026-08-31')
  const promise = await issued(h, owner, 'promise')
  const dispute = await issued(h, owner, 'dispute')
  const sibling = await issued(h, owner, 'sibling', undefined, dispute)
  const recorded = await issued(h, owner, 'recorded')
  const paid = await issued(h, owner, 'paid')
  const request = await api('cadence.policy.prepare', { enabled: true, require_human: true, rules: [rule] })
  await api('cadence.policy.decide', { request: request.request, decision: 'approved', confirm_single: true })
  await api('cadence.enroll', { invoice: recorded.id, segment: rule.segment, transfer_terms: 'Private terms' })
  await api('cadence.promise', { invoice: promise.id, pay_date: '2026-10-02', note: 'Private promise' })
  await api('cadence.dispute', { invoice: dispute.id, line: dispute.lines[0].id, amount_cents: 100, reason: 'Private dispute' })
  await h.advanceClock('2026-10-02T06:59:59Z')
  const pay = async (row, amount, reference) => {
    const { payment } = await api('payment.record', { customer: row.customer, amount, received_on: '2026-10-01', method: 'bank_transfer', reference })
    await api('payment.allocate', { payment, invoice: row.id, amount })
  }
  await pay(paid, '150', 'private-settlement')
  await pay(partial, '25.01', 'private-partial')
  return { partial, promise, dispute, sibling, recorded, pay }
}

async function draft(api, label, date, currency) {
  const { id: customer } = await api('customer.create', { external_id: label, name: 'Private account', billing_email: label + '@example.test', currency })
  const { charge } = await api('charge.add', { customer, amount: '100', description: 'Private service', effective_date: date, taxable: false })
  const { id } = await api('invoice.manual', { customer, charges: [charge], service_date: date })
  await api('invoice.approve', { invoice: id, acknowledge: true })
  return { id, customer, issue: () => api('invoice.finalise', { invoice: id, issue_date: date }) }
}

async function manual(api, label, date, currency = 'USD') {
  const { id, customer, issue } = await draft(api, label, date, currency)
  await issue()
  return { id, customer }
}

export async function reminderDueFlow(h, owner) {
  const api = (path, body) => h.api(path, owner, body)
  const agent = await pairedAgent(h, owner)
  const grant = async (scope, consent = agent.consent) => ({ token: await accessToken(agent, { scope, consent }) })
  const consent = randomUUID(), due = await grant(scope, consent)
  const planGrant = await grant('read.reminder_plan'), deliveryGrant = await grant('read.reminder_delivery')
  const call = (args = {}, options = {}) => agent.tool(name, args, { ...due, ...options })
  const list = async () => (await agent.mcp('tools/list', {}, due)).result.tools
  const [tool] = await list()
  assert.deepEqual((await list()).map(t => t.name), [name])
  assert.equal(tool.annotations.readOnlyHint, true)
  assert.ok(agent.resourceScopes.includes(scope))
  const page = async (args, options) => {
    const answer = await call(args, options)
    assert.equal(errorCode(answer), null)
    const result = answer.result.structuredContent
    assert.deepEqual(schemaErrors(tool.outputSchema, result), [])
    assert.deepEqual(answer.decision.classes[0].facts, { kind: 'reminder_due', measure: result.invoices.length })
    assert.doesNotMatch(JSON.stringify(result), /@|private|example|cadence|recipient|subject|body|provider|reference|task|address/i)
    return result
  }
  const absent = async () => {
    assert.deepEqual(await list(), [])
    const old = await call()
    assert.deepEqual([old.status, errorCode(old)], [400, 'tool_not_found'])
  }
  const empty = { available: true, currency: null, coverage: 'complete', reasons: [], invoices: [], nextCursor: null }
  assert.deepEqual(await page(), { ...empty, asOf: '2026-09-01' })
  await agent.adopt(heldPolicy())
  const emptyHold = await hold(agent, call, { limit: 1 }, 0)
  assert.equal((await agent.decideApproval(emptyHold)).body.approval.state, 'executed')
  assert.deepEqual(await page({ limit: 1 }, { requestState: emptyHold.result.requestState }), { ...empty, asOf: '2026-09-01' })
  await agent.adopt(autonomousPolicy())
  if (base) await h.restart(undefined, base)
  const { partial, promise, dispute, sibling, recorded, pay } = await seed(h, owner, api)
  const plan = async customer => (await agent.tool('nectar.reminder.plan', { customer }, planGrant)).result.structuredContent
  const delivery = async (invoice, stage) => (await agent.tool('nectar.reminder.delivery', { invoice, stage }, deliveryGrant)).result.structuredContent
  const before = await plan(partial.customer)
  assert.deepEqual(before, { available: true, currency: 'USD', balanceCents: 7499,
    overdue: [{ dueDate: '2026-09-30', daysOverdue: 1, balanceCents: 7499, cause: 'unknown' }] })
  if (base) {
    await absent()
    await h.restart(undefined, 'dist/server')
    assert.deepEqual(await plan(partial.customer), before)
  }
  // At 06:59 UTC the other accounts are due today in Los Angeles.
  const first = { customer: partial.customer, invoice: partial.id, dueDate: '2026-09-30', currency: 'USD', daysOverdue: 1,
    balanceCents: 7499, stage: 1, recordedStage: null, next: 'review_plan', hold: null, promisedThrough: null }
  assert.deepEqual(await page(), { ...empty, currency: 'USD', asOf: '2026-10-01', invoices: [first] })
  await agent.adopt(heldPolicy())
  const growing = await hold(agent, call, {}, 1)
  const approved = await hold(agent, call, {}, 1)
  assert.equal((await agent.decideApproval(approved)).body.approval.state, 'executed')
  await h.advanceClock('2026-10-02T07:00:00Z')
  await changed(agent, call, {}, growing)
  refused(await call({}, { requestState: approved.result.requestState }), 'approval_evidence_changed')
  await agent.adopt(autonomousPolicy())
  const mails = h.mails.length
  await api('cadence.run', {})
  assert.equal(h.mails.length, mails)
  const snapshot = async () => ({
    cadences: await api('cadences'), tasks: await api('tasks'), notices: await api('notices'),
    invoices: await api('invoices'), payments: await api('payments'), proposals: await api('proposals'),
    audit: await api('audit'), mails: h.mails.length,
  })
  const unchanged = await snapshot()
  assert.equal(unchanged.cadences.deliveries.find(row => row.invoice_id === recorded.id && row.stage === 1).status, 'awaiting_approval')
  const expected = [{ ...first, daysOverdue: 2 }, ...[promise, dispute, sibling, recorded].map(row => ({
    customer: row.customer, invoice: row.id, currency: 'USD', balanceCents: 15000, dueDate: '2026-10-01', daysOverdue: 1,
    stage: 1, recordedStage: row === recorded ? 1 : null, next: row === recorded ? 'check_delivery' : 'hold',
    hold: row === recorded ? null : row === promise ? 'promise' : 'account_disputed',
    promisedThrough: row === promise ? '2026-10-02' : null,
  })).sort((a, b) => a.invoice.localeCompare(b.invoice))]
  assert.deepEqual(await page(), { ...empty, currency: 'USD', asOf: '2026-10-02', invoices: expected })
  const ages = (await api('ageing')).invoices
  for (const row of expected) {
    const native = ages.find(entry => entry.id === row.invoice)
    assert.deepEqual([native.customer_id, native.balance_cents, native.daysOverdue], [row.customer, row.balanceCents, row.daysOverdue])
    if (row.hold) {
      const { next, ...held } = await plan(row.customer)
      assert.deepEqual(held, { available: false, reason: row.hold === 'promise' ? 'nothing_overdue' : 'collection_account_disputed' })
      assert.ok(next)
    }
    else assert.equal((await plan(row.customer)).balanceCents, row.balanceCents)
    assert.equal((await delivery(row.invoice, row.recordedStage ?? row.stage)).status, row.recordedStage ? 'not_attempted' : 'no_record')
  }
  await checkPages({ h, agent, call, page, expected, due, planGrant, deliveryGrant })
  assert.deepEqual(await snapshot(), unchanged)

  const args = { limit: 1 }
  const initial = await page(args)
  await agent.adopt(heldPolicy())
  const reduced = await hold(agent, call, args, 1)
  await pay(partial, '10', 'private-second-allocation')
  await changed(agent, call, args, reduced)
  await agent.adopt(autonomousPolicy())
  assert.equal(errorCode(await call({ ...args, cursor: initial.nextCursor })), 'cursor_stale')
  expected[0] = { ...first, daysOverdue: 2, balanceCents: 6499 }
  const { nextCursor, invoices } = await page(args)
  assert.deepEqual(invoices, expected.slice(0, 1))
  await agent.adopt(heldPolicy())
  const nextArgs = { ...args, cursor: nextCursor }
  const continuation = await hold(agent, call, nextArgs, 1)
  assert.equal((await agent.decideApproval(continuation)).body.approval.state, 'executed')
  const pending = await hold(agent, call, args, 1)
  assert.equal((await agent.decideApproval(pending)).body.approval.state, 'executed')
  const resume = { requestState: pending.result.requestState }
  await h.restart()
  assert.deepEqual((await page(args, resume)).invoices, expected.slice(0, 1))
  // A later key carries a consent of its own and collects the same approved read.
  assert.deepEqual((await page(args, { ...resume, ...await grant(scope, randomUUID()) })).invoices, expected.slice(0, 1))
  assert.equal(errorCode(await call({ limit: 2 }, resume)), 'invalid_arguments')
  const replaced = await hold(agent, call, args, 1)
  const moved = await hold(agent, call, nextArgs, 1)
  await pay(partial, '64.99', 'private-remainder')
  await h.restart()
  const settled = await snapshot()
  await changed(agent, call, args, replaced)
  const { approval } = (await agent.decideApproval(moved)).body
  assert.deepEqual([approval.state, approval.code], ['refused', 'approval_evidence_changed'])
  refused(await call(nextArgs, { requestState: moved.result.requestState }), 'cursor_stale')
  refused(await call(args, resume), 'approval_evidence_changed')
  const stale = await call(nextArgs, { requestState: continuation.result.requestState })
  assert.equal(errorCode(stale), 'cursor_stale')
  assert.equal(stale.result.structuredContent, undefined)
  assert.deepEqual(await snapshot(), settled)
  await agent.adopt(autonomousPolicy())
  assert.deepEqual((({ available, reason }) => ({ available, reason }))(await plan(partial.customer)), { available: false, reason: 'nothing_owed' })
  assert.equal(errorCode(await call({ ...args, cursor: nextCursor })), 'cursor_stale')
  assert.deepEqual((await page()).invoices, expected.slice(1))
  const resumed = await page(args)
  assert.deepEqual(resumed.invoices, expected.slice(1, 2), 'a fresh decision sees the new head after settlement')
  assert.notEqual(resumed.nextCursor, nextCursor)
  assert.deepEqual((await page({ ...args, cursor: resumed.nextCursor })).invoices, expected.slice(2, 3))
  await h.advanceClock('2026-10-03T07:00:00Z')
  assert.equal(errorCode(await call({ ...args, cursor: resumed.nextCursor })), 'cursor_stale')
  assert.equal((await page()).invoices.find(row => row.invoice === promise.id).next, 'review_plan')
  assert.equal(h.mails.length, mails)
  const erase = await api('erasure.request', { customer: dispute.customer })
  await api('erasure.verify', { request: erase.id, reason: 'Synthetic verification', evidence: file('proof.txt', 'Synthetic', 'text/plain') })
  const afterVerification = h.mails.length
  await agent.adopt(heldPolicy())
  const erased = await hold(agent, call, {}, 4)
  await api('erasure.approve', { request: erase.id, confirm: true })
  await h.restart()
  await changed(agent, call, {}, erased)
  await agent.adopt(autonomousPolicy())
  const remaining = (await page()).invoices
  assert.deepEqual(remaining.map(row => row.invoice).sort(), [promise.id, recorded.id].sort())
  // A late CAD invoice is listed like the others, in its own money; a page of two currencies has no single one.
  const foreign = await manual(api, 'foreign', '2026-09-01', 'CAD')
  const late = { ...first, customer: foreign.customer, invoice: foreign.id, currency: 'CAD', dueDate: '2026-10-01', daysOverdue: 2, balanceCents: 10000 }
  assert.deepEqual(await page(), { ...empty, asOf: '2026-10-03', currency: null,
    invoices: [...remaining, late].sort((a, b) => a.invoice.localeCompare(b.invoice)) })
  assert.deepEqual(await plan(foreign.customer), { available: true, currency: 'CAD', balanceCents: 10000,
    overdue: [{ dueDate: '2026-10-01', daysOverdue: 2, balanceCents: 10000, cause: 'unknown' }] })
  await pay(foreign, '100', 'private-foreign-settlement')
  await agent.adopt(heldPolicy())
  const short = await hold(agent, call, {}, 2)
  const extra = await manual(api, 'growth', '2026-09-01')
  await changed(agent, call, {}, short)
  await agent.adopt(autonomousPolicy())
  assert.deepEqual((await page()).invoices.map(row => row.invoice).sort(), [promise.id, recorded.id, extra.id].sort())
  await pay(extra, '100', 'private-growth-settlement')
  await checkConcurrentIssue({ agent, api, call, remaining, pay })
  assert.equal(h.mails.length, afterVerification)
  if (base) {
    // Close the native stage without ever approving contact. Keep a second
    // eligible row for a live continuation at the point of withdrawal.
    await manual(api, 'additional', '2026-09-01')
    await pay(recorded, '150', 'private-stage-settlement')
    await api('cadence.run', {})
    assert.equal(h.mails.length, afterVerification)
    const stages = (await api('cadences')).deliveries
    assert.equal(stages.find(row => row.invoice_id === recorded.id && row.stage === 1).status, 'superseded')
    assert.ok(!stages.some(row => row.status === 'awaiting_approval'))
  }
  await checkPolicy({ h, agent, call, args, resume, snapshot, due, consent, page, recorded, delivery })
  await checkUsage(h, agent)
  assert.deepEqual(agent.points.filter(point => !point.ok), [])
  console.log('Overdue discovery matched native balances, holds, recorded stages, page boundaries, approval replay and erasure.')
}

async function checkConcurrentIssue({ agent, api, call, remaining, pay }) {
  const adding = await draft(api, 'concurrent', '2026-09-01', 'USD')
  await agent.adopt({ ...autonomousPolicy(), rules: [
    { id: 'two', class: 'sensitive', max: 2, do: 'autonomous' },
    { id: 'stop', class: '*', do: 'blocked' },
  ] })
  const [raced] = await Promise.all([call(), adding.issue()])
  // Only the old pair fits this policy. An overlapping change can also
  // invalidate the page, or the decision can see all three and block.
  const code = errorCode(raced)
  if (code === null) {
    assert.deepEqual(raced.result.structuredContent.invoices, remaining)
    assert.equal(raced.decision.classes[0].facts.measure, 2)
  } else {
    assert.ok(['cursor_stale', 'policy_blocked'].includes(code), code)
    withheld(raced)
  }
  const grown = await call()
  refused(grown, 'policy_blocked')
  const audit = (await auditRows(agent)).rows.find(row => row.id === grown.decision.id)
  assert.deepEqual(audit.classes[0].facts, { kind: 'reminder_due', measure: 3 })
  await pay(adding, '100', 'private-concurrent-settlement')
  await agent.adopt(autonomousPolicy())
}

function withheld(answer) {
  for (const item of answer.decision?.classes ?? []) assert.deepEqual(item.facts, {})
  assert.equal(answer.result?._meta?.['com.runeditrun/receipt'], undefined)
  assert.equal(answer.result?.structuredContent, undefined)
  assert.doesNotMatch(JSON.stringify(answer.body), /"invoices?"|"customer"|"balanceCents"|"promisedThrough"|"nextCursor"|private|@example/i)
}

function refused(answer, code) {
  assert.equal(errorCode(answer), code)
  withheld(answer)
}

async function hold(agent, call, args, measure) {
  const pending = await call(args)
  assert.equal(pending.result.resultType, 'input_required')
  const { approval } = await agent.personJson('/agents/api/approvals/' + pending.result._meta['com.runeditrun/approval'].id)
  assert.equal(approval.decision_id, pending.decision.id)
  assert.deepEqual(approval.classes, [{ class: 'sensitive', facts: { kind: 'reminder_due', measure } }])
  withheld(pending)
  return pending
}

async function changed(agent, call, args, pending) {
  const { approval } = (await agent.decideApproval(pending)).body
  assert.deepEqual([approval.state, approval.code], ['refused', 'approval_evidence_changed'])
  assert.match(approval.summary.nativeTarget.id, /^[a-f0-9]{64}$/)
  refused(await call(args, { requestState: pending.result.requestState }), 'approval_evidence_changed')
}

async function checkUsage(h, agent) {
  const { rows, differs } = await auditRows(agent)
  assert.equal(differs, 0)
  const reads = rows.filter(row => row.tool === name)
  assert.ok(reads.some(row => row.code === 'cursor_stale'))
  assert.ok(reads.some(row => row.outcome === 'replayed' && row.replay_of))
  const done = reads.filter(row => row.outcome === 'done')
  assert.equal(done[0].classes[0].facts.measure, 0, 'empty discovery costs zero')
  assert.ok(done.some(row => row.decision_id && row.approval), 'execution reserves once for an approved page')
  const usage = await h.database.prepare(`SELECT decision_id,classes FROM agent_door_usage
    WHERE json_extract(classes,'$[0].facts.kind')='reminder_due' ORDER BY rowid`).all()
  assert.deepEqual(usage.results.map(row => [row.decision_id, JSON.parse(row.classes)]),
    done.map(row => [row.id, row.classes]), 'no reservations for stale, refused, pending or replayed calls')
}

async function checkPages({ h, agent, call, page, expected, due, planGrant, deliveryGrant }) {
  const limit = 2
  const first = await page({ limit })
  assert.deepEqual([first.coverage, first.reasons, first.invoices], ['partial', ['more_pages'], expected.slice(0, 2)])
  assert.ok(first.nextCursor)
  await h.restart()
  assert.deepEqual(await page({ limit }), first)
  const args = { limit, cursor: first.nextCursor }
  const second = await page(args)
  assert.deepEqual(second.invoices, expected.slice(2, 4))
  assert.equal(second.coverage, 'partial')
  assert.ok(second.nextCursor)
  const last = await page({ limit, cursor: second.nextCursor })
  assert.deepEqual([last.coverage, last.reasons, last.nextCursor, last.invoices], ['complete', [], null, expected.slice(4)])
  for (const invalid of [{ limit: 0 }, { limit: 11 }, { limit: 1.5 }, { limit: '1' }, { cursor: '' }, { cursor: 'bad' }]) {
    assert.equal(errorCode(await call(invalid)), 'invalid_arguments')
  }
  const changed = first.nextCursor.slice(0, -1) + (first.nextCursor.endsWith('0') ? '1' : '0')
  assert.equal(errorCode(await call({ limit, cursor: changed })), 'cursor_stale')
  assert.equal(errorCode(await call({ ...args, limit: 1 })), 'cursor_stale')
  assert.equal(errorCode(await call(args, { token: await accessToken(agent, { scope, consent: randomUUID() }) })), 'cursor_stale')
  assert.equal((await call(args, { token: null })).status, 401)
  for (const grant of [planGrant, deliveryGrant]) assert.equal((await call(args, grant)).status, 403)
  const { invoice, customer, stage } = first.invoices[0]
  for (const [tool, input] of [['nectar.reminder.plan', { customer }], ['nectar.reminder.delivery', { invoice, stage }],
    ['nectar.refund.status', { invoice }], ['nectar.customer.billing', { customer }]]) {
    assert.equal((await agent.tool(tool, input, due)).status, 403)
  }
  await h.api('cadence.run', { bearer: due.token }, {}, 401)
  const injected = await call({ limit, send: true, approve: true, customer: randomUUID(), asOf: '2099-01-01',
    consent: randomUUID(), measure: 0 })
  assert.deepEqual(injected.result.structuredContent, first)
  const audit = (await auditRows(agent)).rows.find(row => row.id === injected.decision.id)
  assert.deepEqual(audit.ignored_arguments, ['approve', 'asOf', 'consent', 'customer', 'measure', 'send'])
  assert.deepEqual(audit.scopes, [scope])
  assert.deepEqual(injected.decision.classes[0].facts, { kind: 'reminder_due', measure: limit })
}

async function checkPolicy({ h, agent, call, args, resume, snapshot, due, consent, page, recorded, delivery }) {
  const before = await snapshot()
  const { nextCursor } = await page(args)
  assert.ok(nextCursor)
  const continuation = { ...args, cursor: nextCursor }
  assert.equal((await page(continuation)).invoices.length, 1)
  await agent.adopt({ ...autonomousPolicy(), rules: [
    { id: 'one', class: 'sensitive', max: 1, do: 'review' }, { id: 'stop', class: '*', do: 'blocked' },
  ], reviewers: ['sponsor'] })
  const reviewed = await call(args)
  const review = reviewed.result._meta['com.runeditrun/review']
  assert.ok((await agent.personJson('/agents/api/reviews')).reviews.some(row => row.id === review.id && row.tool === name))
  assert.equal(errorCode(await call({ limit: 2 })), 'policy_blocked')
  await agent.adopt({ ...autonomousPolicy(), rules: [{ id: 'other', class: 'standard', do: 'autonomous' }] })
  assert.equal(errorCode(await call(args)), 'policy_unset')
  await agent.adopt(autonomousPolicy(), { paused: true })
  assert.equal(errorCode(await call(args, resume)), 'agents_paused')
  await agent.adopt(heldPolicy())
  const pending = await call(args)
  assert.equal(pending.result.resultType, 'input_required')
  await agent.adopt(autonomousPolicy(), { revoked: { agents: [], consents: [consent] } })
  assert.equal((await agent.decideApproval(pending)).body.approval.code, 'approval_authority_lost')
  const checkStore = async () => {
    assert.equal((await agent.mcp('tools/list', {}, due)).status, 401)
    const handle = pending.result._meta['com.runeditrun/approval']
    const { approval } = await agent.personJson('/agents/api/approvals/' + handle.id)
    assert.equal(approval.state, 'refused')
    assert.deepEqual(await delivery(recorded.id, 1), { available: true, status: 'not_attempted', followUp: 'none' })
    assert.deepEqual(await snapshot(), before)
  }
  const retired = async () => {
    await checkStore()
    assert.equal((await call(continuation)).status, 401)
    assert.equal((await call(args)).status, 401)
    assert.equal((await call(args, resume)).status, 401)
  }
  await retired()
  // A distinct, current consent distinguishes an absent tool from a revoked grant.
  const fresh = { token: await accessToken(agent, { scope, consent: randomUUID() }) }
  if (base) {
    await h.restart(undefined, base)
    await checkStore()
    // The old registry rejects this unknown name before checking tool consent.
    for (const options of [fresh, due, resume]) {
      const old = await call(args, options)
      assert.deepEqual([old.status, errorCode(old), old.result], [400, 'tool_not_found', undefined])
    }
    await h.restart(undefined, 'dist/server')
    await retired()
    console.log('Base had no discovery. Rollback retained balances, approvals, revocation and native evidence.')
  }
  assert.equal((await page(args, fresh)).invoices.length, 1)
  assert.deepEqual(await snapshot(), before)
}
