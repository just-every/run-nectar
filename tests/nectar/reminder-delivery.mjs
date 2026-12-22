import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { accessToken, autonomousPolicy, heldPolicy, seconds } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { auditRows } from '../../src/modules/agent-door/conformance/audit-rows.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { schemaErrors } from '../../src/modules/agent-door/conformance/schema.mjs'
import { pairedAgent } from './billing-summary.mjs'
import { cadenceOptions, callback, issued, rule } from './cadences.mjs'
import { file } from './harness.mjs'

const base = process.env.NECTAR_DELIVERY_BASE
const name = 'nectar.reminder.delivery', scope = 'read.reminder_delivery'
export function harnessOptions() {
  const persistence = mkdtempSync(join(tmpdir(), 'nectar-delivery-'))
  process.once('exit', () => rmSync(persistence, { recursive: true, force: true }))
  return { ...cadenceOptions(persistence), localTime: '2026-09-01T19:00:00Z' }
}

export async function reminderDeliveryFlow(h, owner) {
  const api = (path, body) => h.api(path, owner, body)
  const agent = await pairedAgent(h, owner)
  // Pair against the declared catalogue before exercising the previous Worker on the same D1.
  if (base) await h.restart(undefined, base)
  assert.ok(agent.resourceScopes.includes(scope))
  const consent = randomUUID()
  let grant = { token: await accessToken(agent, { scope, consent }) }
  const { request } = await api('cadence.policy.prepare', { enabled: true, require_human: false, rules: [rule] })
  await api('cadence.policy.decide', { request, decision: 'approved', confirm_single: true })
  const first = await issued(h, owner, 'first')
  const sibling = await issued(h, owner, 'second', undefined, first)
  const lost = await issued(h, owner, 'lost')
  for (const row of [first, sibling, lost]) {
    await api('cadence.enroll', { invoice: row.id, segment: rule.segment, transfer_terms: 'Private synthetic terms' })
  }
  const args = { invoice: first.id, stage: -3 }
  const call = (input = args, options = grant) => agent.tool(name, input, options)
  const snapshot = async () => ({
    report: await api('cadences'), tasks: await api('tasks'), invoice: await api('invoices/' + first.id),
    payments: await api('payments'), notices: await api('notices'), mails: h.mails.length,
  })
  const checkBase = async () => {
    const absent = await call()
    assert.deepEqual([absent.status, errorCode(absent)], [400, 'tool_not_found'])
    assert.equal((await agent.mcp('tools/list', {}, grant)).result.tools.length, 0)
  }
  const sent = '2026-09-28T07:00:00Z'
  await h.advanceClock(sent)
  h.mailResponses.push({ to: lost.email, status: 500, body: { name: 'provider_error' } })
  await api('cadence.run', {})
  const before = await snapshot()
  const delivery = row => before.report.deliveries.find(d => d.invoice_id === row.id && d.stage === -3)
  assert.deepEqual([first, sibling, lost].map(row => delivery(row).status), ['accepted', 'accepted', 'uncertain'])
  if (base) {
    await checkBase()
    await h.restart(undefined, 'dist/server')
  }
  const tools = (await agent.mcp('tools/list', {}, grant)).result.tools
  assert.deepEqual(tools.map(t => t.name), [name])
  assert.equal(tools[0].annotations.readOnlyHint, true)
  const check = async (input, status, followUp = 'none', options = grant) => {
    const answer = await call(input, options)
    assert.equal(errorCode(answer), null)
    const result = answer.result.structuredContent
    assert.deepEqual(schemaErrors(tools[0].outputSchema, result), [])
    const { next, ...rest } = result
    assert.deepEqual(rest, status ? { available: true, status, followUp } : { available: false, reason: 'not_found' })
    assert.equal(!!next, !status, 'an answer without a figure says what to do')
  }
  await check(args, 'accepted')
  await check({ ...args, invoice: lost.id }, 'uncertain')
  await check({ ...args, stage: 1 }, 'no_record')
  await check({ ...args, invoice: randomUUID() }, null)
  for (const changes of [{ stage: 2 }, { stage: '1' }, { invoice: 'private' }, { stage: undefined }]) {
    assert.equal(errorCode(await call({ ...args, ...changes })), 'invalid_arguments')
  }
  // The MCP door strips undeclared arguments before invoking a read, tells the caller and audits their names.
  // This result has two closed forms, so the notice is a second text item.
  const injected = { ...args, send: true, recipient: 'private@example.test' }
  assert.ok(schemaErrors(tools[0].inputSchema, injected).length)
  const ignored = await call(injected)
  assert.deepEqual(ignored.result.structuredContent, { available: true, status: 'accepted', followUp: 'none' })
  assert.match(ignored.result.content[1].text, /does not take recipient, send\..*The tool takes invoice, stage\./)
  const audit = (await auditRows(agent)).rows.find(row => row.id === ignored.decision.id)
  assert.deepEqual(audit.ignored_arguments, ['recipient', 'send'])
  assert.deepEqual(audit.scopes, [scope])
  assert.equal((await call(args, { token: null })).status, 401)
  assert.equal((await call(args, { token: await accessToken(agent, { scope, iat: seconds() - 300, exp: seconds() - 60 }) })).status, 401)
  assert.equal((await call(args, { token: await accessToken(agent, { scope: 'read.reminder_plan' }) })).status, 403)
  assert.equal((await agent.tool('nectar.reminder.plan', { customer: first.customer }, grant)).status, 403)
  assert.deepEqual(await snapshot(), before)

  await h.advanceClock('2026-10-02T19:00:00Z')
  const discover = async stage => {
    const token = await accessToken(agent, { scope: 'read.reminder_due' })
    const { invoices } = (await agent.tool('nectar.reminder.due', {}, { token })).result.structuredContent
    const row = invoices.find(row => row.invoice === first.id)
    assert.deepEqual(row, { invoice: first.id, customer: first.customer, currency: 'USD', balanceCents: first.total_cents,
      dueDate: first.due_date, daysOverdue: 1, stage: 1, recordedStage: stage, next: 'check_delivery', hold: null, promisedThrough: null })
    return { invoice: row.invoice, stage: row.recordedStage }
  }
  await check(await discover(-3), 'accepted')
  const bounce = () => callback(h, 'email.bounced', delivery(first), '2026-09-29T12:00:00Z')
  const delivered = row => callback(h, 'email.delivered', delivery(row), sent)
  assert.equal(await callback(h, 'email.bounced', delivery(first), sent, { valid: false }), 401)
  assert.equal(await callback(h, 'email.bounced', delivery(first), sent, { to: [lost.email] }), 204)
  await check({ ...args, invoice: lost.id }, 'uncertain')
  assert.equal(await delivered(sibling), 204)
  await check({ ...args, invoice: sibling.id }, 'delivered')
  await check(args, 'accepted')
  assert.deepEqual(await Promise.all([bounce(), bounce()]), [204, 204])
  await check(args, 'bounced', 'open')
  await check(await discover(-3), 'bounced', 'open')
  const tasks = (await api('tasks')).filter(t => t.invoice_id === first.id)
  assert.equal(tasks.length, 1)
  await agent.adopt(heldPolicy())
  const held = await call()
  assert.equal(held.result.resultType, 'input_required')
  assert.equal(held.result.structuredContent, undefined)
  assert.equal((await agent.decideApproval(held)).body.approval.state, 'executed')
  const resume = { ...grant, requestState: held.result.requestState }
  await check(args, 'bounced', 'open', resume)
  await api('task.complete', { task: tasks[0].id, outcome: 'Synthetic private outcome' })
  await h.restart()
  assert.equal(await delivered(first), 204)
  assert.equal(await delivered(first), 204)
  assert.equal(await bounce(), 204)
  await check(args, 'delivered_and_bounced', 'done', resume)
  await agent.adopt(autonomousPolicy())
  await check({ ...args, invoice: lost.id }, 'uncertain')
  const human = await api('cadence.policy.prepare', { enabled: true, require_human: true, rules: [rule] })
  await api('cadence.policy.decide', { request: human.request, decision: 'approved', confirm_single: true })
  await api('cadence.run', {})
  const next = { ...args, stage: 1 }
  await check(next, 'not_attempted')
  const pending = (await api('cadences')).deliveries.find(d => d.invoice_id === first.id && d.stage === 1)
  assert.equal(pending.status, 'awaiting_approval')
  const { id, recipient, subject, body } = pending
  await api('cadence.approve', { delivery: id, recipient, subject, body })
  await check(next, 'not_attempted')
  let inFlight
  h.mailResponses.push({ to: first.email, status: 200, body: { id: 'synthetic-next' },
    get waitFor() {
      inFlight = call(next)
      return inFlight
    },
  })
  await api('cadence.run', {})
  assert.deepEqual((await inFlight).result.structuredContent, { available: true, status: 'uncertain', followUp: 'none' })
  await check(next, 'accepted')
  await check(await discover(1), 'accepted')
  // An ordinary delivery followed by a later bounce must keep both facts too.
  assert.equal(await bounce(), 204)
  assert.equal(await callback(h, 'email.bounced', delivery(sibling), '2026-10-02T18:00:00Z'), 204)
  await check({ ...args, invoice: sibling.id }, 'delivered_and_bounced', 'open')
  const planGrant = { token: await accessToken(agent, { scope: 'read.reminder_plan' }) }
  const plan = async () => (await agent.tool('nectar.reminder.plan', { customer: first.customer }, planGrant)).result.structuredContent
  const overdue = await plan()
  assert.deepEqual(overdue, { available: true, currency: 'USD', balanceCents: first.total_cents + sibling.total_cents,
    overdue: [first, sibling].map(row => ({ dueDate: row.due_date, daysOverdue: 1, balanceCents: row.total_cents, cause: 'unknown' })) })
  const after = await snapshot()
  assert.equal(after.tasks.filter(t => t.invoice_id === first.id).length, 1)
  assert.equal(after.invoice.balanceCents, first.total_cents)
  const native = after.report.deliveries.find(d => d.id === delivery(first).id)
  assert.deepEqual([native.delivered_at, native.bounced_at, native.bounce_task_id, native.bounce_task_status],
    [Date.parse(sent), Date.parse('2026-09-29T12:00:00Z'), tasks[0].id, 'done'])
  await check(args, 'delivered_and_bounced', native.bounce_task_status)
  await check(next, 'accepted')
  await check({ ...args, invoice: lost.id }, 'uncertain')
  assert.deepEqual(await snapshot(), after)
  if (base) {
    await agent.adopt(heldPolicy())
    const pending = await call()
    assert.equal(pending.result.resultType, 'input_required')
    const retired = grant
    const revoked = { agents: [], consents: [consent] }
    await agent.adopt(autonomousPolicy(), { revoked })
    const closed = await agent.decideApproval(pending)
    assert.deepEqual([closed.status, closed.body.approval.state, closed.body.approval.code], [200, 'refused', 'approval_authority_lost'])
    assert.equal((await call()).status, 401)
    assert.equal((await call(args, resume)).status, 401)
    const checkRetired = async () => {
      assert.equal((await agent.mcp('tools/list', {}, retired)).status, 401)
      const row = await h.database.prepare('SELECT envelope FROM agent_door_state').first()
      assert.deepEqual(JSON.parse(row.envelope).revoked, revoked)
      const approval = await agent.personJson('/agents/api/approvals/' + pending.result._meta['com.runeditrun/approval'].id)
      assert.equal(approval.approval.state, 'refused')
    }
    await h.restart(undefined, base)
    await checkRetired()
    grant = { token: await accessToken(agent, { scope }) }
    await checkBase()
    assert.deepEqual(await plan(), overdue)
    assert.deepEqual(await snapshot(), after)
    await h.restart(undefined, 'dist/server')
    await checkRetired()
    assert.equal((await call(args, resume)).status, 401)
    console.log('Closed delivery hold and revoked consent retained through rollback. Native evidence, tasks and plan unchanged.')
  }
  await check(args, 'delivered_and_bounced', 'done')
  assert.deepEqual(await plan(), overdue)
  assert.deepEqual(await snapshot(), after)
  await h.advanceClock('2026-10-16T19:00:00Z')
  await api('cadence.run', {})
  const report = await api('cadences')
  assert.ok(report.escalations.some(e => e.invoice_id === first.id))
  assert.ok(report.deliveries.some(d => d.invoice_id === first.id && d.stage === 7 && d.status === 'superseded'))
  await check({ ...args, stage: 7 }, 'not_attempted')
  await check({ ...args, stage: 15 }, 'not_attempted')

  const erase = await api('erasure.request', { customer: first.customer })
  await api('erasure.verify', { request: erase.id, reason: 'Synthetic verification', evidence: file('proof.txt', 'Synthetic', 'text/plain') })
  await api('erasure.approve', { request: erase.id, confirm: true })
  await h.restart()
  await check(args, null)
  await check({ ...args, invoice: sibling.id }, null)
  await check({ ...args, invoice: lost.id }, 'uncertain')
  await agent.adopt({ ...autonomousPolicy(), rules: [{ id: 'standard', class: 'standard', do: 'autonomous' }] })
  assert.equal(errorCode(await call()), 'policy_unset')
  await agent.adopt({ ...autonomousPolicy(), rules: [{ id: 'deny', class: 'sensitive', do: 'blocked' }] })
  assert.equal(errorCode(await call()), 'policy_blocked')
  await agent.adopt(autonomousPolicy(), { paused: true })
  assert.equal(errorCode(await call()), 'agents_paused')
  await agent.adopt(autonomousPolicy(), { revoked: { agents: [], consents: [consent, agent.consent] } })
  await h.restart()
  assert.equal((await call()).status, 401)
  assert.deepEqual(agent.points.filter(point => !point.ok), [])
  console.log('Signed cadence delivery, linked bounce follow-up, current policy and erasure passed', args)
}
