// A single revenue grant can retrieve current monthly figures, never a native
// packet or a finance action. Approval still requires live authority on retry.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { accessToken, heldPolicy, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { pairedAgent } from './billing-summary.mjs'

const name = 'nectar.revenue.month', scope = 'read.revenue_month'

// Inspect the entire public reply, including text and decision metadata.
// A held or refused read cannot deliver a result or a receipt.
export function assertWithheld(answer) {
  assert.equal(answer.result?.structuredContent, undefined)
  assert.equal(answer.result?._meta?.['com.runeditrun/receipt'], undefined)
  for (const item of answer.decision?.classes ?? []) assert.deepEqual(item.facts, {})
  assert.doesNotMatch(JSON.stringify(answer.body), /Cents|\$\d+\.\d\d|"measure"|"revenue_month"|"closed"|"currency"/i)
}

export async function monthlyReader(h, owner) {
  const agent = await pairedAgent(h, owner)
  const grant = { token: await accessToken(agent, { scope }) }
  const call = (period, options) => agent.tool(name, { period }, { ...grant, ...options })
  const read = async (period, options) => {
    const answer = await call(period, options)
    assert.equal(errorCode(answer), null)
    assert.equal(answer.result.structuredContent?.available, true)
    return answer.result.structuredContent
  }
  async function hold(period, options) {
    const pending = await call(period, options)
    assert.equal(pending.result.resultType, 'input_required')
    assertWithheld(pending)
    return pending
  }
  async function approve(period, options) {
    const pending = await hold(period, options)
    assert.equal((await agent.decideApproval(pending)).body.approval.state, 'executed')
    return { ...options, requestState: pending.result.requestState }
  }
  async function reject(period) {
    const pending = await hold(period)
    const resume = { requestState: pending.result.requestState }
    await hold(period, resume)
    assert.equal((await agent.decideApproval(pending, 'reject')).body.approval.state, 'rejected')
    const answer = await call(period, resume)
    assert.equal(errorCode(answer), 'approval_rejected')
    assertWithheld(answer)
  }
  return { agent, grant, call, read, hold, approve, reject }
}

export async function checkScope(h, { agent, grant, call }) {
  const listed = (await agent.mcp('tools/list', {}, grant)).result.tools
  assert.deepEqual(listed.map(t => [t.name, t.annotations.readOnlyHint]), [[name, true]])
  const denied = await call('2026-01', { token: await accessToken(agent, { scope: 'read.reports' }) })
  assert.equal(denied.status, 403)
  assertWithheld(denied)
  assert.equal(errorCode(await agent.tool('nectar.revenue.close', { period: '2026-01' }, grant)), 'tool_not_found')
  await h.api('revenue.close', { bearer: grant.token }, { period: '2026-01' }, 401)
  await h.api('period-closes', { bearer: grant.token }, undefined, 401)
}

export async function checkWithdrawal(h, reader, approved) {
  const { agent, call, hold, approve } = reader
  const denied = async options => {
    const answer = await call('2026-04', options)
    assert.equal(answer.status, 401)
    assertWithheld(answer)
  }
  await agent.adopt(heldPolicy(), { revoked: { agents: [], consents: [agent.consent] } })
  await h.restart()
  await denied()
  await denied(approved)

  const fresh = { token: await accessToken(agent, { scope, consent: randomUUID() }) }
  const approvedAgain = await approve('2026-04', fresh)
  const pending = await hold('2026-01', fresh)
  const { issuer, installationId, kid, privateKey } = agent.signer, iat = seconds()
  const settings = await signJws(privateKey, kid, 'rer-business-settings+jwt', {
    v: 1, iss: issuer, aud: h.origin, sub: installationId, business: agent.business, email: agent.person.email,
    owner_id: agent.person.sub, jti: randomUUID(), iat, exp: iat + 300, rev: 2, values: {}, logo: null, team: null, detached: true,
  })
  assert.equal((await h.raw('/api/rer/business-settings', { body: { settings } })).status, 200)
  await h.restart()
  const { approval } = (await agent.decideApproval(pending)).body
  assert.deepEqual([approval.state, approval.code], ['refused', 'sponsor_unavailable'])
  await denied(fresh)
  await denied(approvedAgain)
}
