import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { accessToken, autonomousPolicy, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { APPROVAL, errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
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
  // The request outlives the key that asked: the person answers after it ended and a later key collects.
  assert.equal((await agent.decideApproval(first)).body.approval.state, 'executed')
  assert.deepEqual((await call(who, revenue, { requestState: first.result.requestState })).result.structuredContent, expected)
  assert.equal((await agent.decideApproval(approved)).body.approval.state, 'executed')
  const resume = (options = {}) => call(who, revenue, { requestState: approved.result.requestState, ...options })
  assert.deepEqual((await resume()).result.structuredContent, expected)
  // A later key carries a consent of its own. It needs every scope the request was made under.
  assert.deepEqual((await resume({ token: await accessToken(agent, { ...who.claims, consent: randomUUID() }) })).result.structuredContent, expected)
  assert.equal(errorCode(await resume(await grant(who, 'read.revenue_month', { consent: randomUUID() }))), 'insufficient_scope')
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

// The company's wait bounds a held request, not the few minutes its key lasts.
// The built Worker's clock is moved forward; nothing here waits.
export async function longWait(h, agent) {
  const minute = 60_000, hour = 60 * minute, day = 24 * hour
  const policy = (wait = 'P30D') => ({ ...autonomousPolicy(), rules: [{ id: 'hold', class: '*', do: 'approval', approver: ['role:owner'], wait }] })
  const blocked = { ...autonomousPolicy(), rules: [{ id: 'block', class: '*', do: 'blocked' }] }
  let offset = 0
  agent.now = () => Date.now() + offset
  const move = async to => {
    offset = to
    await h.setBindings({ CLOCK_OFFSET_MS: String(offset) })
    agent.person.cookie = await h.signIn(agent.person.email)
  }
  // Every call carries a newly minted key with a consent of its own, so a later call is always a later key.
  const call = async (held, claims) => agent.tool(revenue, { period: '2026-09' }, {
    token: await accessToken(agent, { scope: 'read.revenue_month', consent: randomUUID(), ...claims }), requestState: held?.result.requestState })
  const hold = async claims => {
    const held = await call(undefined, claims)
    assert.equal(held.result?.resultType, 'input_required')
    return held
  }
  const id = held => held.result._meta[APPROVAL].id
  const view = async held => (await agent.personJson('/agents/api/approvals/' + id(held))).approval
  const outcome = approval => approval.code ? `${approval.state} ${approval.code}` : approval.state
  const answer = async (held, action = 'approve') => {
    const { body } = await agent.decideApproval(held, action)
    return body.approval ? outcome(body.approval) : body.code
  }
  const collect = async held => {
    const next = await call(held)
    if (errorCode(next)) return errorCode(next)
    if (next.result.resultType === 'input_required') return id(next) === id(held) ? 'same request' : 'another request'
    return next.result._meta['com.runeditrun/receipt'].decision_id === held.decision.id ? 'its receipt' : 'another receipt'
  }
  const runs = held => h.database.prepare(`SELECT count(*) AS n FROM agent_door_audit
    WHERE json_extract(row,'$.decision_id')=? AND json_extract(row,'$.outcome')='done'`).bind(held.decision.id).first('n')
  const twice = async held => [await collect(held), ...await Promise.all([answer(held), answer(held)]),
    await collect(held), await collect(held), await runs(held)]

  await agent.adopt(policy())
  const six = await hold(), nextDay = await hold(), month = await hold(), late = await hold()
  const refusal = await hold(), forbidden = await hold()
  const jti = randomUUID(), iat = seconds(), exp = iat + 300
  const keyed = await hold({ jti, iat, exp })
  const otherAgent = randomUUID(), consent = randomUUID()
  const byAgent = await hold({ act: { sub: otherAgent, name: 'Synthetic second agent', specialist: agent.surface.specialist } })
  const byConsent = await hold({ consent })
  const seen = {}
  seen['days to answer'] = Math.round((Date.parse((await view(month)).expires_at) - Date.now()) / day)
  await move(6 * minute)
  seen['after 6 minutes'] = await twice(six)
  await move(25 * hour)
  seen['after 25 hours'] = await twice(nextDay)

  // Each of these ends a waiting request at once, a day after the key that asked.
  seen.no = [await answer(refusal, 'reject'), await collect(refusal), await runs(refusal)]
  const { privateKey, kid, issuer, installationId } = agent.signer, at = seconds(agent.now)
  const revocation = await signJws(privateKey, kid, 'rer-agent-access-revocation+jwt', {
    iss: issuer, aud: h.origin, business: agent.business, installation_id: installationId, token_id: jti, token_exp: exp, iat: at, exp: at + 60,
  })
  assert.equal((await h.raw('/api/rer/agent-access/revoke', { body: { revocation } })).status, 200)
  seen['revoked key'] = [outcome(await view(keyed)), await answer(keyed), await collect(keyed), await runs(keyed)]
  const revoked = { agents: [otherAgent], consents: [] }
  await agent.adopt(policy(), { revoked })
  seen['revoked agent'] = [outcome(await view(byAgent)), await answer(byAgent), await runs(byAgent)]
  revoked.consents.push(consent)
  await agent.adopt(policy(), { revoked })
  seen['revoked consent'] = [outcome(await view(byConsent)), await answer(byConsent), await runs(byConsent)]
  await agent.adopt(blocked, { revoked })
  seen['policy now forbids'] = [await answer(forbidden), await collect(forbidden), await runs(forbidden)]
  await agent.adopt(policy(), { revoked })

  await move(29 * day)
  seen['after 29 days'] = await twice(month)
  await move(31 * day)
  seen['after 31 days'] = [await answer(late), await collect(late), await runs(late)]
  // A shorter wait that the company chose still wins.
  await agent.adopt(policy('PT1H'), { revoked })
  const short = await hold()
  await move(31 * day + 2 * hour)
  seen['a one hour wait, after two'] = [await answer(short), await collect(short), await runs(short)]
  await agent.adopt(policy(), { revoked })
  const stopped = await hold()
  await agent.adopt(policy(), { revoked, paused: true })
  seen.stop = [outcome(await view(stopped)), await answer(stopped), await runs(stopped)]
  await agent.adopt(policy(), { revoked })
  seen['stop lifted'] = [await answer(stopped), await collect(stopped), await runs(stopped)]
  const unpaired = await hold()
  await h.setBindings({ RER_OWNER_CLAIM_ISSUER: '', RER_OWNER_CLAIM_INSTALLATION_ID: '', RER_OWNER_CLAIM_PUBLIC_KEYS: '' })
  seen.unpaired = [(await call(unpaired)).status, await answer(unpaired), await runs(unpaired)]
  const once = ['same request', 'executed', 'executed', 'its receipt', 'its receipt', 1]
  const closed = 'refused approval_authority_lost', expired = ['approval_expired', 'approval_expired', 0]
  assert.deepEqual(seen, {
    'days to answer': 30,
    'after 6 minutes': once,
    'after 25 hours': once,
    'after 29 days': once,
    'after 31 days': expired,
    'a one hour wait, after two': expired,
    no: ['rejected', 'approval_rejected', 0],
    'revoked key': [closed, closed, 'approval_authority_lost', 0],
    'revoked agent': [closed, closed, 0],
    'revoked consent': [closed, closed, 0],
    'policy now forbids': ['refused policy_blocked', 'policy_blocked', 0],
    stop: [closed, closed, 0],
    'stop lifted': [closed, 'approval_authority_lost', 0],
    unpaired: [401, 'refused sponsor_unavailable', 0],
  })
  console.log('Held requests: 30 days to answer by default, one run after 6 minutes, 25 hours and 29 days, and every ending refused')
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
