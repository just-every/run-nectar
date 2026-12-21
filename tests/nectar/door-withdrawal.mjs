import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { accessToken, heldPolicy, policyEnvelope, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { path, resume, withheld } from './door-counts.mjs'

export async function grant(agent, lifetime = 300) {
  const jti = randomUUID(), exp = seconds() + lifetime
  return { jti, exp, token: await accessToken(agent, { jti, exp, scope: 'read.reminder_due' }) }
}

export async function retire(h, agent, { jti, exp }) {
  const { privateKey, kid, issuer, installationId } = agent.signer, iat = seconds()
  const revocation = await signJws(privateKey, kid, 'rer-agent-access-revocation+jwt', {
    iss: issuer, aud: h.origin, business: agent.business, installation_id: installationId,
    token_id: jti, token_exp: exp, iat, exp: iat + 60,
  })
  const response = await h.raw('/api/rer/agent-access/revoke', { body: { revocation } })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).revoked, true)
}

export async function withdrawals(h, agent, call, page) {
  await agent.adopt(heldPolicy())
  const original = await grant(agent), other = await grant(agent)
  const pending = await call(1, original), done = await call(3, original)
  const view = async answer => (await agent.personJson(path(answer))).approval
  const read = () => call(3, { ...other, ...resume(done) })
  const inspect = answer => h.database.prepare(`SELECT state,
    json_extract(saved,'$.businessAuthority.tokenId') AS token,
    json_extract(saved,'$.withdrawn') AS withdrawn FROM agent_door_approvals
    WHERE json_extract(saved,'$.decision_id')=?`).bind(answer.decision.id).first()
  assert.equal((await inspect(pending)).token, original.jti)
  assert.equal((await agent.decideApproval(done)).body.approval.state, 'executed')
  assert.deepEqual((await read()).result.structuredContent, page)
  const usage = async () => (await h.database.prepare('SELECT * FROM agent_door_usage ORDER BY rowid').all()).results
  const charged = await usage()
  await retire(h, agent, original)
  assert.deepEqual(await inspect(pending), { state: 'refused', token: null, withdrawn: 'approval_authority_lost' })
  assert.deepEqual(await inspect(done), { state: 'executed', token: original.jti, withdrawn: 'approval_authority_lost' })
  await retire(h, agent, original)
  await h.restart()
  assert.equal((await call(1, original)).status, 401)
  assert.equal((await agent.decideApproval(pending)).body.approval.code, 'approval_authority_lost')
  for (const answer of [await read(), await call(1, { ...other, ...resume(pending) })]) {
    assert.equal(errorCode(answer), 'approval_authority_lost')
    withheld(answer)
  }

  const expiring = await grant(agent, 5)
  const brief = await call(1, expiring)
  assert.equal(Date.parse((await view(brief)).expires_at), expiring.exp * 1000)
  await delay(Math.max(0, expiring.exp * 1000 - Date.now() + 50))
  const expired = await agent.decideApproval(brief)
  assert.deepEqual([expired.status, expired.body.code], [409, 'approval_expired'])
  const late = await call(1, { ...other, ...resume(brief) })
  assert.equal(errorCode(late), 'approval_expired')
  withheld(late)

  const consent = randomUUID()
  const limited = { token: await accessToken(agent, { scope: 'read.reminder_due', consent }) }
  const held = await call(1, limited)
  const revoked = { agents: [], consents: [consent] }
  await agent.adopt(heldPolicy(), { revoked })
  assert.equal((await view(held)).code, 'approval_authority_lost')
  assert.equal((await call(1, { ...limited, ...resume(held) })).status, 401)
  const paused = await call(1, other)
  await agent.adopt(heldPolicy(), { paused: true, revoked })
  assert.equal((await view(paused)).code, 'approval_authority_lost')
  await agent.adopt(heldPolicy(), { revoked })
  assert.equal((await agent.decideApproval(paused)).body.approval.code, 'approval_authority_lost')
  const { policy } = await policyEnvelope(agent, heldPolicy(), { revoked: { agents: [], consents: [] } })
  assert.equal((await h.raw('/api/rer/agent-policy', { body: { policy } })).status, 409)
  assert.equal((await agent.personJson('/agents/api/policy/head')).head.seq, agent.seq)

  assert.equal((await call(1, limited)).status, 401)
  assert.deepEqual(await usage(), charged)

  const lastRead = await call(3, other)
  assert.equal((await agent.decideApproval(lastRead)).body.approval.state, 'executed')
  const finalUsage = await usage()
  assert.equal(finalUsage.length, charged.length + 1)
  const stopped = await call(1, other)
  assert.equal((await view(stopped)).state, 'pending')
  const { privateKey, kid, issuer, installationId } = agent.signer, iat = seconds()
  const settings = await signJws(privateKey, kid, 'rer-business-settings+jwt', {
    v: 1, iss: issuer, aud: h.origin, sub: installationId, business: agent.business, email: agent.person.email,
    owner_id: agent.person.sub, jti: randomUUID(), iat, exp: iat + 300, rev: 2, values: {}, logo: null, team: null, detached: true,
  })
  assert.equal((await h.raw('/api/rer/business-settings', { body: { settings } })).status, 200)
  // Observe the stored refusal before any poll, decision or maintenance.
  assert.deepEqual(await inspect(stopped), { state: 'refused', token: null, withdrawn: 'sponsor_unavailable' })
  assert.deepEqual(await inspect(lastRead), { state: 'executed', token: other.jti, withdrawn: 'sponsor_unavailable' })
  await h.restart()
  assert.equal((await agent.decideApproval(stopped)).body.approval.code, 'sponsor_unavailable')
  assert.equal((await call(1, { ...other, ...resume(stopped) })).status, 401)
  assert.equal((await call(3, { ...other, ...resume(lastRead) })).status, 401)
  assert.equal((await read()).status, 401)
  assert.deepEqual(await usage(), finalUsage)
  console.log('Retirement, original expiry, signed Pause/Resume and native Stop denied reuse. No extra reservations.')
}
