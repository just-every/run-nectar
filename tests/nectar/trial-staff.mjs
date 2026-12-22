import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { accessToken, autonomousPolicy, heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { auditRows } from '../../src/modules/agent-door/conformance/audit-rows.mjs'
import { APPROVAL, ERROR, errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { holdPolicy } from './billing-link-lifetime.mjs'
import { args, scope, tool, trialLab, versions } from './trial-staff-lab.mjs'
import { withdrawal } from './trial-staff-withdrawal.mjs'

import { harnessOptions as delegated } from './delegated-reads.mjs'
import { coreMigrations } from './harness.mjs'
export { businessTimezone } from './delegated-reads.mjs'

const base = process.env.NECTAR_STAFF_HOLD_BASE
const migrations = base ? await coreMigrations() : []
const cut = migrations.findIndex(row => row.name === '0181_agent_review_version.sql')
export function harnessOptions() {
  if (!base) return delegated()
  assert.ok(cut > 0)
  return { ...delegated(), serverDirectory: base, applyMigrations: migrations.slice(0, cut) }
}

const counts = h => h.database.prepare(`SELECT
  (SELECT count(*) FROM agent_door_approvals) holds,
  (SELECT count(*) FROM agent_door_usage) used`).first()

function preflight(answer) {
  assert.equal(answer.status, 200)
  assert.equal(errorCode(answer), 'trial_approver_unavailable')
  const { result } = answer
  assert.equal(result.isError, true)
  assert.equal(result.structuredContent, undefined)
  assert.equal(result.requestState, undefined)
  assert.equal(result._meta[APPROVAL], undefined)
  assert.equal(result._meta[ERROR].approval, undefined)
  const { message, next } = JSON.parse(result.content[0].text)
  assert.match(message, /native approval/)
  assert.match(next, /role:owner/)
  assert.match(next, /without requestState/)
}

async function retainedHolds(h, { reader, finance, owner, agent, hold, expected }) {
  await agent.adopt(holdPolicy)
  const control = await hold(reader), retained = await hold(reader)
  assert.equal((await agent.decideApproval(control.answer)).body.approval.state, 'executed')
  assert.deepEqual((await control.resume()).result.structuredContent, expected)
  await agent.adopt(heldPolicy())
  const legacy = []
  for (const who of [reader, finance]) for (const version of versions) {
    const held = await hold(who, version)
    assert.equal((await h.raw(held.path, { cookie: who.cookie })).status, 401)
    assert.equal((await h.raw(held.path, { cookie: owner })).status, 403)
    legacy.push({ held, who })
  }
  const before = await counts(h)
  await h.restart(undefined, 'dist/server')
  for (const { statements } of migrations.slice(cut)) {
    await h.database.batch(statements.map(sql => h.database.prepare(sql)))
  }
  const closed = (await agent.decideApproval(retained.answer)).body.approval
  assert.deepEqual([closed.state, closed.code], ['refused', 'approval_unbound'])
  assert.equal((await agent.personJson(control.path)).approval.state, 'executed')
  assert.equal(errorCode(await control.resume()), 'approval_unbound')
  for (const { held, who } of legacy) {
    assert.equal((await h.raw(held.path, { cookie: who.cookie })).status, 401)
    assert.equal((await h.raw(held.path, { cookie: owner })).status, 403)
    const retry = await held.resume()
    assert.equal(errorCode(retry), 'approval_unbound')
    assert.equal(retry.result.structuredContent, undefined)
    assert.equal(retry.result._meta['com.runeditrun/receipt'], undefined)
  }
  assert.deepEqual(await counts(h), before)
  console.log('Migrated owner and sponsor holds closed unbound. Earlier execution and usage retained.')
}

async function sponsorDecision(h, lab, held) {
  const { agent, finance, peer, owner, expected } = lab
  const cookie = finance.cookie
  const page = await h.page(held.page, cookie)
  assert.match(page, /data-approval-action="approve"/)
  assert.match(page, /data-approval-action="reject"/)
  assert.match(page, /2026-11-01/)
  for (const other of [owner, peer.cookie, undefined]) {
    assert.doesNotMatch(await (await h.raw(held.page, { cookie: other })).text(), /<[^>]+ data-approval-(summary|action)|2026-11-01/)
  }
  const { approval } = await (await h.raw(held.path, { cookie })).json()
  assert.deepEqual([approval.id, approval.tool, approval.decision_id, approval.revision, approval.approvers],
    [held.id, tool, held.decision.id, held.decision.revision, ['sponsor']])
  assert.equal(approval.prepared_by.for.id, finance.operatorId)
  assert.deepEqual(approval.summary.arguments, args)
  const body = { revision: approval.revision, summary_sha256: approval.summary_sha256 }
  const before = await counts(h)
  for (const path of ['approvals', 'agents', 'state', 'audit', 'reviews', 'policy']) {
    assert.equal((await h.raw('/agents/api/' + path, { cookie })).status, 401)
  }
  assert.doesNotMatch(await h.page('/agents', cookie), /data-agents-state|data-approval-id/)
  assert.equal((await h.raw('/agents/api/pause', { cookie, body: { paused: true } })).status, 401)
  for (const session of [{ cookie: owner }, { cookie: peer.cookie }, {}, { bearer: finance.token }, { cookie, bearer: finance.token }]) {
    const status = session.bearer || session.cookie === owner ? 403 : 401
    assert.equal((await h.raw(held.path, session)).status, status)
    for (const action of ['approve', 'reject']) {
      assert.equal((await h.raw(held.path + '/' + action, { ...session, body })).status, status)
    }
  }
  const approve = options => h.raw(held.path + '/approve', { cookie, body, ...options })
  assert.equal((await approve({ headers: { origin: 'https://elsewhere.example.test' } })).status, 403)
  for (const [changes, code] of [[{ revision: body.revision + 1 }, 'revision_conflict'], [{ summary_sha256: '0'.repeat(64) }, 'approval_summary_mismatch']]) {
    const denied = await approve({ body: { ...body, ...changes } })
    assert.equal(denied.status, 409)
    assert.equal((await denied.json()).code, code)
  }
  assert.deepEqual(await counts(h), before)
  assert.equal((await held.resume()).result.requestState, held.answer.result.requestState)
  const result = (await (await approve()).json()).approval
  assert.equal(result.state, 'executed')
  assert.deepEqual(result.approvals.map(mark => [mark.ref, mark.person]), [['sponsor', finance.operatorId]])
  assert.deepEqual((await (await approve()).json()).approval, result)
  const replay = await held.resume()
  assert.deepEqual(replay.result.structuredContent, expected)
  assert.deepEqual(replay.result._meta['com.runeditrun/receipt'].approved_by, [finance.operatorId])
  const { rows, differs } = await auditRows(agent, { agents: [finance.claims.act.sub] })
  assert.equal(differs, 0)
  const done = rows.filter(row => row.decision_id === held.decision.id && row.outcome === 'done')
  assert.equal(done.length, 1)
  assert.deepEqual([done[0].sponsor.id, done[0].scopes, done[0].approval], [finance.operatorId, [scope], { id: held.id, by: [finance.operatorId] }])
  assert.deepEqual(await counts(h), { ...before, used: before.used + 1 })
  const changed = await accessToken(agent, { ...finance.claims, consent: randomUUID() })
  // A later key carries a consent of its own and collects the same approved read.
  assert.deepEqual((await held.resume({ token: changed })).result.structuredContent, expected)
  assert.equal(errorCode(await agent.tool(tool, { ...args, to: '2026-11-03' },
    { token: finance.token, requestState: held.answer.result.requestState })), 'invalid_arguments')
}

async function policyControls(h, lab) {
  const { agent, finance, reader, hold, call, expected } = lab
  const rule = heldPolicy().rules[0]
  const stale = await hold(finance)
  await agent.adopt(autonomousPolicy())
  const retry = await stale.resume()
  assert.equal(errorCode(retry), 'approval_evidence_changed')
  assert.equal(retry.result.requestState, undefined)
  assert.equal(retry.result.structuredContent, undefined)
  assert.equal((await h.raw(stale.path, { cookie: finance.cookie })).status, 401)
  for (const approver of [['role:editor'], ['person:' + finance.member.id], ['sponsor', 'role:owner']]) {
    await agent.adopt({ ...heldPolicy(), rules: [{ ...rule, approver }] })
    const before = await counts(h)
    preflight(await call(finance))
    assert.deepEqual(await counts(h), before)
  }
  // A scoped rule wins for the last available measure, then the default applies.
  const { used } = await counts(h)
  await agent.adopt({ ...autonomousPolicy(), rules: [rule, { id: 'last', class: 'sensitive', seed: 'nectar',
    do: 'autonomous', max_per_day: used + 1 }] })
  assert.deepEqual((await call(reader)).result.structuredContent, expected)
  preflight(await call(reader))
  await agent.adopt({ ...heldPolicy(), rules: [rule, { id: 'no', class: 'sensitive', do: 'blocked' }] })
  assert.equal(errorCode(await call(reader)), 'policy_blocked')
  await agent.adopt(holdPolicy)
  for (const who of [reader, finance]) {
    const ownerOnly = await hold(who)
    assert.equal((await h.raw(ownerOnly.path, { cookie: who.cookie })).status, 401)
    const { approval } = await agent.personJson(ownerOnly.path)
    assert.deepEqual(approval.approvers, ['role:owner'])
    const { revision, summary_sha256 } = approval
    assert.equal((await h.raw(ownerOnly.path + '/approve', { cookie: who.cookie, body: { revision, summary_sha256 } })).status, 401)
    assert.equal((await agent.decideApproval(ownerOnly.answer)).body.approval.state, 'executed')
    assert.deepEqual((await ownerOnly.resume()).result.structuredContent, expected)
  }
  await agent.adopt(heldPolicy())
  const retired = { token: await accessToken(agent, { ...finance.claims, act: { sub: randomUUID(), name: 'Former manager' } }) }
  const pending = await hold(retired)
  const { approval } = await (await h.raw(pending.path, { cookie: finance.cookie })).json()
  const revoke = '/agents/api/agents/' + approval.prepared_by.agent.id + '/revoke'
  assert.equal((await agent.personRequest(revoke, { method: 'POST' })).status, 200)
  assert.equal((await pending.resume()).status, 401)
  assert.equal((await h.raw(pending.path, { cookie: finance.cookie })).status, 401)
  const body = { revision: approval.revision, summary_sha256: approval.summary_sha256 }
  assert.equal((await h.raw(pending.path + '/approve', { cookie: finance.cookie, body })).status, 401)
  const other = await agent.tool('nectar.retention.month', { period: '2026-09' },
    { token: await accessToken(agent, { ...finance.claims, scope: 'read.retention_month' }) })
  assert.equal(other.result.resultType, 'input_required')
  assert.equal((await h.raw('/agents/api/approvals/' + other.result._meta[APPROVAL].id, { cookie: finance.cookie })).status, 401)
}

export async function trialStaffFlow(h, owner) {
  const lab = await trialLab(h, owner)
  const { reader, finance, agent, hold, call } = lab
  if (base) await retainedHolds(h, lab)
  const eligible = await hold(finance)
  assert.deepEqual(eligible.decision.classes[0].facts, {})
  await h.restart()
  const before = await counts(h)
  for (const version of versions) preflight(await call(reader, { version }))
  assert.deepEqual(await counts(h), before)
  const { rows } = await auditRows(agent, { agents: [reader.claims.act.sub] })
  assert.equal(rows.filter(row => row.outcome === 'refused' && row.code === 'trial_approver_unavailable' && !row.approval).length,
    versions.length)
  await sponsorDecision(h, lab, eligible)
  for (const version of versions) await sponsorDecision(h, lab, await hold(finance, version))
  console.log('Verified native decisions, attribution, usage and retries on', versions.join(', '))
  await policyControls(h, lab)
  await withdrawal(h, lab, base)
  assert.deepEqual(agent.points.filter(point => !point.ok), [])
}
