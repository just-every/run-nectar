import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { autonomousPolicy, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { billingAdmin } from './billing-link-admin.mjs'
import { totp } from './mfa.mjs'
import { manager, instant, scopes, request, previewName, selection, approval, external, refused } from './reminder-agent.mjs'
export { harnessOptions } from './reminder-delivery.mjs'

export async function reminderAuthorityFlow(h, owner) {
  const { agent, policy, issue, grant, preview, act, send, pending, release, mail, records } = await manager(h, owner)
  const row = await issue('authority'), other = await issue('denied')
  await policy()
  await h.advanceClock(instant)
  const args = request(await preview(row))
  await agent.adopt(external('blocked'))
  refused(await send(request(await preview(row))), 'policy_blocked')
  await agent.adopt({ ...autonomousPolicy(), rules: [{ id: 'reads', class: 'sensitive', do: 'autonomous' }] })
  refused(await send(args), 'policy_unset')
  await agent.adopt(autonomousPolicy(), { paused: true })
  refused(await send(args), 'agents_paused')
  assert.deepEqual(await records(row), [])
  const pause = async paused => {
    const response = await agent.personRequest('/agents/api/pause', { method: 'POST', body: JSON.stringify({ paused }) })
    assert.equal(response.status, 200)
    await response.body.cancel()
  }
  await agent.adopt(approval)
  const checked = request(await preview(row))
  const paused = await pending(checked)
  await pause(true)
  assert.equal((await release(paused)).code, 'agents_paused')
  await pause(false)
  const obsolete = await pending(request(await preview(row)))
  await agent.adopt(approval)
  assert.equal((await release(obsolete)).code, 'approval_evidence_changed')
  const extra = await pending({ ...request(await preview(row)), recipient: 'override@example.test' })
  assert.equal((await release(extra)).code, 'invalid_arguments')
  assert.equal(mail(row).length, 0)

  // The daily allowance covers a single actual external recipient, across
  // both the original call and re-admission with another key.
  await agent.adopt(external('autonomous', { seed: 'nectar', counterparty: 'known', max_per_day: 1 }))
  const first = request(await preview(row))
  assert.equal((await act(first)).status, 'accepted')
  refused(await send(request(await preview(other))), 'policy_blocked')
  await h.restart()
  await agent.adopt(external('blocked'))
  refused(await send(first), 'policy_blocked')
  await agent.adopt(approval)
  refused(await send(first), 'approval_required')
  const dead = randomUUID(), withdrawn = await grant(scopes, { consent: dead })
  const underConsent = request(await preview(other, 1, withdrawn))
  const waiting = await pending(underConsent, withdrawn)
  await agent.adopt(approval, { revoked: { agents: [], consents: [dead] } })
  const revoked = await agent.decideApproval(waiting)
  assert.deepEqual([revoked.status, revoked.body.code], [409, 'approval_expired'])
  await h.restart()
  assert.equal((await send(underConsent, withdrawn)).status, 401)
  const throwaway = { sub: randomUUID(), name: 'Synthetic executor' }
  const revokedAgent = await grant(scopes, { act: throwaway })
  const second = request(await preview(other, 1, revokedAgent))
  const orphan = await pending(second, revokedAgent)
  const removal = await agent.personRequest('/agents/api/agents/' + throwaway.sub + '/revoke', { method: 'POST', body: '{}' })
  assert.equal(removal.status, 200)
  await removal.body.cancel()
  assert.equal((await release(orphan)).code, 'sponsor_unavailable')
  assert.equal((await send(second, await grant(scopes, { act: throwaway }))).status, 401)
  assert.deepEqual(await records(other), [])

  const stopped = request(await preview(other))
  const held = await pending(stopped)
  const { issuer, installationId, kid, privateKey } = agent.signer, iat = seconds()
  const settings = await signJws(privateKey, kid, 'rer-business-settings+jwt', {
    v: 1, iss: issuer, aud: h.origin, sub: installationId, business: agent.business, email: agent.person.email,
    owner_id: agent.person.sub, jti: randomUUID(), iat, exp: iat + 300, rev: 2, values: {}, logo: null, team: null, detached: true,
  })
  assert.equal((await h.raw('/api/rer/business-settings', { body: { settings } })).status, 200)
  await h.restart()
  const blocked = await agent.decideApproval(held)
  assert.deepEqual([blocked.status, blocked.body.code], [403, 'forbidden'])
  assert.equal((await send(stopped)).status, 401)
  assert.equal((await send(first)).status, 401)
  assert.equal((await agent.tool(previewName, selection(other))).status, 401)
  assert.deepEqual(await records(other), [])
  assert.deepEqual([mail(row).length, mail(other).length], [1, 0])
  assert.deepEqual(agent.points.filter(p => !p.ok), [])
  console.log('Signed block, unset policy, pause, budget, consent and local revocation, held calls, Stop and restart passed.')
}

export async function reminderSponsorFlow(h, owner) {
  const { api, agent, grant, list, policy, issue, preview, send, pending, release, mail, records, act } = await manager(h, owner)
  const row = await issue('delegated')
  await policy()
  await h.advanceClock(instant)
  const email = 'staff@example.test', name = 'Synthetic staff', sub = randomUUID()
  const capabilities = ['read.customers', 'read.invoices', 'read.payments', 'receivables']
  const role = await api('role.define', { name: 'Reminder desk', capabilities })
  await api('access.give', { name, email, role: 'custom', custom_role: role.id })
  const cookie = await h.signIn(email, { requested: true })
  const { operator } = await (await h.raw('/auth/session', { cookie })).json()
  const member = { id: sub, email, name, role: 'member', invite: 1 }
  const who = { cookie, member, operatorId: operator.id }
  const { issuer, installationId, kid, privateKey } = agent.signer, iat = seconds()
  const settings = await signJws(privateKey, kid, 'rer-business-settings+jwt', {
    v: 1, iss: issuer, aud: h.origin, sub: installationId, business: agent.business, email: agent.person.email,
    owner_id: agent.person.sub, jti: randomUUID(), iat, exp: iat + 300, rev: 2, values: {}, logo: null, team: [member],
  })
  assert.equal((await h.raw('/api/rer/business-settings', { body: { settings } })).status, 200)
  const claims = { sub, email, act: { sub: randomUUID(), name: 'Synthetic staff executor' }, consent: randomUUID() }
  const staff = await grant(scopes, claims)
  assert.equal((await agent.mcp('tools/list', {}, staff)).status, 401)
  const admin = billingAdmin(h, owner)
  const factor = await api('mfa.totp.start', {})
  await api('mfa.totp.confirm', { factor: factor.factor, code: totp(factor.secret, Date.parse(instant)) })
  await admin.link(who)
  await agent.adopt(approval)
  const prepare = async () => request(await preview(row, 1, staff))
  const ownerArgs = request(await preview(row)), ownerPending = await pending(ownerArgs)
  await api('mfa.policy', { scope: 'roles', roles: ['owner'] })
  assert.deepEqual(await list(), [])
  assert.equal((await send(ownerArgs)).status, 403)
  assert.equal((await release(ownerPending)).code, 'insufficient_scope')
  assert.equal(mail(row).length, 0)
  const args = await prepare(), original = await pending(args, staff)
  const old = await grant('read.reminder_due read.reminder_plan read.reminder_delivery', claims)
  assert.equal((await send(args, old)).status, 403)
  await api('role.update', { role: role.id, revision: 1, capabilities: capabilities.slice(0, 3) })
  assert.deepEqual(await list(staff), [])
  assert.equal((await release(original)).code, 'insufficient_scope')
  assert.equal((await send(args, staff)).status, 403)
  await api('role.update', { role: role.id, revision: 2, capabilities })
  const relinked = await pending(await prepare(), staff)
  await admin.unlink(who)
  assert.equal((await send(args, staff)).status, 401)
  await admin.link(who)
  assert.equal((await release(relinked)).state, 'refused')
  assert.equal(mail(row).length, 0)
  const fresh = await prepare()
  const waiting = await pending(fresh, staff)
  const path = '/agents/api/approvals/' + waiting.result._meta['com.runeditrun/approval'].id
  assert.equal((await h.raw(path, { cookie })).status, 401, 'the sponsor cannot approve for the owner')
  const approved = await release(waiting)
  assert.deepEqual([approved.state, approved.prepared_by.for.id], ['executed', operator.id])
  assert.equal((await act(fresh, staff)).status, 'accepted')
  await admin.unlink(who)
  await admin.link(who)
  await h.restart()
  refused(await send(fresh, staff), 'forbidden')
  assert.equal((await records(row)).filter(d => d.claimed_at !== null).length, 1)
  assert.equal(mail(row).length, 1)
  assert.deepEqual(agent.points.filter(p => !p.ok), [])
  console.log('Real staff assignment, exact capabilities, owner decision, lost authority and re-link isolation passed.')
}
