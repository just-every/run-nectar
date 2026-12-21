import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { accessToken, autonomousPolicy, heldPolicy, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { auditRows } from '../../src/modules/agent-door/conformance/audit-rows.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { billingAdmin } from './billing-link-admin.mjs'
import { holdPolicy } from './billing-link-lifetime.mjs'
import { totp } from './mfa.mjs'
import { file } from './harness.mjs'

const resume = held => ({ requestState: held.result.requestState })
const path = held => '/agents/api/approvals/' + held.result._meta['com.runeditrun/approval'].id
const blocked = { ...autonomousPolicy(), rules: [{ id: 'stop', class: '*', do: 'blocked' }] }

export async function historyControls(h, lab) {
  const { api, agent, name, scope, args, b, old, current, grant, list, call, read, state, pages, previous, oldResult,
    unlinked, peer, missing } = lab
  const next = { ...args, cursor: pages[0].nextCursor }
  const cursors = new Set([next.cursor])
  const safe = value => {
    const json = JSON.stringify(value)
    for (const secret of [args.customer, b.customer, b.invoice, ...cursors, 'private-lab', 'synthetic-nectar',
      'synthetic-refund', 'private-manual', '2026-10-22', '2026-10-21']) assert.ok(!json.includes(secret))
    assert.doesNotMatch(json, /Cents|adjustments|accountTotals|lastCharge|payment_id|invoice_id|chargeRef|refundRef|:(?:7900|8123|17000|13050|1250|2700|6400)\b/)
  }
  const refused = (answer, code) => {
    assert.equal(errorCode(answer), code)
    assert.equal(answer.result?.structuredContent, undefined)
    safe(answer.body)
  }
  const auth = async overrides => ({ token: await accessToken(agent, { scope, ...overrides }) })
  const before = await state()
  for (const options of [old, await auth({ scope: agent.resourceScopes.filter(s => s !== scope).join(' ') })]) {
    assert.ok(!(await list(options)).includes(name))
    const denied = await call(args, options)
    assert.equal(denied.status, 403)
    refused(denied, 'insufficient_scope')
    assert.ok(denied.headers.get('www-authenticate').includes(scope))
  }
  assert.equal((await agent.tool(current, { customer: args.customer }, grant)).status, 403)
  for (const options of [{ token: null }, await auth({ consent: '' })]) assert.equal((await call(args, options)).status, 401)
  await h.api('payment.record', { bearer: grant.token }, {}, 401)
  await h.api('customers/' + args.customer, { bearer: grant.token }, undefined, 401)
  for (const invalid of [{}, { email: 'private-lab@example.test' }, { external_id: args.customer }, { customer: 'lab-a' },
    { customer: 'private-lab@example.test' }, { customer: [args.customer] }, { customer: args.customer.slice(0, 8) },
    ...[0, -1, 1.5, 11, '2', null].map(limit => ({ ...args, limit })), { ...args, cursor: args.customer }]) {
    refused(await call(invalid), 'invalid_arguments')
  }
  const otherConsent = await auth({ consent: randomUUID() })
  for (const wrong of [{ ...next, limit: 2 }, { ...next, customer: b.customer },
    { ...next, cursor: next.cursor.replace('v1.1.', 'v1.2.') }]) refused(await call(wrong), 'cursor_stale')
  refused(await call(next, otherConsent), 'cursor_stale')
  assert.deepEqual(await state(), before)
  await compareBase(h, lab)

  await agent.adopt({ ...autonomousPolicy(), reviewers: ['role:owner'], rules: [{ id: 'review', class: '*', do: 'review' }] })
  const review = await call()
  assert.equal(review.decision.disposition, 'review')
  safe((await agent.personJson('/agents/api/reviews')).reviews)
  await agent.adopt(heldPolicy())
  const hold = async (input = args) => {
    const result = await call(input)
    assert.equal(result.result.resultType, 'input_required')
    assert.equal(result.result.structuredContent, undefined)
    safe(result.body)
    const { approval } = await agent.personJson(path(result))
    safe(approval)
    assert.deepEqual(approval.classes, [{ class: 'sensitive', facts: { kind: 'charge_history', measure: 1 } }])
    assert.equal(approval.summary.nativeTarget.kind, 'charge_history')
    assert.match(approval.summary.nativeTarget.id, /^[a-f0-9]{64}$/)
    const pageDigest = createHash('sha256').update(JSON.stringify([input.customer, input.limit, input.cursor ?? null])).digest('hex')
    assert.deepEqual(approval.summary.arguments, { limit: input.limit, pageDigest })
    return result
  }
  const rejected = await hold()
  assert.equal((await agent.decideApproval(rejected, 'reject')).body.approval.state, 'rejected')
  refused(await call(args, resume(rejected)), 'approval_rejected')
  const approved = await hold(), pending = await hold()
  assert.equal((await agent.decideApproval(approved)).body.approval.state, 'executed')
  const first = await read(args, resume(approved))
  const heldArgs = { ...args, cursor: first.nextCursor }
  cursors.add(first.nextCursor)
  const second = await hold(heldArgs)
  assert.equal((await agent.decideApproval(second)).body.approval.state, 'executed')
  await h.restart()
  const resumed = await read(heldArgs, resume(second))
  assert.match(resumed.nextCursor, /^v1\.2\.[a-f0-9]{64}$/)
  assert.deepEqual(resumed, { ...pages[1], nextCursor: resumed.nextCursor })
  assert.deepEqual(await read(heldArgs, resume(second)), resumed)
  refused(await call({ ...args, customer: b.customer }, resume(approved)), 'invalid_arguments')
  refused(await call(next, resume(second)), 'invalid_arguments')
  refused(await call(args, { ...otherConsent, ...resume(approved) }), 'sponsor_unavailable')
  assert.deepEqual(await state(), before)
  await unlinked()
  assert.equal((await agent.decideApproval(pending)).body.approval.code, 'approval_evidence_changed')
  for (const held of [pending, approved]) refused(await call(args, resume(held)), 'approval_evidence_changed')
  refused(await call(heldArgs, resume(second)), 'approval_evidence_changed')
  await agent.adopt(autonomousPolicy())
  const result = await read({ customer: args.customer })
  assert.deepEqual([result.coverage, result.reasons], ['partial', ['unlinked_adjustments']])
  assert.deepEqual(result.accountTotals, [{ ...pages[0].accountTotals[0], unlinkedRefundedCents: 550 }])
  assert.deepEqual(result.charges, pages.flatMap(p => p.charges))
  assert.deepEqual(await previous(), oldResult)
  await linkedManager(h, lab, result, safe)

  await agent.adopt(heldPolicy())
  const erased = await hold(), waiting = await hold()
  assert.equal((await agent.decideApproval(erased)).body.approval.state, 'executed')
  const cursor = (await read(args, resume(erased))).nextCursor
  cursors.add(cursor)
  const { id: request } = await api('erasure.request', { customer: args.customer })
  await api('erasure.verify', { request, reason: 'Synthetic verification', evidence: file('proof.txt', 'Synthetic', 'text/plain') })
  const { receipt } = await api('erasure.approve', { request, confirm: true })
  assert.equal(receipt.retained.paymentRecords, 4)
  await h.restart()
  assert.equal((await agent.decideApproval(waiting)).body.approval.code, 'approval_evidence_changed')
  refused(await call(args, resume(erased)), 'approval_evidence_changed')
  await agent.adopt(autonomousPolicy())
  refused(await call({ ...args, cursor }), 'cursor_stale')
  assert.deepEqual(await read(), missing)
  assert.deepEqual(await read({ customer: b.customer }), peer)
  const other = { ...args, customer: b.customer }
  await agent.adopt(heldPolicy())
  const allowed = await hold(other)
  assert.equal((await agent.decideApproval(allowed)).body.approval.state, 'executed')
  await agent.adopt(autonomousPolicy(), { paused: true })
  refused(await call(other, resume(allowed)), 'agents_paused')
  await agent.adopt(blocked)
  refused(await call(other, resume(allowed)), 'policy_blocked')
  await agent.adopt(heldPolicy())
  refused(await call(other, resume(allowed)), 'approval_required')
  const revoked = await hold(other)
  await agent.adopt(autonomousPolicy(), { revoked: { agents: [], consents: [agent.consent] } })
  assert.equal((await agent.decideApproval(revoked)).body.code, 'approval_expired')
  for (const options of [{}, resume(allowed), resume(revoked)]) assert.equal((await call(other, options)).status, 401)
  const rows = (await auditRows(agent)).rows.filter(row => row.tool === name)
  assert.ok(rows.some(r => r.outcome === 'refused') && rows.some(r => r.outcome === 'done'))
  safe(rows)
  const retained = await h.database.prepare('SELECT saved,result FROM agent_door_approvals').all()
  assert.ok(retained.results.length >= 7)
  safe(retained.results)
  const events = await h.database.prepare('SELECT event FROM agent_door_events').all()
  assert.ok(events.results.some(row => row.event.includes('approval.decided')))
  safe(events.results)
  assert.deepEqual(await read(other, otherConsent), peer)
  await stop(h, agent, call, other, otherConsent)
  console.log('History holds, replay, withdrawal, erasure, policy, events and Stop passed.')
}

async function compareBase(h, { args, list, call, grant, oldResult, previous, state, read, pages }) {
  const base = process.env.NECTAR_HISTORY_BASE
  if (!base) return
  const before = await state()
  await h.restart(undefined, base)
  assert.deepEqual(await previous(), oldResult)
  assert.deepEqual(await list(grant), [])
  assert.equal(errorCode(await call(args)), 'tool_not_found')
  assert.deepEqual(await state(), before)
  await h.restart(undefined, 'dist/server')
  assert.deepEqual(await read(), pages[0])
  console.log('Same store on the base Worker and back again, same lastCharge, history absent on base.')
}

async function stop(h, agent, call, input, options) {
  await agent.adopt(heldPolicy(), { revoked: { agents: [], consents: [agent.consent] } })
  const held = await call(input, options)
  const { approval } = await agent.personJson(path(held))
  await roster(h, agent, 3, null, true)
  await h.restart()
  const response = await agent.personRequest(path(held) + '/approve', { method: 'POST',
    body: JSON.stringify({ revision: approval.revision, summary_sha256: approval.summary_sha256 }) })
  const final = (await response.json()).approval
  assert.deepEqual([final.state, final.code], ['refused', 'sponsor_unavailable'])
  assert.equal((await call(input, options)).status, 401)
  assert.equal((await call(input, { ...options, ...resume(held) })).status, 401)
}

async function roster(h, agent, rev, team, detached) {
  const { issuer, installationId, kid, privateKey } = agent.signer, iat = seconds()
  const settings = await signJws(privateKey, kid, 'rer-business-settings+jwt', {
    v: 1, iss: issuer, aud: h.origin, sub: installationId, business: agent.business, email: agent.person.email,
    owner_id: agent.person.sub, jti: randomUUID(), iat, exp: iat + 300, rev, values: {}, logo: null, team, detached,
  })
  assert.equal((await h.raw('/api/rer/business-settings', { body: { settings } })).status, 200)
}

// A linked manager sees the same two populated books under the three
// native families alone. Withdrawal ends delegation but leaves staff access.
async function linkedManager(h, { agent, api, args, b, scope, call, read, peer }, expected, safe) {
  const owner = agent.person.cookie
  const member = { id: randomUUID(), name: 'Lab manager', email: 'manager@example.test', role: 'member', invite: 1 }
  const role = await api('role.define', { name: 'History', capabilities: ['read.customers', 'read.invoices', 'read.payments'] })
  await api('access.give', { name: member.name, email: member.email, role: 'custom', custom_role: role.id })
  const cookie = await h.signIn(member.email, { requested: true })
  const { operator } = await (await h.raw('/auth/session', { cookie })).json()
  const manager = { cookie, member, operatorId: operator.id }
  await roster(h, agent, 2, [member])
  const grant = { token: await accessToken(agent, { scope, sub: member.id, email: member.email, consent: randomUUID(),
    act: { sub: randomUUID(), name: 'Lab assistant' } }) }
  assert.equal((await call(args, grant)).status, 401)
  const factor = await api('mfa.totp.start', {})
  await api('mfa.totp.confirm', { factor: factor.factor, code: totp(factor.secret, Date.parse(h.vars.NECTAR_LOCAL_TIME)) })
  const admin = billingAdmin(h, owner)
  await admin.link(manager)
  const native = async () => (await h.api('customers/' + args.customer, cookie)).ledger.paidCents
  assert.equal(await native(), 14423)
  const input = { customer: args.customer }
  assert.deepEqual(await read(input, grant), expected)
  assert.deepEqual(await read({ customer: b.customer }, grant), peer)
  await agent.adopt(holdPolicy)
  const approved = await call(input, grant), pending = await call(input, grant)
  safe(approved.body)
  safe(pending.body)
  assert.equal((await agent.decideApproval(approved)).body.approval.state, 'executed')
  const options = { ...grant, ...resume(approved) }
  assert.deepEqual(await read(input, options), expected)
  await admin.unlink(manager)
  await h.restart()
  assert.equal(await native(), 14423)
  for (const credential of [grant, options]) {
    const denied = await call(input, credential)
    assert.equal(denied.status, 401)
    safe(denied.body)
  }
  assert.equal((await agent.decideApproval(pending)).body.approval.code, 'sponsor_unavailable')
}
