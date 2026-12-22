import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { accessToken, heldPolicy, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { file } from './harness.mjs'

const usage = h => h.database.prepare('SELECT count(*) AS n FROM agent_door_usage').first('n')

async function decision(h, who, held) {
  const response = await h.raw(held.path, { cookie: who.cookie })
  assert.equal(response.status, 200)
  const { approval: { revision, summary_sha256 } } = await response.json()
  const post = action => h.raw(held.path + '/' + action, { cookie: who.cookie, body: { revision, summary_sha256 } })
  return {
    async decide(action = 'approve') {
      const result = await post(action)
      assert.equal(result.status, 200)
      return (await result.json()).approval
    },
    async closed() {
      assert.equal((await h.raw(held.path, { cookie: who.cookie })).status, 401)
      assert.doesNotMatch(await h.page(held.page, who.cookie), /<[^>]+ data-approval-(summary|action)|2026-11-01/)
      for (const action of ['approve', 'reject']) assert.equal((await post(action)).status, 401)
    },
  }
}

async function refused(held, code, options) {
  const retry = await held.resume(options)
  assert.equal(errorCode(retry), code)
  assert.equal(retry.result.structuredContent, undefined)
  assert.equal(retry.result.requestState, undefined)
  assert.equal(retry.result._meta?.['com.runeditrun/receipt'], undefined)
  for (const item of retry.decision?.classes ?? []) assert.deepEqual(item.facts, {})
}

async function assignment(h, { finance, agent, admin, hold, api }) {
  const approved = await hold(finance), pending = await hold(finance)
  assert.equal((await (await decision(h, finance, approved)).decide()).state, 'executed')
  const old = await decision(h, finance, pending), used = await usage(h)
  const different = await accessToken(agent, { ...finance.claims, consent: randomUUID() })
  // A later key carries a consent of its own and sees the same waiting request, with nothing released.
  const waiting = await pending.resume({ token: different })
  assert.equal(waiting.result.resultType, 'input_required')
  assert.equal(waiting.result.structuredContent, undefined)
  assert.equal((await h.raw('/auth/signout', { cookie: finance.cookie, body: {} })).status, 204)
  await old.closed()
  finance.cookie = await h.signIn(finance.member.email)
  await api('mfa.policy', { scope: 'roles', roles: ['finance'] })
  await old.closed()
  assert.equal((await pending.resume()).status, 401)
  await api('mfa.policy', { scope: 'off' })
  await admin.unlink(finance)
  await h.restart()
  await old.closed()
  for (const held of [approved, pending]) assert.equal((await held.resume()).status, 401)
  await admin.link(finance)
  await old.closed()
  for (const held of [approved, pending]) await refused(held, 'sponsor_unavailable')
  const fresh = await hold(finance)
  const decline = await decision(h, finance, fresh)
  assert.equal((await decline.decide('reject')).state, 'rejected')
  const page = await h.page(fresh.page, finance.cookie)
  assert.match(page, /data-approval-state="rejected"/)
  assert.doesNotMatch(page, /<[^>]+ data-approval-action/)
  await refused(fresh, 'approval_rejected')
  assert.equal(await usage(h), used)
}

async function changedEvidence(h, { finance, hold, customer, api }) {
  const approved = await hold(finance), pending = await hold(finance)
  assert.equal((await (await decision(h, finance, approved)).decide()).state, 'executed')
  const stale = await decision(h, finance, pending), used = await usage(h)
  const { id: request } = await api('erasure.request', { customer })
  await api('erasure.verify', { request, reason: 'Synthetic verification', evidence: file('proof.txt', 'Synthetic', 'text/plain') })
  await api('erasure.approve', { request, confirm: true })
  await h.restart()
  const result = await stale.decide()
  assert.deepEqual([result.state, result.code], ['refused', 'approval_evidence_changed'])
  for (const held of [approved, pending]) await refused(held, 'approval_evidence_changed')
  assert.equal(await usage(h), used)
}

// A fresh credential cannot revive work bound to a retired bearer.
async function retirement(h, { finance, agent, call, hold }, base) {
  const { issuer, installationId, kid, privateKey } = agent.signer
  const short = seconds() + 5
  const brief = await hold({ token: await accessToken(agent, { ...finance.claims, exp: short }) })
  const expiring = await decision(h, finance, brief)
  await delay(Math.max(0, short * 1000 - Date.now() + 50))
  // The request outlives the key that asked: the person answers after it ended and a later key collects.
  assert.equal((await expiring.decide()).state, 'executed')
  assert.equal((await brief.resume({ token: finance.token })).result.structuredContent.coverage, 'no_source')
  const iat = seconds(), exp = iat + 300, jti = randomUUID()
  const specific = { token: await accessToken(agent, { ...finance.claims, iat, exp, jti }) }
  const held = await hold(specific), ended = await hold(specific)
  const withdrawn = await decision(h, finance, ended)
  assert.equal((await (await decision(h, finance, held)).decide()).state, 'executed')
  const retry = await held.resume({ token: finance.token })
  assert.deepEqual([retry.result.structuredContent.coverage, retry.result.structuredContent.totals], ['no_source', null])
  const used = await usage(h)
  const revocation = await signJws(privateKey, kid, 'rer-agent-access-revocation+jwt', {
    iss: issuer, aud: h.origin, installation_id: installationId, business: agent.business,
    token_id: jti, token_exp: exp, iat, exp,
  })
  assert.equal((await h.raw('/api/rer/agent-access/revoke', { body: { revocation } })).status, 200)
  await h.restart()
  await withdrawn.closed()
  for (const item of [held, ended]) {
    assert.equal((await item.resume()).status, 401)
    await refused(item, 'approval_authority_lost', { token: finance.token })
  }
  const pending = await hold(finance)
  const old = await decision(h, finance, pending)
  const revoked = { agents: [], consents: [finance.claims.consent] }
  await agent.adopt(heldPolicy(), { revoked })
  async function check() {
    await old.closed()
    for (const result of [await call(finance), await pending.resume(), await held.resume({ token: finance.token })]) {
      assert.equal(result.status, 401)
    }
    const states = await h.database.prepare('SELECT id,state FROM agent_door_approvals WHERE id IN (?,?)').bind(held.id, pending.id).all()
    assert.deepEqual(Object.fromEntries(states.results.map(row => [row.id, row.state])), { [held.id]: 'executed', [pending.id]: 'refused' })
    assert.equal(await usage(h), used)
  }
  await check()
  if (base) {
    const snapshot = async () => Promise.all(['agent_door_approvals', 'agent_door_usage', 'agent_door_access_revocations',
      'agent_door_state', 'agent_door_audit', 'nc_billing_links'].map(async table =>
        (await h.database.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()).results))
    const frozen = await snapshot()
    await h.restart(undefined, base)
    assert.deepEqual(await snapshot(), frozen)
    await h.restart(undefined, 'dist/server')
    await check()
    console.log('Retained executed and refused decisions, usage and revocation through downgrade and upgrade')
  }
  return revoked
}

export async function withdrawal(h, lab, base) {
  const { agent, peer, finance, settings, call, hold } = lab
  await assignment(h, lab)
  await changedEvidence(h, lab)
  const revoked = await retirement(h, lab, base)
  const held = await hold(peer)
  const stopped = await decision(h, peer, held), used = await usage(h)
  await agent.adopt(heldPolicy(), { paused: true, revoked, revision: agent.revision })
  await stopped.closed()
  await refused(held, 'agents_paused')
  await agent.adopt(heldPolicy(), { revoked, revision: agent.revision })
  await stopped.closed()
  await refused(held, 'approval_authority_lost')
  const final = await hold(peer)
  const active = await decision(h, peer, final)
  await settings(3, null)
  await h.restart()
  await active.closed()
  await stopped.closed()
  for (const answer of [await call(peer), await final.resume(), await held.resume(), await call(finance)]) assert.equal(answer.status, 401)
  assert.equal(await usage(h), used)
  // Stop retains the identity mapping needed to accept a signed policy.
  await agent.adopt({ ...heldPolicy(), reviewers: ['person:' + peer.member.id] }, { paused: true, revoked })
  console.log('Verified reassignment, erasure, token retirement, consent revocation, Pause and Stop')
}
