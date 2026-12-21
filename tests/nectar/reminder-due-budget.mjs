import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { auditRows } from '../../src/modules/agent-door/conformance/audit-rows.mjs'
import { accessToken, autonomousPolicy, heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { pairedAgent } from './billing-summary.mjs'
import { issued } from './cadences.mjs'
export { harnessOptions } from './reminder-delivery.mjs'

const name = 'nectar.reminder.due', scope = 'read.reminder_due'
const policy = { ...autonomousPolicy(), rules: [
  { id: 'five', seed: 'nectar', class: 'sensitive', max_per_day: 5, do: 'autonomous' },
  { id: 'stop', class: '*', do: 'blocked' },
] }

// Each traversal has a fresh installation and the same company-wide ceiling.
export const reminderPairsFlow = (h, owner) => traverse(h, owner, 2, [2, 2, 1])
export const reminderSinglesFlow = (h, owner) => traverse(h, owner, 1, [1, 1, 1, 1, 1])
export const reminderFiveFlow = (h, owner) => traverse(h, owner, 5, [5])

async function setup(h, owner) {
  const agent = await pairedAgent(h, owner)
  const token = await accessToken(agent, { scope })
  const call = (args, options) => agent.tool(name, args, { token, ...options })
  const expected = []
  for (let i = 0; i < 5; i++) expected.push((await issued(h, owner, 'daily-' + i)).id)
  expected.sort()
  await h.advanceClock('2026-10-02T07:00:00Z')
  const mails = h.mails.length, before = await h.api('ageing', owner)
  assert.deepEqual(before.invoices.map(row => row.id).sort(), expected)
  await agent.adopt(policy)
  return { agent, call, expected, mails, before }
}

async function traverse(h, owner, limit, sizes) {
  const { agent, call, expected, mails, before } = await setup(h, owner)
  const seen = [], decisions = new Map()
  const blocked = answer => {
    assert.equal(errorCode(answer), 'policy_blocked')
    assert.equal(answer.result.structuredContent, undefined)
    assert.equal(answer.result._meta['com.runeditrun/receipt'], undefined)
    assert.ok(expected.every(id => !JSON.stringify(answer.body).includes(id)))
    assert.deepEqual(answer.decision.classes, [
      { class: 'sensitive', facts: {}, do: 'blocked', rule: 'stop' },
    ])
    decisions.set(answer.decision.id, { used: 5, size: 1, code: 'policy_blocked' })
  }
  let cursor
  for (const size of sizes) {
    const args = cursor ? { limit, cursor } : { limit }
    const used = seen.length
    // Let two signed calls compete for the fifth record. A single winning
    // reservation must be visible before the second policy decision.
    const answers = limit === 1 && used === 4 ? await Promise.all([call(args), call(args)]) : [await call(args)]
    const answer = answers.find(item => !errorCode(item)) ?? answers[0]
    console.log('Sensitive page', { limit, used, measure: answer.decision?.classes[0]?.facts.measure, code: errorCode(answer) })
    assert.equal(errorCode(answer), null)
    const page = answer.result.structuredContent
    assert.equal(page.invoices.length, size)
    assert.deepEqual(answer.decision.classes, [
      { class: 'sensitive', facts: { kind: 'reminder_due', measure: size }, do: 'autonomous', rule: 'five' },
    ])
    decisions.set(answer.decision.id, { size, used, code: null })
    if (answers.length === 2) blocked(answers.find(item => item !== answer))
    seen.push(...page.invoices.map(row => row.invoice))
    cursor = page.nextCursor
    if (seen.length < 5) assert.ok(cursor)
    else assert.equal(cursor, null)
    if (used === 0) await h.restart()
  }
  assert.deepEqual(seen, expected)
  blocked(await call({ limit: 1 }, { token: await accessToken(agent, { scope, consent: randomUUID() }) }))
  assert.deepEqual(await h.api('ageing', owner), before)
  assert.equal(h.mails.length, mails)
  const { rows, differs } = await auditRows(agent)
  assert.equal(differs, 0)
  assert.equal(rows.length, sizes.length + (limit === 1 ? 2 : 1))
  assert.deepEqual(rows.filter(row => row.outcome === 'done').map(row => row.classes[0].facts.measure), sizes)
  assert.equal((await h.database.prepare('SELECT COUNT(*) AS n FROM agent_door_usage').first()).n, sizes.length)
  const records = await h.database.prepare(`SELECT a.id, u.classes,
    json_extract(a.evidence,'$.usage."five:sensitive"') AS used
    FROM agent_door_audit a LEFT JOIN agent_door_usage u ON u.decision_id=a.id ORDER BY a.sequence`).all()
  for (const [i, row] of rows.entries()) {
    const { id, classes, used } = records.results[i]
    assert.equal(row.tool, name)
    assert.equal(id, row.id)
    const decision = decisions.get(id)
    assert.deepEqual([row.code, row.outcome, used], [decision.code, decision.code ? 'refused' : 'done', decision.used])
    assert.deepEqual(row.classes, [{ class: 'sensitive', facts: { kind: 'reminder_due', measure: decision.size } }])
    assert.deepEqual(JSON.parse(classes), decision.code ? null : row.classes)
  }
  assert.deepEqual(agent.points.filter(point => !point.ok), [])
}

// Run explicitly with a saved 0.1.21 dist/server on the same disposable D1.
export async function reminderUpgradeFlow(h, owner) {
  const previous = process.env.NECTAR_DUE_PREVIOUS
  assert.ok(previous, 'Set NECTAR_DUE_PREVIOUS to the absolute path of the 0.1.21 Worker')
  const { agent, call, expected, mails, before } = await setup(h, owner)
  await h.restart(undefined, previous)
  const first = (await call({ limit: 2 })).result.structuredContent
  const second = (await call({ limit: 2, cursor: first.nextCursor })).result.structuredContent
  const last = { limit: 2, cursor: second.nextCursor }
  const denied = await call(last)
  assert.deepEqual([errorCode(denied), denied.decision.classes[0].facts.measure], ['policy_blocked', 2])
  await h.restart(undefined, 'dist/server')
  const third = (await call(last)).result.structuredContent
  assert.deepEqual([...first.invoices, ...second.invoices, ...third.invoices].map(row => row.invoice), expected)
  assert.equal(third.nextCursor, null)
  assert.equal(errorCode(await call({ limit: 1 })), 'policy_blocked')
  const usage = async () => (await h.database.prepare(`SELECT json_extract(classes,'$[0].facts.measure') AS n
    FROM agent_door_usage ORDER BY rowid`).all()).results.map(row => row.n)
  assert.deepEqual(await usage(), [2, 2, 1])

  // Neither a pending request nor an executed receipt from before page
  // evidence was bound can confer access through the upgraded reader.
  await h.restart(undefined, previous)
  await agent.adopt(heldPolicy())
  const args = { limit: 1 }, pending = await call(args), approved = await call(args)
  assert.equal((await agent.decideApproval(approved)).body.approval.state, 'executed')
  await h.restart(undefined, 'dist/server')
  assert.equal((await agent.decideApproval(pending)).body.approval.code, 'approval_evidence_changed')
  const replay = { requestState: approved.result.requestState }
  const withheld = await call(args, replay)
  assert.equal(errorCode(withheld), 'approval_evidence_changed')
  assert.equal(withheld.result.structuredContent, undefined)
  await agent.adopt(policy, { revoked: { agents: [], consents: [agent.consent] } })
  for (const directory of [previous, 'dist/server']) {
    await h.restart(undefined, directory)
    assert.equal((await call(args, replay)).status, 401)
    assert.equal((await call(last)).status, 401)
    assert.deepEqual(await usage(), [2, 2, 1, 1])
    assert.deepEqual(await h.api('ageing', owner), before)
    assert.equal(h.mails.length, mails)
  }
  assert.equal((await auditRows(agent)).differs, 0)
  assert.deepEqual(agent.points.filter(point => !point.ok), [])
  console.log('Retained the cursor, daily usage, revocation and native balances across both Worker changes.')
}
