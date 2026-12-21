import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { accessToken, heldPolicy, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { APPROVAL, ERROR, VERSION, errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { billingAdmin } from './billing-link-admin.mjs'
import { pairedAgent } from './billing-summary.mjs'

export const tool = 'nectar.trials.outcomes'
export const scope = 'read.trial_outcomes'
export const args = { from: '2026-11-01', to: '2026-11-02' }
export const versions = [VERSION, '2025-11-25', '2025-06-18']

export async function trialLab(h, owner) {
  const api = (path, body) => h.api(path, owner, body)
  const agent = await pairedAgent(h, owner)
  const { id: customer } = await api('customer.create', { external_id: 'trial-lab', name: 'Synthetic', billing_email: 'trial@example.test' })
  const { id: product } = await api('product.create', { code: 'trial', name: 'Subscription' })
  const { id: price } = await api('price.create', { product, kind: 'flat', unit_amount: '30.00', taxable: false })
  const { id: subscription } = await api('subscription.create', { customer, start_date: '2026-10-01',
    price: [price], trial_payment: 'none', trial_end: args.from })
  await api('trial.resolve', { subscription })
  const custom = await api('role.define', { name: 'Trial reader',
    capabilities: ['read.customers', 'read.subscriptions', 'read.invoices', 'read.payments', 'read.reports'] })
  async function invite(name, role, businessRole = 'member') {
    const email = name + '@example.test'
    const { id } = await api('access.give', { name, email, role, ...(role === 'custom' ? { custom_role: custom.id } : {}) })
    const cookie = await h.signIn(email, { requested: true })
    assert.equal((await h.api('me', cookie)).role, role)
    const { operator } = await (await h.raw('/auth/session', { cookie })).json()
    const member = { id: randomUUID(), name, email, role: businessRole, invite: 1 }
    const claims = { sub: member.id, email, act: { sub: randomUUID(), name: 'Lab manager' }, consent: randomUUID(), scope }
    return { id, cookie, operatorId: operator.id, member, claims, token: await accessToken(agent, claims) }
  }
  const reader = await invite('reader', 'custom'), finance = await invite('finance', 'finance')
  const peer = await invite('peer', 'finance', 'admin')
  const staff = [reader, finance, peer]
  const settings = async (rev, team) => {
    const { issuer, installationId, kid, privateKey } = agent.signer, iat = seconds()
    const settings = await signJws(privateKey, kid, 'rer-business-settings+jwt', {
      v: 1, iss: issuer, aud: h.origin, sub: installationId, business: agent.business, email: agent.person.email,
      owner_id: agent.person.sub, jti: randomUUID(), iat, exp: iat + 300, rev, values: {}, logo: null, team,
      ...(team === null ? { detached: true } : {}),
    })
    assert.equal((await h.raw('/api/rer/business-settings', { body: { settings } })).status, 200)
  }
  await settings(2, staff.map(who => who.member))
  const admin = billingAdmin(h, owner)
  await admin.verify(staff, agent)
  const call = (who, options = {}) => agent.tool(tool, args, { token: who.token, ...options })
  const initial = await call(reader)
  assert.equal(errorCode(initial), null)
  const expected = initial.result.structuredContent
  assert.equal(expected.totals.endedUnpaid, 1)
  assert.deepEqual((await call(finance)).result.structuredContent, expected)
  await agent.adopt(heldPolicy())
  async function hold(who, version = VERSION) {
    const answer = await call(who, { version })
    assert.equal(answer.status, 200)
    const { result, decision } = answer
    assert.equal(decision.disposition, 'approval')
    assert.equal(result.structuredContent, undefined)
    assert.ok(result.requestState)
    const modern = version === VERSION
    assert.equal(result.resultType, modern ? 'input_required' : 'complete')
    assert.equal(errorCode(answer), modern ? null : 'approval_required')
    const { id, url } = modern ? result._meta[APPROVAL] : result._meta[ERROR].approval
    const page = '/agents/approvals/' + id
    assert.equal(url, h.origin + page)
    if (modern) assert.equal(result.inputRequests.approval.params.url, url)
    return { id, page, path: '/agents/api/approvals/' + id, decision, answer,
      resume: options => call(who, { version, requestState: result.requestState, ...options }) }
  }
  return { owner, agent, api, customer, admin, staff, finance, reader, peer, settings, call, hold, expected }
}
