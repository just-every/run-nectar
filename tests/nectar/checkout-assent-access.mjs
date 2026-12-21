import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { accessToken, autonomousPolicy, heldPolicy, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { schemaErrors } from '../../src/modules/agent-door/conformance/schema.mjs'
import { auditRows } from '../../src/modules/agent-door/conformance/audit-rows.mjs'
import { pairedAgent } from './billing-summary.mjs'
import { file } from './harness.mjs'

const name = 'nectar.checkout.assent', scope = 'read.checkout_assent'
const resume = held => ({ requestState: held.result.requestState })
const path = held => '/agents/api/approvals/' + held.result._meta['com.runeditrun/approval'].id
const facts = { kind: 'checkout_assent', measure: 1 }

export async function manager(h, owner, restored) {
  const agent = await pairedAgent(h, owner, restored), consent = randomUUID()
  const grant = { token: await accessToken(agent, { scope, consent }) }
  const call = (args, options) => agent.tool(name, args, { ...grant, ...options })
  const list = async (options = grant) => (await agent.mcp('tools/list', {}, options)).result.tools
  const tools = await list()
  assert.deepEqual(tools.map(tool => tool.name), [name])
  const [tool] = tools
  assert.equal(tool.annotations.readOnlyHint, true)
  assert.equal(tool._meta['com.runeditrun/scope'], scope)
  assert.ok(agent.resourceScopes.includes(scope))
  const read = async (customer, options) => {
    const answer = await call({ customer }, options)
    assert.equal(errorCode(answer), null)
    assert.equal(answer.result._meta['com.runeditrun/untrusted'], true)
    const value = answer.result.structuredContent
    assert.deepEqual(schemaErrors(tool.outputSchema, value), [])
    assert.equal(value.identityProof, 'unknown')
    assert.equal(value.settlement, 'unknown')
    assert.doesNotMatch(JSON.stringify(value), /@|private|address|session|cs_link_|pi_link_|ch_link_|pm_link_|acct_|cus_link_|4242"|click-7|release_42|utm_|orderId|last4|customerRef|attemptToken/i)
    return value
  }
  return { agent, call, read, list, consent, grant }
}

function refused(answer, code) {
  assert.equal(errorCode(answer), code)
  assert.equal(answer.result?.structuredContent, undefined)
}

async function usage(h) {
  const { results } = await h.database.prepare(`SELECT u.decision_id,u.classes FROM agent_door_usage u
    JOIN agent_door_audit a ON a.id=u.decision_id WHERE json_extract(a.row,'$.tool')=? ORDER BY u.rowid`).bind(name).all()
  for (const row of results) assert.deepEqual(JSON.parse(row.classes), [{ class: 'sensitive', facts }])
  return results.map(row => row.decision_id)
}

export async function permissions(h, lab, customer, current) {
  const { agent, grant, call, read, list, consent } = lab, args = { customer }
  assert.equal((await call(args, { token: null })).status, 401)
  assert.equal((await call(args, { token: await accessToken(agent, { scope, consent: '' }) })).status, 401)
  const limited = { token: await accessToken(agent, { scope: agent.resourceScopes.filter(s => s !== scope).join(' ') }) }
  assert.ok(!(await list(limited)).some(t => t.name === name))
  assert.equal((await call(args, limited)).status, 403)
  assert.equal((await agent.tool('nectar.customer.billing', args, grant)).status, 403)
  assert.equal((await agent.tool('nectar.billing.summary', {}, grant)).status, 403)
  await h.api('payment_link.activate', { bearer: grant.token }, {}, 401)
  await h.api('checkout-orders/' + customer + '/' + customer, { bearer: grant.token }, undefined, 401)
  for (const invalid of [{}, { email: 'typed@example.test' }, { customer: 'typed@example.test' },
    { orderId: customer }, { customer: [customer] }, { metric: 'paid_starts' }, { external_id: customer }])
    refused(await call(invalid), 'invalid_arguments')
  const ignored = await call({ customer, email: 'other@example.test', marketing: 'refuse', approve: true })
  assert.deepEqual(ignored.result.structuredContent, current)
  const audit = (await auditRows(agent)).rows.find(r => r.id === ignored.decision.id)
  assert.deepEqual(audit.ignored_arguments, ['approve', 'email', 'marketing'])
  assert.deepEqual(audit.classes, [{ class: 'sensitive', facts }])
  assert.match(audit.resource.id, /^[0-9a-f]{64}$/)
  assert.ok(!JSON.stringify(audit).includes(customer))
  await agent.adopt({ ...autonomousPolicy(), rules: [{ id: 'block', class: '*', do: 'blocked' }] })
  refused(await call(args), 'policy_blocked')
  await agent.adopt(heldPolicy())
  const before = await usage(h)
  const rejected = await call(args)
  assert.equal((await agent.decideApproval(rejected, 'reject')).body.approval.state, 'rejected')
  refused(await call(args, resume(rejected)), 'approval_rejected')
  const held = await call(args)
  assert.equal(held.result.resultType, 'input_required')
  assert.equal(held.result.structuredContent, undefined)
  assert.equal((await call(args, resume(held))).result.structuredContent, undefined)
  const { approval } = await agent.personJson(path(held))
  assert.deepEqual(approval.summary.arguments, args)
  assert.equal(approval.summary.nativeTarget.kind, facts.kind)
  assert.deepEqual(await usage(h), before)
  assert.equal((await agent.decideApproval(held)).body.approval.state, 'executed')
  const stored = await h.database.prepare('SELECT result FROM agent_door_approvals WHERE id=?').bind(approval.id).first()
  assert.deepEqual(JSON.parse(stored.result).result, { approvedForResume: true })
  const used = await usage(h)
  assert.equal(used.length, before.length + 1)
  await h.restart()
  assert.deepEqual(await read(customer, resume(held)), current)
  refused(await call({ customer: randomUUID() }, resume(held)), 'invalid_arguments')
  refused(await call(args, { ...resume(held), token: await accessToken(agent, { scope, consent: randomUUID() }) }), 'sponsor_unavailable')
  assert.equal((await call(args, { ...resume(held), ...limited })).status, 403)
  assert.deepEqual(await usage(h), used)
  const pending = await call(args)
  return async () => {
    const decision = (await agent.decideApproval(pending)).body.approval
    assert.deepEqual([decision.state, decision.code], ['refused', 'approval_evidence_changed'])
    for (const prior of [held, pending]) refused(await call(args, resume(prior)), 'approval_evidence_changed')
    assert.deepEqual(await usage(h), used)
    await agent.adopt(autonomousPolicy())
  }
}

export async function removeAndStop(h, api, lab, receipt, unknown, peer, retained, base) {
  const { agent, read, call, grant, consent, list } = lab
  const { customer, payment } = receipt
  await agent.adopt(heldPolicy())
  const pending = await call({ customer }), approved = await call({ customer })
  assert.equal((await agent.decideApproval(approved)).body.approval.state, 'executed')
  assert.equal((await read(customer, resume(approved))).marketingChoice, 'opt_in')
  const { id } = await api('erasure.request', { customer })
  await api('erasure.verify', { request: id, reason: 'Synthetic verification', evidence: file('proof.txt', 'Synthetic', 'text/plain') })
  const erased = await api('erasure.approve', { request: id, confirm: true })
  assert.ok(erased.receipt.changed.some(change => change.kind === 'nc_payment_link_attempts'))
  assert.equal(await h.database.prepare('SELECT 1 FROM nc_payment_link_attempts WHERE id=?').bind(receipt.id).first(), null)
  assert.equal((await api('payments/' + payment + '/receipt')).amountCents, 7500)
  await h.restart()
  assert.equal((await agent.decideApproval(pending)).body.approval.code, 'approval_evidence_changed')
  refused(await call({ customer }, resume(approved)), 'approval_evidence_changed')
  await agent.adopt(autonomousPolicy())
  assert.deepEqual(await read(customer), unknown)
  assert.deepEqual(await read(peer), retained)

  await agent.adopt(heldPolicy())
  const live = await call({ customer: peer }), outstanding = await call({ customer: peer })
  assert.equal((await agent.decideApproval(live)).body.approval.state, 'executed')
  assert.deepEqual(await read(peer, resume(live)), retained)
  await agent.adopt(autonomousPolicy(), { paused: true })
  refused(await call({ customer: peer }, resume(live)), 'agents_paused')
  const revoked = { agents: [], consents: [consent] }
  await agent.adopt(autonomousPolicy(), { revoked })
  const expired = await agent.decideApproval(outstanding)
  assert.deepEqual([expired.status, expired.body.code], [409, 'approval_expired'])
  assert.equal((await agent.personJson(path(outstanding))).approval.state, 'expired')
  const fresh = { token: await accessToken(agent, { scope, consent: randomUUID() }) }
  const used = await usage(h)
  if (base) {
    await h.restart(undefined, base)
    assert.deepEqual(await list(fresh), [])
    refused(await call({ customer: peer }, fresh), 'tool_not_found')
    assert.equal((await agent.mcp('tools/list', {}, grant)).status, 401)
    assert.equal((await api('payments/' + payment + '/receipt')).erased, true)
    assert.deepEqual(await usage(h), used)
    await h.restart(undefined, 'dist/server')
  }
  for (const opts of [{}, resume(live), resume(outstanding)]) assert.equal((await call({ customer: peer }, opts)).status, 401)
  assert.deepEqual(await read(customer, fresh), unknown)
  assert.deepEqual(await read(peer, fresh), retained)
  await agent.adopt(heldPolicy(), { revoked })
  const stopped = await call({ customer: peer }, fresh)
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
  assert.equal((await decision.json()).approval.code, 'sponsor_unavailable')
  assert.equal((await call({ customer: peer }, { ...fresh, ...resume(stopped) })).status, 401)
  assert.equal((await call({ customer: peer }, fresh)).status, 401)
}
