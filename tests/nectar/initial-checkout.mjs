// PAY-006. Exercise the public monthly signup separately from any invoice collection.
// Only the Stripe network edge supplies hosted setup outcomes.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { totp } from './mfa.mjs'
import { paymentLinksEdge } from './payment-links.mjs'

const instant = '2026-10-26T10:00:00Z'
let edge, writes
export function harnessOptions() {
  const persistence = mkdtempSync(join(tmpdir(), 'nectar-initial-checkout-'))
  process.once('exit', () => rmSync(persistence, { recursive: true, force: true }))
  edge = paymentLinksEdge()
  writes = []
  return { persistence, localTime: instant, stripeSecret: 'synthetic-nectar-1',
    stripeFetch: async request => {
      // Count requests even if the Worker handles an unexpected provider error.
      if (request.method === 'POST') {
        const path = new URL(request.url).pathname
        const fields = new URLSearchParams(await request.clone().text())
        writes.push({ path, mode: fields.get('mode'), fields: [...fields.keys()].sort() })
      }
      return edge.fetch(request)
    } }
}

export async function initialCheckoutFlow(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  const factor = await api('mfa.totp.start', {})
  await api('mfa.totp.confirm', { factor: factor.factor, code: totp(factor.secret, Date.parse(instant)) })
  const mailCount = h.mails.length
  const product = (await api('product.create', { code: 'studio', name: 'Synthetic studio' })).id
  await api('feature.grant', { product, feature: 'studio_access' })
  const price = (await api('price.create', { product, kind: 'flat', unit_amount: '24' })).id
  const update = await api('price.create', { product, kind: 'flat', unit_amount: '34' })
  const higher = (await api('price.decide', { request: update.request, decision: 'approved', confirm_single: true })).id
  const create = (selected, auto = true) => api('payment_link.create', {
    name: 'Studio', price: [selected], quantity: ['1'], max_uses: 1, months: 1, auto_renew: auto,
    notice_days: 7, uplift_percent: '0', confirm: true, confirm_single: true,
  })
  const monthly = await create(price), otherPrice = await create(higher), fixedTerm = await create(price, false)
  const link = async offer => (await api('payment-links')).find(row => row.id === offer.id)
  const counts = async (offer, reserved, uses) => {
    const state = await link(offer)
    assert.deepEqual([state.reserved, state.uses], [reserved, uses])
  }
  const json = async (path, options = {}, status = 200) => {
    const response = await h.raw(path, { ...options, headers: { accept: 'application/json' } })
    const result = await response.json()
    assert.equal(response.status, status, result.error ?? path)
    return result
  }
  const details = (offer, tag) => ({
    name: 'Synthetic visitor', address: '1 Example Way', billing_email: tag + '@example.test',
    language: offer.language, offer_hash: offer.offerHash, attempt_token: offer.attemptToken,
  })
  const submit = async (path, body, cookie) => {
    const response = await h.raw(path, { cookie, body })
    return { status: response.status, result: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] }
  }
  const opened = ({ status, result: attempt, cookie }) => {
    assert.equal(status, 201, attempt.error)
    assert.equal(attempt.status, 'open')
    assert.equal(attempt.debitAuthority, false)
    assert.equal(attempt.returnPath, '/pay-links/attempts/' + attempt.id)
    assert.ok(cookie)
    return { ...attempt, cookie }
  }
  const finish = (attempt, status = 200, cookie = attempt.cookie) =>
    json(attempt.returnPath + '/finish', { cookie, body: { confirm: true } }, status)
  const noAccess = async attempt => {
    const result = await json(attempt.returnPath, { cookie: attempt.cookie })
    assert.deepEqual([result.customer, result.subscription, result.invoice, result.payment], [null, null, null, null])
    assert.equal((await api(`entitlements/PL-${attempt.id}?feature=studio_access`, undefined, 404)).error, 'customer_not_found')
  }
  const noDebit = async () => {
    assert.deepEqual((await api('invoices')).data, [])
    for (const path of ['payments', 'native-collections', 'automatic-collections', 'trial-collections']) {
      assert.deepEqual(await api(path), [], path)
    }
    assert.equal(h.mails.length, mailCount)
  }
  const audit = async (attempt, action) => {
    const rows = (await api('audit')).filter(row => row.subject === attempt.id && row.action === action)
    assert.equal(rows.length, 1, action)
    assert.equal(rows[0].actor, 'customer:payment-link')
    return JSON.parse(rows[0].detail)
  }

  const shown = await json(monthly.path), higherOffer = await json(otherPrice.path), fixed = await json(fixedTerm.path)
  assert.deepEqual([shown.terms.currency, shown.terms.totalCents, higherOffer.terms.totalCents], ['USD', 2400, 3400])
  assert.equal(shown.terms.items[0].price, price)
  assert.deepEqual(shown.terms.renewal, { months: 1, auto_renew: 1, notice_days: 7, uplift_percent: '0.00' })
  assert.deepEqual([fixed.terms.totalCents, fixed.terms.renewal.auto_renew], [2400, 0])
  const page = await h.page(monthly.path)
  assert.ok(page.includes('USD 24.00') && page.includes('Charge today</dt><dd>USD 0.00'))
  assert.ok(page.includes('Renews for 1 month') && page.includes('No charge is made now.'))
  const fields = details(shown, 'refusal')
  const asserted = { ...fields, confirm: true }

  // The manager revision can change without changing the dated commercial offer.
  await api('payment_link.deactivate', { link: monthly.id, revision: monthly.revision })
  await json(monthly.path + '/start', { body: asserted }, 404)
  await api('payment_link.activate', { link: monthly.id, revision: (await link(monthly)).revision, confirm: true })
  const active = await link(monthly)
  assert.notEqual(active.revision, monthly.revision)
  assert.equal((await json(monthly.path)).offerHash, shown.offerHash)

  const unchecked = await json(monthly.path + '/start', { form: new URLSearchParams(fields) }, 400)
  assert.equal(unchecked.error, 'payment_link_confirmation_required')
  const declined = await json(monthly.path + '/start', { body: { ...fields, confirm: false } }, 400)
  assert.equal(declined.error, 'payment_link_confirmation_required')
  for (const extra of [{ amount: '1' }, { price: higher }, { auto_renew: false }, { buyer_words: 'No' }]) {
    assert.equal((await json(monthly.path + '/start', { cookie: owner, body: { ...asserted, ...extra } }, 400)).error, 'unexpected_input')
  }
  for (const offer of [higherOffer, fixed]) {
    const wrong = await json(monthly.path + '/start', { body: { ...asserted, offer_hash: offer.offerHash } }, 409)
    assert.equal(wrong.error, 'payment_link_terms_changed')
  }
  assert.equal(writes.length, 0)
  assert.deepEqual(await api('customers'), [])
  assert.ok(!(await api('audit')).some(row => row.action === 'payment_link.claim'))
  await counts(monthly, 0, 0)
  await noDebit()

  // Same refused details, now asserted by staff on the public path. The owner
  // session is present. No buyer session, words or separate approval is sent.
  const staff = opened(await submit(monthly.path + '/start', { ...asserted, make_default: true }, owner))
  const claim = await audit(staff, 'payment_link.claim')
  assert.ok(claim.consentHash && claim.noDebit && claim.defaultChoice)
  assert.equal(claim.basis, active.basis)
  const setupWrites = [
    { path: '/v1/customers', mode: null, fields: ['email', 'metadata[nectar_payment_link]', 'metadata[nectar_payment_link_attempt]', 'name'] },
    { path: '/v1/checkout/sessions', mode: 'setup', fields: ['cancel_url', 'currency', 'customer', 'locale', 'metadata[nectar_setup_id]',
      'mode', 'payment_method_types[0]', 'setup_intent_data[metadata][nectar_setup_id]', 'success_url'] },
  ]
  assert.deepEqual(writes, setupWrites)
  assert.equal((await finish(staff, 401, owner)).error, 'payment_link_return_required')
  assert.equal((await finish(staff, 409)).error, 'hosted_setup_pending')
  await counts(monthly, 1, 0)
  await noAccess(staff)
  await noDebit()
  await h.restart()
  await noAccess(staff)
  assert.equal((await finish(staff, 409)).error, 'hosted_setup_pending')
  const sameCaller = owner + '; ' + staff.cookie
  edge.complete(staff.id)
  await noAccess(staff)
  const rejected = await json(staff.returnPath + '/finish', { cookie: sameCaller, body: { confirm: false } }, 400)
  assert.equal(rejected.error, 'payment_link_confirmation_required')
  await noAccess(staff)
  const viaStaff = await finish(staff, 200, sameCaller)
  assert.equal(viaStaff.status, 'complete')
  const setDefault = { path: '/v1/customers/' + edge.sessions.get(staff.id).session.customer,
    mode: null, fields: ['invoice_settings[default_payment_method]'] }
  assert.deepEqual(writes, [...setupWrites, setDefault])
  await counts(monthly, 0, 1)
  await noDebit()

  // Abandon a separate signed-out setup. Only definitive expiry frees its place.
  const signup = await create(price)
  const abandoned = opened(await submit(signup.path + '/start', {
    ...details(await json(signup.path), 'abandoned'), confirm: true,
  }))
  await counts(signup, 1, 0)
  edge.expire(abandoned.id)
  const expired = await json(abandoned.returnPath + '/reconcile', { cookie: abandoned.cookie, body: { confirm: true } })
  assert.equal(expired.status, 'expired')
  await noAccess(abandoned)
  await counts(signup, 0, 0)
  assert.equal(writes.length, 5)

  // Even successful provider setup cannot revive a retired price.
  const stale = opened(await submit(otherPrice.path + '/start', { ...details(higherOffer, 'stale'), confirm: true }))
  edge.complete(stale.id)
  await api('price.retire', { price: higher })
  assert.equal((await finish(stale, 409)).error, 'payment_link_terms_changed')
  const late = await json(otherPrice.path + '/start', { body: { ...details(higherOffer, 'late'), confirm: true } }, 409)
  assert.equal(late.error, 'payment_link_terms_changed')
  await noAccess(stale)
  await counts(otherPrice, 1, 0)
  assert.equal(writes.length, 7)

  // Race both public confirmations. A competing start may read the same
  // in-flight claim. A competing finish may replay the completed result.
  const accepted = { ...details(await json(signup.path), 'buyer'), confirm: true }
  const start = () => submit(signup.path + '/start', accepted)
  const starts = await Promise.all([start(), start()])
  const first = starts.find(row => row.result.url)
  assert.ok(first, 'One concurrent confirmation must open Checkout')
  const buyer = opened(first)
  for (const { status, result } of starts) {
    if (status === 201) assert.equal(result.id, buyer.id)
    else assert.deepEqual([status, result.error], [409, 'precondition_failed'])
  }
  await counts(signup, 1, 0)
  edge.complete(buyer.id)
  await h.restart()
  await noAccess(buyer)
  edge.setFault('wrong-customer')
  assert.equal((await finish(buyer, 409)).error, 'hosted_setup_evidence_mismatch')
  edge.setFault(null)
  await noAccess(buyer)
  const confirm = () => submit(buyer.returnPath + '/finish', { confirm: true }, buyer.cookie)
  const finishes = await Promise.all([confirm(), confirm()])
  const completed = finishes.find(row => row.status === 200)?.result
  assert.equal(completed?.status, 'complete')
  for (const { status, result } of finishes) {
    if (status === 200) assert.deepEqual(result, completed)
    else {
      assert.equal(status, 409)
      assert.ok(['payment_link_existing_customer', 'precondition_failed'].includes(result.error), result.error)
    }
  }
  console.log('Concurrent HTTP statuses', { start: starts.map(r => r.status), finish: finishes.map(r => r.status) })

  // Reopen the retained D1, optionally with the original Worker build.
  await h.restart(undefined, process.env.NECTAR_BASE_SERVER)
  await counts(signup, 0, 1)
  await counts(monthly, 0, 1)
  await counts(otherPrice, 1, 0)
  await noAccess(stale)
  await noAccess(abandoned)
  assert.deepEqual((await api('customers')).map(row => row.id).sort(), [viaStaff.customer, completed.customer].sort())
  for (const [attempt, result, defaultChoice] of [[staff, viaStaff, true], [buyer, completed, false]]) {
    assert.deepEqual(await finish(attempt), result)
    assert.deepEqual([result.invoice, result.payment, result.debitAuthority, result.defaultChoice], [null, null, false, defaultChoice])
    const acceptance = await audit(attempt, 'payment_link.claim')
    const completion = await audit(attempt, 'payment_link.complete')
    assert.ok(acceptance.consentHash && acceptance.consentHash === completion.consentHash)
    assert.equal(completion.debitAuthority, false)
    const customer = await api('customers/' + result.customer)
    assert.deepEqual(customer.subscriptions.map(row => row.id), [result.subscription])
    assert.deepEqual([customer.ledger.invoicedCents, customer.ledger.paidCents, customer.ledger.balanceCents], [0, 0, 0])
    const [source] = customer.billingRecord.paymentLinks
    assert.deepEqual([source.id, source.paymentIntentRef, source.chargeRef, source.debitAuthority], [attempt.id, null, null, false])
    const sub = await api('subscriptions/' + result.subscription)
    assert.deepEqual(sub.items.map(item => [item.price_id, item.quantity]), [[price, 1]])
    const [term] = sub.renewal.terms
    assert.deepEqual(JSON.parse(term.quote), { source: 'payment-link', link: source.link, basis: acceptance.basis,
      consentHash: acceptance.consentHash, renewal: shown.terms.renewal })
    assert.deepEqual([term.start_date, term.end_date, term.months, term.auto_renew, term.notice_days, term.uplift_percent],
      [shown.start, '2026-11-26', 1, 1, 7, '0.00'])
    const access = await api(`entitlements/${result.customer}?feature=studio_access`)
    assert.equal(access.allowed, true)
    assert.deepEqual(access.paths.map(row => row.subscription), [result.subscription])
  }
  // A changed start date on the very same link also invalidates the offer.
  await h.restart('2026-10-27T10:00:00Z')
  const tomorrow = await json(fixedTerm.path)
  assert.deepEqual(tomorrow.terms, fixed.terms)
  assert.notEqual(tomorrow.start, fixed.start)
  assert.notEqual(tomorrow.offerHash, fixed.offerHash)
  const outdated = await json(fixedTerm.path + '/start', { body: { ...details(fixed, 'old-date'), confirm: true } }, 409)
  assert.equal(outdated.error, 'payment_link_terms_changed')
  assert.deepEqual(writes, [...setupWrites, setDefault, ...setupWrites, ...setupWrites, ...setupWrites])
  await noDebit()
  console.log('PAY-006 monthly signup passed with four hosted setups, two subscriptions with access and no debit')
}
