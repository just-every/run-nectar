import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { accessToken, autonomousPolicy, heldPolicy, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { auditRows } from '../../src/modules/agent-door/conformance/audit-rows.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { file } from './harness.mjs'

const approvalPath = held => '/agents/api/approvals/' + held.result._meta['com.runeditrun/approval'].id
const resume = held => ({ requestState: held.result.requestState })
const refused = (answer, code) => {
  assert.equal(errorCode(answer), code)
  assert.equal(answer.result?.structuredContent, undefined)
  assert.equal(answer.result?._meta?.['com.runeditrun/receipt'], undefined)
  for (const item of answer.decision?.classes ?? []) assert.deepEqual(item.facts, {})
}

async function usage(h) {
  const { results } = await h.database.prepare(`SELECT u.decision_id,u.classes FROM agent_door_usage u
    JOIN agent_door_audit a ON a.id=u.decision_id WHERE json_extract(a.row,'$.tool')='nectar.retention.month'
    ORDER BY u.rowid`).all()
  for (const row of results) assert.deepEqual(JSON.parse(row.classes), [{ class: 'sensitive', facts: { kind: 'retention_month', measure: 1 } }])
  return results.map(row => row.decision_id)
}

async function policy(h, { agent, call, args, read, scope }, march) {
  // The shared daily budget includes other sensitive reads on this installation.
  const used = (await h.database.prepare(`SELECT COALESCE(SUM(json_extract(classes,'$[0].facts.measure')),0) AS n
    FROM agent_door_usage WHERE json_extract(classes,'$[0].class')='sensitive'`).first()).n
  await agent.adopt({ ...autonomousPolicy(), rules: [
    { id: 'one-more', seed: 'nectar', class: 'sensitive', max_per_day: used + 1, do: 'autonomous' },
    { id: 'block', class: '*', do: 'blocked' },
  ] })
  const last = await call()
  assert.deepEqual(last.result.structuredContent, march)
  assert.equal(last.decision.classes[0].rule, 'one-more')
  assert.equal((await usage(h)).at(-1), last.decision.id)
  refused(await call(), 'policy_blocked')
  await agent.adopt({ ...autonomousPolicy(), rules: [{ id: 'standard', class: 'standard', do: 'autonomous' }] })
  refused(await call(), 'policy_unset')
  await agent.adopt(heldPolicy())
  // The policy in force at the yes decides: a newer revision alone keeps the request.
  const waiting = await call()
  await agent.adopt(heldPolicy())
  assert.equal((await agent.decideApproval(waiting)).body.approval.state, 'executed')
  assert.deepEqual(await read(args.period, resume(waiting)), march)
  const before = await usage(h)
  const rejected = await call()
  assert.equal((await agent.decideApproval(rejected, 'reject')).body.approval.state, 'rejected')
  refused(await call(args, resume(rejected)), 'approval_rejected')
  const approved = await call()
  assert.equal(approved.result.resultType, 'input_required')
  assert.equal(approved.result.structuredContent, undefined)
  assert.deepEqual(await usage(h), before)
  const { approval } = await agent.personJson(approvalPath(approved))
  assert.deepEqual(approval.summary.arguments, args)
  assert.equal(approval.summary.nativeTarget.kind, 'retention_month')
  assert.match(approval.summary.nativeTarget.id, /^[0-9a-f]{64}$/)
  assert.doesNotMatch(JSON.stringify(approval.summary), /customer|private|subscription|mrrCents|href/i)
  assert.equal((await agent.decideApproval(approved)).body.approval.state, 'executed')
  const charged = await usage(h)
  assert.equal(charged.length, before.length + 1)
  const execution = (await auditRows(agent)).rows.find(row => row.id === charged.at(-1))
  assert.deepEqual([execution.outcome, execution.decision_id, execution.resource], ['done', approved.decision.id, approval.summary.nativeTarget])
  await h.restart()
  assert.deepEqual(await read(args.period, resume(approved)), march)
  refused(await call({ period: '2026-02' }, resume(approved)), 'invalid_arguments')
  // A later key carries a consent of its own and collects the same approved read.
  assert.deepEqual(await read(args.period, { ...resume(approved), token: await accessToken(agent, { scope, consent: randomUUID() }) }), march)
  assert.deepEqual(await usage(h), charged)
  await agent.adopt(autonomousPolicy(), { paused: true })
  refused(await call(args, resume(approved)), 'agents_paused')
  await agent.adopt({ ...autonomousPolicy(), rules: [{ id: 'deny', class: '*', do: 'blocked' }] })
  refused(await call(), 'policy_blocked')
  refused(await call(args, resume(approved)), 'approval_authority_lost')
  await agent.adopt(heldPolicy())
  refused(await call(args, resume(approved)), 'approval_authority_lost')
  assert.deepEqual(await usage(h), charged)
}

export async function retentionControls(h, lab, a, march, reconcile) {
  const { agent, api, call, read, args, state } = lab
  const initial = await state()
  await policy(h, lab, march)
  assert.deepEqual(await state(), initial)
  const changed = async (change) => {
    const granted = await call(), pending = await call()
    assert.equal((await agent.decideApproval(granted)).body.approval.state, 'executed')
    assert.deepEqual(await read(args.period, resume(granted)), march)
    const charged = await usage(h)
    await change()
    await h.restart()
    const { approval } = (await agent.decideApproval(pending)).body
    assert.deepEqual([approval.state, approval.code], ['refused', 'approval_evidence_changed'])
    for (const previous of [pending, granted]) refused(await call(args, resume(previous)), 'approval_evidence_changed')
    assert.deepEqual(await usage(h), charged)
  }
  // New operands and identical figures must still invalidate a held decision.
  await changed(() => a.start('2026-03-01', { trial_end: '2026-04-10' }))
  const unchanged = await call()
  assert.equal((await agent.decideApproval(unchanged)).body.approval.state, 'executed')
  assert.deepEqual(await reconcile(lab, args.period, resume(unchanged)), march)
  await changed(async () => {
    const { id } = await api('erasure.request', { customer: a.customer })
    await api('erasure.verify', { request: id, reason: 'Synthetic verification', evidence: file('proof.txt', 'Synthetic', 'text/plain') })
    await api('erasure.approve', { request: id, confirm: true })
  })
  const current = await call(), withdrawn = await call()
  assert.equal((await agent.decideApproval(current)).body.approval.state, 'executed')
  const reduced = await reconcile(lab, args.period, resume(current))
  assert.deepEqual([reduced.openingCustomers, reduced.payingCustomers, reduced.closingMrrCents, reduced.expansionMrrCents], [2, 3, 10002, 0])
  await withdraw(h, lab, current, withdrawn, reduced)
}

async function withdraw(h, { agent, args, api, call, grant, list, consent, scope, state, base, read }, current, pending, reduced) {
  const revoked = { agents: [], consents: [consent] }
  await agent.adopt(autonomousPolicy(), { revoked })
  assert.equal((await agent.decideApproval(pending)).body.approval.code, 'approval_authority_lost')
  const retained = await state(), reservations = await usage(h)
  const fresh = { token: await accessToken(agent, { scope, consent: randomUUID() }) }
  const revokedRevenue = { token: await accessToken(agent, { scope: 'read.revenue_month', consent }) }
  const check = async () => {
    assert.equal((await agent.mcp('tools/list', {}, grant)).status, 401)
    assert.equal((await agent.tool('nectar.revenue.month', args, revokedRevenue)).status, 401)
    assert.equal((await agent.personJson(approvalPath(pending))).approval.state, 'refused')
    assert.equal((await agent.personJson(approvalPath(current))).approval.state, 'executed')
    assert.deepEqual(await usage(h), reservations)
    assert.deepEqual(await state(), retained)
    assert.equal((await api('reports/normalized-mrr?period=' + args.period)).totalCents, reduced.closingMrrCents)
  }
  const upgraded = async () => {
    await check()
    assert.equal((await call()).status, 401)
    assert.equal((await call(args, resume(current))).status, 401)
  }
  await upgraded()
  if (base) {
    await h.restart(undefined, base)
    await check()
    // The earlier registry refuses an unknown tool before considering its scopes.
    for (const options of [{}, resume(current)]) {
      const answer = await call(args, options)
      assert.equal(answer.status, 400)
      refused(answer, 'tool_not_found')
    }
    assert.deepEqual(await list(fresh), [])
    refused(await call(args, fresh), 'tool_not_found')
    await h.restart(undefined, 'dist/server')
    console.log('Base → upgrade → base retained billing records, erasure, usage, decisions and revocation')
  } else await h.restart()
  await upgraded()
  assert.deepEqual(await read(args.period, fresh), reduced)

  await agent.adopt(heldPolicy(), { revoked })
  const stopped = await call(args, fresh)
  const path = approvalPath(stopped)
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
  const result = (await decision.json()).approval
  assert.deepEqual([decision.status, result.state, result.code], [200, 'refused', 'sponsor_unavailable'])
  assert.equal((await call(args, fresh)).status, 401)
  assert.equal((await call(args, { ...fresh, ...resume(stopped) })).status, 401)
  assert.deepEqual(await state(), retained)
}
