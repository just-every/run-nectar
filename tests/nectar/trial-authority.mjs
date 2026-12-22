import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { accessToken, autonomousPolicy, heldPolicy, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { auditRows } from '../../src/modules/agent-door/conformance/audit-rows.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { schemaErrors } from '../../src/modules/agent-door/conformance/schema.mjs'
import { file } from './harness.mjs'

const facts = { kind: 'trial_outcomes', measure: 1 }
const path = held => '/agents/api/approvals/' + held.result._meta['com.runeditrun/approval'].id
const resume = held => ({ requestState: held.result.requestState })
function refused(answer, code) {
  assert.equal(errorCode(answer), code)
  assert.equal(answer.result?.structuredContent, undefined)
  assert.equal(answer.result?._meta?.['com.runeditrun/receipt'], undefined)
  for (const item of answer.decision?.classes ?? []) assert.deepEqual(item.facts, {})
}

async function usage(h) {
  const { results } = await h.database.prepare(`SELECT u.decision_id,u.classes FROM agent_door_usage u
    JOIN agent_door_audit a ON a.id=u.decision_id WHERE json_extract(a.row,'$.tool')='nectar.trials.outcomes'
    ORDER BY u.rowid`).all()
  for (const row of results) assert.deepEqual(JSON.parse(row.classes), [{ class: 'sensitive', facts }])
  return results.map(row => row.decision_id)
}

async function boundaries(h, { agent, args, call, list, tool, grant, scope }, current) {
  assert.equal((await call(args, { token: null })).status, 401)
  assert.equal((await call(args, { token: await accessToken(agent, { scope, consent: '' }) })).status, 401)
  for (const limited of ['read.reports', 'read.retention_month', agent.resourceScopes.filter(s => s !== scope).join(' ')]) {
    const options = { token: await accessToken(agent, { scope: limited }) }
    assert.ok(!(await list(options)).some(t => t.name === tool.name))
    const denied = await call(args, options)
    assert.deepEqual([denied.status, errorCode(denied), denied.result], [403, 'insufficient_scope', undefined])
    assert.ok(denied.headers.get('www-authenticate').includes(scope))
  }
  for (const input of [{}, { from: args.from }, { ...args, from: null }, { ...args, from: args.to },
    { ...args, from: '2026-09-17' }, { ...args, to: '2026-09-31' }, { ...args, to: '2026-09-16T00:00:00Z' },
    { ...args, from: '0000-01-01' }, { ...args, to: '2027-09-17' }]) refused(await call(input), 'invalid_arguments')
  const extra = { ...args, subscription: randomUUID(), customer: randomUUID(), charge: true, asOf: '2026-09-16' }
  assert.ok(schemaErrors(tool.inputSchema, extra).length)
  const ignored = await call(extra)
  const { _notice, ...answered } = ignored.result.structuredContent
  assert.deepEqual(answered, current)
  assert.match(_notice, /does not take asOf, charge, customer, subscription\./)
  const row = (await auditRows(agent)).rows.find(r => r.id === ignored.decision.id)
  assert.deepEqual(row.ignored_arguments, ['asOf', 'charge', 'customer', 'subscription'])
  assert.deepEqual(row.scopes, [scope])
  assert.deepEqual(row.classes, [{ class: 'sensitive', facts }])
  assert.equal(row.resource.kind, facts.kind)
  assert.match(row.resource.id, /^[a-f0-9]{64}$/)
  for (const action of ['trial.resolve', 'trial.extend', 'trial.collection.prepare', 'payment.record']) {
    await h.api(action, { bearer: grant.token }, {}, 401)
  }
  assert.equal((await agent.tool('nectar.retention.month', { period: '2026-09' }, grant)).status, 403)
}

async function approvals(h, lab, current) {
  const { agent, call, args, read, scope } = lab
  const { n } = await h.database.prepare(`SELECT COALESCE(sum(json_extract(classes,'$[0].facts.measure')),0) AS n
    FROM agent_door_usage WHERE json_extract(classes,'$[0].class')='sensitive'`).first()
  await agent.adopt({ ...autonomousPolicy(), rules: [
    { id: 'last', seed: 'nectar', class: 'sensitive', max_per_day: n + 1, do: 'autonomous' },
    { id: 'block', class: '*', do: 'blocked' },
  ] })
  const last = await call()
  assert.deepEqual(last.result.structuredContent, current)
  assert.equal((await usage(h)).at(-1), last.decision.id)
  refused(await call(), 'policy_blocked')
  await agent.adopt(heldPolicy())
  const before = await usage(h)
  const rejected = await call()
  assert.equal((await agent.decideApproval(rejected, 'reject')).body.approval.state, 'rejected')
  refused(await call(args, resume(rejected)), 'approval_rejected')
  const held = await call()
  assert.equal(held.result.resultType, 'input_required')
  assert.equal(held.result.structuredContent, undefined)
  assert.deepEqual(await usage(h), before)
  const { approval } = await agent.personJson(path(held))
  assert.deepEqual(approval.summary.arguments, args)
  assert.equal(approval.summary.nativeTarget.kind, facts.kind)
  assert.doesNotMatch(JSON.stringify(approval.summary), /customer|private|subscription|appliedPayment|href/i)
  assert.equal((await agent.decideApproval(held)).body.approval.state, 'executed')
  const used = await usage(h)
  assert.equal(used.length, before.length + 1)
  const audit = (await auditRows(agent)).rows.find(row => row.id === used.at(-1))
  assert.deepEqual([audit.decision_id, audit.resource, audit.outcome], [held.decision.id, approval.summary.nativeTarget, 'done'])
  await h.restart()
  assert.deepEqual(await read(args, resume(held)), current)
  refused(await call({ ...args, to: '2026-09-17' }, resume(held)), 'invalid_arguments')
  // A later key carries a consent of its own and collects the same approved read.
  assert.deepEqual(await read(args, { ...resume(held), token: await accessToken(agent, { scope, consent: randomUUID() }) }), current)
  await agent.adopt(autonomousPolicy(), { paused: true })
  refused(await call(args, resume(held)), 'agents_paused')
  await agent.adopt({ ...autonomousPolicy(), rules: [{ id: 'block', class: '*', do: 'blocked' }] })
  refused(await call(), 'policy_blocked')
  refused(await call(args, resume(held)), 'approval_authority_lost')
  await agent.adopt(heldPolicy())
  refused(await call(args, resume(held)), 'approval_authority_lost')
  assert.deepEqual(await usage(h), used)
}

export async function trialControls(h, lab, current, settle, customer, peer) {
  const { agent, api, args, call, read, state } = lab
  const before = await state()
  await boundaries(h, lab, current)
  await approvals(h, lab, current)
  assert.deepEqual(await state(), before)
  // The second allocation completes a partial payment without changing a
  // single count. Neither a hold nor a completed approval survives that change.
  for (const change of [settle, async () => {
    const peerMethod = async () => JSON.parse((await api('audit')).find(
      row => row.action === 'subscription.create' && row.subject === peer).detail).trialPayment
    assert.equal(await peerMethod(), 'card')
    const { id } = await api('erasure.request', { customer })
    await api('erasure.verify', { request: id, reason: 'Synthetic verification', evidence: file('proof.txt', 'Synthetic', 'text/plain') })
    const { receipt } = await api('erasure.approve', { request: id, confirm: true })
    assert.deepEqual([receipt.retained.invoiceRecords, receipt.retained.paymentRecords], [5, 4])
    assert.equal(await peerMethod(), 'card')
    assert.ok(receipt.changed.find(row => row.kind === 'nc_subscriptions').fields.includes('trial_outcome'))
    const { count } = await h.database.prepare(`SELECT count(*) AS count FROM nc_subscriptions
      WHERE customer_id=? AND (trial_payment IS NOT NULL OR trial_outcome IS NOT NULL)`).bind(customer).first()
    assert.equal(count, 0)
  }]) {
    const approved = await call(), held = await call()
    assert.equal((await agent.decideApproval(approved)).body.approval.state, 'executed')
    assert.deepEqual(await read(args, resume(approved)), current)
    const used = await usage(h)
    await change()
    await h.restart()
    const { approval } = (await agent.decideApproval(held)).body
    assert.deepEqual([approval.state, approval.code], ['refused', 'approval_evidence_changed'])
    for (const prior of [held, approved]) refused(await call(args, resume(prior)), 'approval_evidence_changed')
    assert.deepEqual(await usage(h), used)
  }
  const approved = await call(), held = await call()
  assert.equal((await agent.decideApproval(approved)).body.approval.state, 'executed')
  const reduced = await read(args, resume(approved))
  assert.deepEqual([reduced.totals.due, reduced.totals.endedUnpaid, reduced.totals.withAppliedPayment], [1, 1, 0])
  await withdraw(h, lab, approved, held, reduced)
}

async function withdraw(h, { agent, args, base, call, consent, grant, list, read, scope, state }, approved, held, reduced) {
  const revoked = { agents: [], consents: [consent] }
  await agent.adopt(autonomousPolicy(), { revoked })
  assert.equal((await agent.decideApproval(held)).body.approval.code, 'approval_authority_lost')
  const retained = await state(), used = await usage(h)
  const fresh = { token: await accessToken(agent, { scope, consent: randomUUID() }) }
  const check = async () => {
    assert.equal((await agent.mcp('tools/list', {}, grant)).status, 401)
    assert.equal((await agent.personJson(path(held))).approval.state, 'refused')
    assert.equal((await agent.personJson(path(approved))).approval.state, 'executed')
    assert.deepEqual(await state(), retained)
    assert.deepEqual(await usage(h), used)
  }
  if (base) {
    await h.restart(undefined, base)
    await check()
    assert.deepEqual(await list(fresh), [])
    refused(await call(args, fresh), 'tool_not_found')
    await h.restart(undefined, 'dist/server')
    console.log('Base → upgrade → base retained billing evidence, erasure, decisions, usage and revocation')
  } else await h.restart()
  await check()
  for (const options of [{}, resume(approved), resume(held)]) assert.equal((await call(args, options)).status, 401)
  assert.deepEqual(await read(args, fresh), reduced)

  await agent.adopt(heldPolicy(), { revoked })
  const stopped = await call(args, fresh)
  const { approval } = await agent.personJson(path(stopped))
  const { issuer, installationId, kid, privateKey } = agent.signer, iat = seconds()
  const settings = await signJws(privateKey, kid, 'rer-business-settings+jwt', {
    v: 1, iss: issuer, aud: h.origin, sub: installationId, business: agent.business, email: agent.person.email,
    owner_id: agent.person.sub, jti: randomUUID(), iat, exp: iat + 300, rev: 2, values: {}, logo: null, team: null, detached: true,
  })
  assert.equal((await h.raw('/api/rer/business-settings', { body: { settings } })).status, 200)
  await h.restart()
  const decision = await agent.personRequest(path(stopped) + '/approve', { method: 'POST',
    body: JSON.stringify({ revision: approval.revision, summary_sha256: approval.summary_sha256 }) })
  const result = (await decision.json()).approval
  assert.deepEqual([decision.status, result.state, result.code], [200, 'refused', 'sponsor_unavailable'])
  assert.equal((await call(args, fresh)).status, 401)
  assert.equal((await call(args, { ...fresh, ...resume(stopped) })).status, 401)
  assert.deepEqual(await state(), retained)
}
