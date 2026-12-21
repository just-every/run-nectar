import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { autonomousPolicy, seconds } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { samlFixture, startSaml, postSaml } from './saml-fixture.mjs'

export const holdPolicy = { ...autonomousPolicy(), rules: [
  { id: 'hold', class: '*', do: 'approval', approver: ['role:owner'], wait: 'PT1H' },
] }
const revenue = 'nectar.revenue.month'

export async function heldRead(h, agent, call, grant, who, admin, expected) {
  const exp = seconds() + 3
  const expiring = await grant(who, 'read.revenue_month', { exp })
  const first = await call(expiring, revenue)
  const approved = await call(who, revenue)
  const withdrawn = await call(who, revenue), reassigned = await call(who, revenue)
  for (const answer of [first, approved, withdrawn, reassigned]) assert.equal(answer.result.resultType, 'input_required')
  await h.restart()
  await delay(Math.max(0, exp * 1000 - Date.now() + 50))
  assert.equal((await call(expiring, revenue)).status, 401)
  const late = await agent.decideApproval(first)
  assert.deepEqual([late.status, late.body.code], [409, 'approval_expired'])
  assert.equal(errorCode(await call(who, revenue, { requestState: first.result.requestState })), 'approval_expired')
  assert.equal((await agent.decideApproval(approved)).body.approval.state, 'executed')
  const resume = (options = {}) => call(who, revenue, { requestState: approved.result.requestState, ...options })
  assert.deepEqual((await resume()).result.structuredContent, expected)
  assert.equal(errorCode(await resume(await grant(who, 'read.revenue_month', { consent: randomUUID() }))), 'approval_authority_lost')
  await admin.unlink(who)
  await h.restart()
  assert.equal((await resume()).status, 401)
  const refused = async pending => {
    const result = (await agent.decideApproval(pending)).body.approval
    assert.deepEqual([result.state, result.code], ['refused', 'sponsor_unavailable'])
  }
  await refused(withdrawn)
  const submission = await admin.link(who)
  await refused(reassigned)
  const replay = await resume()
  assert.equal(errorCode(replay), 'sponsor_unavailable')
  assert.equal(replay.result.structuredContent, undefined)
  await admin.unlink(who)
  await admin.stale(submission)
  assert.equal((await call(who, revenue)).status, 401)
  await admin.link(who)
  assert.equal((await agent.decideApproval(await call(who, revenue))).body.approval.state, 'executed')
}

// Switch an already-linked accountant to provider management through Nectar's
// real signed assertion and approval handlers. The network peer is local.
export async function providerRestriction(h, owner, who, call) {
  const idp = await samlFixture()
  await h.api('sso.configure', owner, { issuer: idp.issuer, entry_point: idp.entry_point,
    certificate: idp.certificate, role_map: { billing: 'accountant' }, revision: 0 })
  const start = await startSaml(h, { path: '/sso/start?link=1', cookie: who.cookie })
  const signed = idp.sign({ requestId: start.requestId, callback: h.origin + '/sso/acs',
    audience: h.origin + '/sso/metadata', email: who.member.email })
  const posted = await postSaml(h, start, signed)
  assert.equal(posted.status, 303)
  assert.equal((await h.raw(posted.headers.get('location'), { cookie: start.binding + '; ' + who.cookie })).status, 303)
  const pending = (await h.api('sso-links', owner)).find(row => row.member.member === who.id)
  assert.equal(pending.member.operator, who.operatorId)
  await h.api('sso.link.approve', owner, { link: pending.id, basis: pending.basis })
  assert.equal((await call(who, revenue)).status, 401)
}
