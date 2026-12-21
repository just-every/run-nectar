import assert from 'node:assert/strict'
import { auditRows } from '../../src/modules/agent-door/conformance/audit-rows.mjs'
import { autonomousPolicy, heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { APPROVAL, errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { listEvents } from '../../src/modules/agent-door/events.ts'
import { operatorAuthPeople } from '../../src/modules/agent-door/operator-people.ts'

export const facts = measure => ({ kind: 'reminder_due', measure })
const classes = size => [{ class: 'sensitive', facts: facts(size) }]
export const path = answer => '/agents/api/approvals/' + answer.result._meta[APPROVAL].id
export const resume = answer => ({ requestState: answer.result.requestState })

export function withheld(answer) {
  assert.equal(answer.result?.structuredContent, undefined)
  assert.equal(answer.result?._meta?.['com.runeditrun/receipt'], undefined)
  assert.doesNotMatch(JSON.stringify(answer.body), /measure|reminder_due|"invoices?"|"customer"|balanceCents|nextCursor|businessAuthority|tokenId/i)
}

export async function counts(h, agent, call, page, legacy) {
  const checks = new Map(), holds = [], responses = new Map()
  function hidden(answer, size, action, rule) {
    withheld(answer)
    assert.deepEqual(answer.decision.classes, [{ class: 'sensitive', facts: {}, do: action, rule }])
    checks.set(answer.decision.id, size)
    // Also catch counts in free text. Only RPC IDs, generated handles and
    // deadlines can vary between otherwise identical decisions.
    const { id, ...message } = answer.body
    assert.ok(Number.isInteger(id))
    let wire = JSON.stringify(message).replaceAll(answer.decision.id, '<decision>')
    const handle = answer.result._meta[APPROVAL]
    if (handle) {
      assert.equal(new Date(handle.expires_at).toISOString(), handle.expires_at)
      wire = wire.replaceAll(handle.id, '<approval>').replaceAll(answer.result.requestState, '<request>')
        .replaceAll(handle.expires_at, '<deadline>')
    }
    const code = errorCode(answer) ?? answer.result.resultType
    if (responses.has(code)) assert.equal(wire, responses.get(code))
    responses.set(code, wire)
  }
  await agent.adopt(heldPolicy())
  for (const size of [1, 3]) {
    const held = await call(size)
    holds.push({ size, hold: held })
    const pending = await call(size, resume(held))
    for (const answer of [held, pending]) {
      assert.equal(answer.result.resultType, 'input_required')
      assert.equal(path(answer), path(held))
      hidden(answer, size, 'approval', 'all')
    }
    const { approval } = await agent.personJson(path(held))
    assert.equal(approval.decision_id, held.decision.id)
    assert.deepEqual(approval.classes, classes(size))
    const rejected = await agent.decideApproval(held, 'reject')
    assert.equal(rejected.body.approval.state, 'rejected')
    const retry = await call(size, resume(held))
    assert.equal(errorCode(retry), 'approval_rejected')
    hidden(retry, size, 'approval', 'all')
  }
  const approved = await call(3)
  hidden(approved, 3, 'approval', 'all')
  const decision = await agent.decideApproval(approved)
  assert.equal(decision.body.approval.state, 'executed')
  assert.deepEqual(decision.heldDecision.classes[0].facts, facts(3))
  await h.restart()
  const released = await call(3, resume(approved))
  assert.deepEqual(released.result.structuredContent, page)
  assert.deepEqual(released.decision.classes[0].facts, facts(3))
  const receipt = released.result._meta['com.runeditrun/receipt']
  assert.equal(receipt.decision_id, approved.decision.id)
  assert.deepEqual(receipt.decision.classes, decision.heldDecision.classes)

  await agent.adopt({ ...autonomousPolicy(), rules: [{ id: 'block', class: '*', do: 'blocked' }] })
  for (const { size, hold: held } of holds) {
    for (const options of [{}, resume(held)]) {
      const blocked = await call(size, options)
      assert.equal(errorCode(blocked), 'policy_blocked')
      hidden(blocked, size, 'blocked', 'block')
    }
  }
  const { rows, differs } = await auditRows(agent)
  assert.equal(differs, 0)
  for (const [id, size] of checks) assert.deepEqual(rows.find(row => row.id === id).classes, classes(size))
  const done = rows.filter(row => row.outcome === 'done')
  assert.equal(done.length, 3, 'review plus one execution on each Worker')
  const usage = await h.database.prepare('SELECT decision_id,classes FROM agent_door_usage ORDER BY rowid').all()
  assert.deepEqual(usage.results.map(row => [row.decision_id, JSON.parse(row.classes)]),
    done.map(row => [row.id, classes(3)]))
  await events(h, agent, [...legacy, ...holds, { hold: approved, size: 3 }])
  console.log('Pending, rejected, blocked and retry facts empty for 1 and 3. Owner evidence, usage and authorized page matched.')
}

async function events(h, agent, holds) {
  // CORE deliberately has no event feed. Check its actual refusal first.
  const refused = await agent.tool('nectar.events.list', {})
  assert.equal(errorCode(refused), 'capability_not_declared')
  withheld(refused)

  // Separately check the upstream reader on those same retained rows. No
  // new route or capability. Reuse a real saved principal and native session.
  const db = h.database, origin = h.origin
  const people = operatorAuthPeople({ db, session: async () => (await h.raw('/auth/session', { cookie: agent.person.cookie })).json() })
  const { principal } = JSON.parse(await db.prepare('SELECT saved FROM agent_door_approvals WHERE id=?')
    .bind(holds[0].hold.result._meta[APPROVAL].id).first('saved'))
  const person = await people.session(new Request(origin))
  assert.equal(person.id, principal.person.id)
  const { events } = await listEvents({ options: { db, origin, people } }, { ...principal, person }, undefined, 200)
  const retained = (await db.prepare('SELECT event FROM agent_door_events ORDER BY sequence').all()).results.map(row => JSON.parse(row.event))
  for (const { hold, size, pendingOnly } of holds) {
    const saved = retained.filter(row => row.decision_id === hold.decision.id)
    assert.deepEqual(saved.map(row => row.type), pendingOnly ? ['approval.pending'] : ['approval.pending', 'approval.decided'])
    for (const row of saved) {
      assert.deepEqual(row.classes, classes(size))
      const visible = events.find(event => event.id === row.id)
      assert.deepEqual(visible, { ...row, classes: [{ class: 'sensitive' }] })
      assert.doesNotMatch(JSON.stringify(visible), /facts|measure|reminder_due/)
    }
  }
}
