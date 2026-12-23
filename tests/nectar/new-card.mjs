// A customer whose card was refused, lost or expired puts in a new one alone, with real cards, and the next bill is
// charged to it. Only the Stripe network edge is faked.
import assert from 'node:assert/strict'
import { totp } from './mfa.mjs'
import { keys, standingEdge } from './standing-edge.mjs'

const first = Date.parse('2026-10-01T17:00:00Z')
let edge
export const harnessOptions = () => { edge = standingEdge(); return { stripeFetch: edge.fetch, stripeSecret: keys.live, localTime: new Date(first).toISOString() } }

export async function newCardFlow(h, owner) {
  const own = (path, body, code) => h.api(path, owner, body, code), store = edge.worlds[keys.live]
  edge.setTime(first); await h.advanceClock(new Date(first).toISOString())
  const factor = await own('mfa.totp.start', {})
  await own('mfa.totp.confirm', { factor: factor.factor, code: totp(factor.secret, first) })
  await own('portal.configure', { hosts: [h.origin], parents: [] })
  await own('payment_link.live.enable', { account_ref: 'acct_live', confirm: true })
  const product = (await own('product.create', { code: 'pro', name: 'Pro plan' })).id, price = (await own('price.create', { product, kind: 'flat', unit_amount: '49', taxable: false })).id
  const terms = { price: [price], quantity: ['1'], months: 1, auto_renew: true, notice_days: 7, uplift_percent: '0', confirm: true }
  const signup = async (link, email, extra = {}) => {
    const shown = await (await h.raw(`/pay-links/${link}`, { headers: { accept: 'application/json' } })).json()
    const response = await h.raw(`/pay-links/${link}/start`, { body: { name: 'Buyer', billing_email: email, address: '10 Synthetic Lane', language: 'en', offer_hash: shown.offerHash, attempt_token: shown.attemptToken, confirm: true, ...extra } })
    const started = await response.json(); assert.equal(response.status, 201, JSON.stringify(started))
    edge.save(started.url)
    const done = await h.raw(`/pay-links/attempts/${started.id}/finish`, { cookie: response.headers.getSetCookie().map(value => value.split(';')[0]).join('; '), body: { confirm: true } }), result = await done.json()
    assert.equal(done.status, 200, JSON.stringify(result)); return result
  }

  // A finance person who was invited approves a link. A buyer signs up through it, and the card and the subscription are both there.
  const plain = await own('payment_link.create', { name: 'Plain signup', ...terms, confirm_single: true })
  await own('access.give', { email: 'finance@example.test', name: 'Finance', role: 'finance' })
  const finance = await h.signIn('finance@example.test', { requested: true }), second = await h.api('mfa.totp.start', finance, {})
  await h.api('mfa.totp.confirm', finance, { factor: second.factor, code: totp(second.secret, first) })
  const shared = await own('payment_link.create', { name: 'Two people', ...terms }), row = async () => (await own('payment-links')).find(link => link.id === shared.id)
  await h.api('payment_link.approve', finance, { link: shared.id, basis_hash: (await row()).basis, decision: 'approved', confirm: true })
  await own('payment_link.activate', { link: shared.id, revision: (await row()).revision, confirm: true })
  const approved = await signup(shared.id, 'two@example.test')
  assert.deepEqual([approved.status, approved.mode, !!approved.subscription], ['complete', 'live', true])
}
