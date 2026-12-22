import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { accessToken, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { APPROVAL } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { billingAdmin } from './billing-link-admin.mjs'
import { holdPolicy, longWait } from './billing-link-lifetime.mjs'
import { pairedAgent } from './billing-summary.mjs'
import { issued } from './cadences.mjs'
import { totp } from './mfa.mjs'
import { harnessOptions as reminderOptions } from './reminder-delivery.mjs'
export const harnessOptions = () => ({ ...reminderOptions(), movableClock: true })

// The individual staff trial decision must never extend to reminder holds.
export async function sponsorApprovalFlow(h, owner) {
  const agent = await pairedAgent(h, owner)
  const invoice = await issued(h, owner, 'sponsor')
  await h.advanceClock('2026-10-02T07:00:00Z')
  const email = 'books@example.test', name = 'Synthetic accountant', sub = randomUUID()
  await h.api('access.give', owner, { email, name, role: 'accountant' })
  const staff = await h.signIn(email, { requested: true })
  assert.equal((await h.api('me', staff)).role, 'accountant')
  const { operator } = await (await h.raw('/auth/session', { cookie: staff })).json()
  const member = { id: sub, email, name, role: 'member', invite: 1 }
  const { privateKey, kid, issuer, installationId } = agent.signer, iat = seconds()
  const settings = await signJws(privateKey, kid, 'rer-business-settings+jwt', {
    v: 1, iss: issuer, aud: h.origin, sub: installationId, business: agent.business, email: agent.person.email,
    owner_id: agent.person.sub, jti: randomUUID(), iat, exp: iat + 300, rev: 2, values: {}, logo: null, team: [member],
  })
  assert.equal((await h.raw('/api/rer/business-settings', { body: { settings } })).status, 200)
  const token = await accessToken(agent, { sub, email, act: { sub: randomUUID(), name: 'Synthetic reader' },
    consent: randomUUID(), scope: 'read.reminder_due' })
  const call = held => agent.tool('nectar.reminder.due', {}, { token, requestState: held?.result.requestState })
  assert.equal((await call()).status, 401)
  const factor = await h.api('mfa.totp.start', owner, {})
  await h.api('mfa.totp.confirm', owner, { factor: factor.factor, code: totp(factor.secret, Date.parse(h.vars.NECTAR_LOCAL_TIME)) })
  await billingAdmin(h, owner).link({ operatorId: operator.id, member })
  const expected = (await call()).result.structuredContent
  assert.deepEqual(expected.invoices.map(row => row.invoice), [invoice.id])

  await agent.adopt({ ...holdPolicy, rules: [{ ...holdPolicy.rules[0], approver: ['sponsor'] }] })
  const sponsorOnly = await call()
  assert.equal(sponsorOnly.result.resultType, 'input_required')
  assert.deepEqual(sponsorOnly.decision.classes[0].facts, {})
  const path = '/agents/api/approvals/' + sponsorOnly.result._meta[APPROVAL].id
  for (const [cookie, status] of [[staff, 401], [owner, 403]]) {
    assert.equal((await h.raw(path, { cookie })).status, status)
    assert.equal((await h.raw(path + '/approve', { cookie, body: {} })).status, status)
  }
  const waiting = await call(sponsorOnly)
  assert.equal(waiting.result.resultType, 'input_required')
  assert.equal(waiting.result._meta[APPROVAL].id, sponsorOnly.result._meta[APPROVAL].id)
  assert.equal(waiting.result.structuredContent, undefined)
  assert.deepEqual(waiting.decision.classes[0].facts, {})
  assert.equal(waiting.result._meta['com.runeditrun/receipt'], undefined)

  await agent.adopt(holdPolicy)
  const ownerOnly = await call()
  assert.equal(ownerOnly.result.resultType, 'input_required')
  const { approval } = (await agent.decideApproval(ownerOnly)).body
  assert.deepEqual([approval.state, approval.approvers], ['executed', ['role:owner']])
  assert.deepEqual(ownerOnly.decision.classes[0].facts, {})
  assert.deepEqual(approval.classes, [{ class: 'sensitive', facts: { kind: 'reminder_due', measure: 1 } }])
  const released = await call(ownerOnly)
  assert.deepEqual(released.result.structuredContent, expected)
  assert.equal(released.result._meta['com.runeditrun/receipt'].decision_id, ownerOnly.decision.id)
  assert.deepEqual(agent.points.filter(point => !point.ok), [])
  console.log('Sponsor-only approval returned staff 401 and owner 403. The role:owner control executed.')
  await longWait(h, agent)
}
