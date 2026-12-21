import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { permissions, removeAndStop } from './checkout-assent-access.mjs'
import { checkArchive } from './checkout-assent-archive.mjs'
import { publishPrice } from './price-helper.mjs'
import { totp } from './mfa.mjs'

const start = '2026-10-26T10:00:00.000Z', completed = '2026-10-26T10:01:00.000Z'
const base = process.env.NECTAR_ASSENT_BASE

function checkout(h) {
  const offer = async (link, language = 'en', status = 200) => {
    const response = await h.raw(link.path + '?language=' + language, { headers: { accept: 'application/json' } })
    assert.equal(response.status, status)
    return response.json()
  }
  const payload = (shown, tag) => ({
    name: 'Private signup', billing_email: tag + '@example.test', address: 'Private street',
    language: shown.language, offer_hash: shown.offerHash, attempt_token: shown.attemptToken, confirm: true,
  })
  const submit = async (link, body, status = 201) => {
    const response = await h.raw(link.path + '/start', body instanceof URLSearchParams
      ? { form: body, headers: { accept: 'application/json' } } : { body })
    const result = await response.json()
    assert.equal(response.status, status, result.error)
    assert.doesNotMatch(JSON.stringify(result), /marketing|offerHash|consentHash|acceptedAt/)
    return { ...result, cookie: response.headers.get('set-cookie')?.split(';')[0] }
  }
  const finish = async (attempt, status = 200) => {
    const response = await h.raw(attempt.returnPath + '/finish', { cookie: attempt.cookie, body: { confirm: true } })
    const result = await response.json()
    assert.equal(response.status, status, result.error)
    assert.doesNotMatch(JSON.stringify(result), /marketing|offerHash|consentHash|acceptedAt/)
    return result
  }
  return { offer, payload, submit, finish }
}

async function originalCheckout(h, edge, lab, link) {
  const { offer, payload, submit, finish } = checkout(h)
  await h.restart(undefined, base)
  assert.deepEqual(await lab.list(), [])
  assert.equal(errorCode(await lab.call({ customer: randomUUID() })), 'tool_not_found')
  const shown = await offer(link)
  assert.equal(shown.disclosure, undefined)
  const legacy = await submit(link, payload(shown, 'legacy'))
  edge.complete(legacy.id)
  const receipt = await finish(legacy)
  await h.restart(undefined, 'dist/server')
  assert.deepEqual(await finish(legacy), receipt)
  await submit(link, payload(shown, 'stale'), 409)
  return receipt.customer
}

async function purchase(h, edge, api, lab, link, unknown) {
  const { offer, payload, submit, finish } = checkout(h)
  const attempts = async () => (await h.database.prepare('SELECT count(*) AS n FROM nc_payment_link_attempts').first()).n
  const count = await attempts(), calls = edge.calls.length
  const html = await h.page(link.path + '?utm_source=editable&marketing=opt_in')
  assert.match(html, /<select name="marketing">\s*<option value="">Leave unanswered<\/option>/)
  assert.doesNotMatch(html, /value="(opt_in|refuse)" selected/)
  const shown = await offer(link), disclosure = shown.disclosure
  assert.equal(disclosure.revision, link.revision)
  assert.ok(html.includes(shown.offerHash))
  assert.deepEqual(await lab.read(link.id), unknown)
  assert.equal(await attempts(), count)
  const hidden = field => html.match(new RegExp('name="' + field + '" value="([^"]+)"'))[1]
  const body = { ...payload(shown, 'buyer'), attempt_token: hidden('attempt_token'), offer_hash: hidden('offer_hash'),
    confirm: 'on', marketing: 'opt_in', utm_source: 'editable' }
  for (const override of [{ confirm: false }, { marketing: true }, { marketing: 'yes' }, { approved: true },
    { acceptedAt: start }, { make_default: true }]) await submit(link, { ...body, ...override }, 400)
  const duplicate = new URLSearchParams(body)
  duplicate.append('marketing', 'refuse')
  await submit(link, duplicate, 400)
  await submit(link, { ...body, offer_hash: 'wrong' }, 409)
  assert.equal(await attempts(), count)
  assert.equal(edge.calls.length, calls)
  const abandoned = await submit(link, { ...payload(await offer(link), 'abandoned'), marketing: 'opt_in' })
  const other = await api('customer.create', { name: 'Private account', billing_email: 'abandoned@example.test', external_id: 'separate' })
  assert.deepEqual(await lab.read(other.id), unknown)
  assert.deepEqual(await lab.read(abandoned.id), unknown)
  const first = await submit(link, new URLSearchParams(body))
  assert.equal((await submit(link, body)).id, first.id)
  await submit(link, { ...body, marketing: 'refuse' }, 409)
  await submit(link, { ...body, marketing: undefined }, 409)
  await finish(first, 409)
  assert.deepEqual(await lab.read(first.id), unknown)
  assert.deepEqual(await api('customers?search=buyer@example.test'), [])
  edge.complete(first.id)
  edge.sessions.get(first.id).charge.created = Date.parse(start) / 1000 + 15
  await h.advanceClock(completed)
  edge.setFault('wrong-customer')
  await finish(first, 409)
  edge.setFault(null)
  const receipt = await finish(first)
  assert.deepEqual(await finish(first), receipt)
  assert.deepEqual(await lab.read(receipt.orderId), unknown)
  const evidence = await lab.read(receipt.customer)
  const { confirmation, capture } = evidence
  assert.equal(evidence.available, true)
  assert.deepEqual([evidence.oneTimePayment, evidence.recurringTerms, evidence.saveCard, evidence.defaultCard,
    evidence.automaticDebit, evidence.marketingChoice],
  ['authorized', 'not_offered', 'not_offered', 'not_offered', 'not_granted', 'opt_in'])
  assert.deepEqual([confirmation.acceptedAt, confirmation.completedAt, confirmation.submittedVia, confirmation.approvedAt,
    confirmation.approvalMode, confirmation.link, confirmation.revision, confirmation.offerHash, confirmation.basis],
  [start, completed, 'form', start, 'owner-policy', link.id, link.revision, shown.offerHash, disclosure.basis])
  assert.deepEqual([confirmation.acceptedText, confirmation.marketingAnswer, confirmation.terms, confirmation.noDebit,
    confirmation.totalCents, confirmation.dueTodayCents, confirmation.renewal, confirmation.defaultOption],
  [disclosure.save, disclosure.marketing.optIn, disclosure.terms, disclosure.noDebit, 7500, 7500, null, null])
  assert.deepEqual(capture, { capturedAt: '2026-10-26T10:00:15.000Z', allocatedAt: completed,
    amountCents: 7500, recordedRefundCents: 0, recordedReversalCents: 0 })
  return { receipt, evidence, body, first }
}

async function revision(h, edge, api, lab, link, original) {
  const { offer, payload, submit, finish } = checkout(h)
  const before = await offer(link)
  const paid = await submit(link, { ...payload(before, 'inflight'), marketing: 'refuse' })
  edge.complete(paid.id)
  edge.sessions.get(paid.id).charge.created = Date.parse(completed) / 1000
  await api('payment_link.deactivate', { link: link.id, revision: link.revision })
  await offer(link, 'en', 404)
  const inactive = (await api('payment-links')).find(row => row.id === link.id)
  await api('payment_link.activate', { link: link.id, revision: inactive.revision, confirm: true })
  const after = await offer(link)
  assert.equal(after.disclosure.basis, before.disclosure.basis)
  assert.notEqual(after.disclosure.revision, before.disclosure.revision)
  assert.notEqual(after.offerHash, before.offerHash)
  await submit(link, payload(before, 'stale'), 409)
  await submit(link, { ...original.body, offer_hash: after.offerHash }, 409)
  // Finish the earlier hosted payment after the next activation. Its original
  // confirmation and refusal must survive reconciliation.
  const earlier = await lab.read((await finish(paid)).customer)
  assert.deepEqual([earlier.confirmation.offerHash, earlier.confirmation.revision, earlier.marketingChoice],
    [before.offerHash, before.disclosure.revision, 'refuse'])
  const next = await submit(link, payload(after, 'later'))
  edge.complete(next.id)
  edge.sessions.get(next.id).charge.created = Date.parse(completed) / 1000
  const second = await finish(next)
  const newer = await lab.read(second.customer)
  assert.deepEqual([newer.confirmation.revision, newer.marketingChoice, newer.confirmation.marketingAnswer],
    [after.disclosure.revision, 'unknown', null])
  assert.deepEqual(await lab.read(original.receipt.customer), original.evidence)
  assert.deepEqual(await finish(original.first), original.receipt)
}

async function subscription(h, edge, api, lab, unknown, owner) {
  const { offer, payload, submit, finish } = checkout(h)
  const { id: product } = await api('product.create', { code: 'seats', name: 'Workshop seats' })
  const price = async unit_amount => (await publishPrice(h, owner, { product, kind: 'seat', unit_amount })).id
  const first = await price('12.50')
  const coupon = await api('coupon.create', { name: 'Workshop discount', kind: 'percent', value: '20', duration: 'once' })
  await api('promotion.create', { code: 'LAB20', coupon: coupon.id, max_redemptions: 10, first_time_only: true })
  const create = (price, months) => api('payment_link.create', { name: 'Workshop seats', price: [price], quantity: ['3'],
    trial_days: 7, months, auto_renew: true, uplift_percent: '2', notice_days: 7, promotion_code: 'LAB20',
    confirm_single: true, confirm: true })
  const plan = await create(first, 3)
  const spanish = await offer(plan, 'es-US')
  const page = await h.page(plan.path + '?language=es-US')
  assert.ok(page.includes(spanish.disclosure.marketing.refuse))
  assert.ok(page.includes(spanish.disclosure.renewalText))
  const attempt = await submit(plan, { ...payload(spanish, 'spanish'), marketing: 'refuse', make_default: true })
  edge.complete(attempt.id)
  const { customer, subscription } = await finish(attempt)
  const result = await lab.read(customer), { confirmation } = result
  assert.deepEqual([result.oneTimePayment, result.recurringTerms, result.saveCard, result.defaultCard, result.automaticDebit,
    result.marketingChoice, result.capture], ['not_offered', 'accepted', 'accepted', 'selected', 'not_granted', 'refuse', null])
  assert.deepEqual([confirmation.language, confirmation.acceptedText, confirmation.defaultOption, confirmation.marketingAnswer,
    confirmation.approvalMode, confirmation.submittedVia, confirmation.trialEnd, confirmation.termEnd, confirmation.dueTodayCents,
    confirmation.totalCents], ['es-US', spanish.disclosure.save, spanish.disclosure.default, spanish.disclosure.marketing.refuse,
    'single-approver', 'json', '2026-11-02', '2027-01-26', 0, 3750])
  assert.equal(confirmation.items[0].price, first)
  assert.equal(confirmation.items[0].quantity, 3)
  assert.equal(confirmation.renewal.autoRenew, true)
  assert.equal(confirmation.renewal.noticeDays, 7)
  assert.equal(confirmation.renewal.upliftPercent, spanish.disclosure.renewal.uplift_percent)
  assert.equal(confirmation.renewal.text, spanish.disclosure.renewalText)
  assert.match(confirmation.promotion, /LAB20/)
  assert.deepEqual(await lab.read(subscription), unknown)
  const revised = await create(await price('18'), 6)
  const changed = await offer(revised)
  assert.notEqual(confirmation.basis, changed.disclosure.basis)
  await submit(revised, payload(spanish, 'wrong'), 409)
  await submit(revised, payload(changed, 'second'), 409) // Earlier checkout already owns that billing address.
  const second = await submit(revised, payload(changed, 'revised'))
  edge.complete(second.id)
  const updated = await lab.read((await finish(second)).customer)
  assert.deepEqual([updated.confirmation.totalCents, updated.confirmation.renewal.months, updated.defaultCard,
    updated.marketingChoice], [5400, 6, 'not_selected', 'unknown'])
  await api('payment_link.deactivate', { link: plan.id, revision: plan.revision })
  await h.restart()
  assert.deepEqual(await lab.read(customer), result)
  return { customer, result }
}

export async function checkoutAssent(h, owner, edge, lab, factor) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  await h.advanceClock(start)
  await api('mfa.verify', { code: totp(factor.secret, Date.parse(start)) })
  const unknown = await lab.read(randomUUID())
  assert.deepEqual(unknown, {
    available: false, marketingChoice: 'unknown', oneTimePayment: 'unknown', recurringTerms: 'unknown', saveCard: 'unknown',
    defaultCard: 'unknown', automaticDebit: 'unknown', identityProof: 'unknown', settlement: 'unknown', confirmation: null, capture: null,
  })
  const link = await api('payment_link.create', { name: 'Workshop', description: 'Registration', kind: 'one_time', amount: '75', confirm: true })
  if (base) assert.deepEqual(await lab.read(await originalCheckout(h, edge, lab, link)), unknown)
  const original = await purchase(h, edge, api, lab, link, unknown)
  await revision(h, edge, api, lab, link, original)
  const { receipt, evidence } = original
  const peer = await subscription(h, edge, api, lab, unknown, owner)
  await independentApproval(h, api, edge, lab)
  const state = async () => ({
    generation: (await h.database.prepare('SELECT value FROM nc_privacy_generation WHERE id=1').first()).value,
    audits: (await api('audit')).length, mail: h.mails.length, writes: edge.calls.length,
    counts: (await h.database.prepare(`SELECT (SELECT count(*) FROM nc_notifications) AS notifications,
      (SELECT count(*) FROM nc_webhook_deliveries) AS webhooks, (SELECT count(*) FROM nc_proposals) AS proposals`).first()),
  })
  const before = await state()
  const changed = await permissions(h, lab, receipt.customer, evidence)
  assert.deepEqual(await state(), before)
  const account = await api('customers/' + receipt.customer)
  await api('customer.update', { customer: account.id, revision: account.revision, name: 'Changed account', billing_email: 'changed@example.test' })
  await changed()
  const another = await api('customer.create', { name: 'Another account', external_id: 'another', billing_email: 'buyer@example.test' })
  assert.deepEqual(await lab.read(another.id), unknown)
  assert.deepEqual(await lab.read(receipt.customer), evidence)
  await checkArchive(h, receipt, link, unknown)
  await removeAndStop(h, api, lab, receipt, unknown, peer.customer, peer.result, base)
  assert.deepEqual(lab.agent.points.filter(point => !point.ok), [])
  console.log('Checkout confirmation, revisions, signed decisions, changed account, erasure, revocation and Stop passed')
}

async function independentApproval(h, api, edge, lab) {
  const { offer, payload, submit, finish } = checkout(h)
  const calls = edge.calls.length
  const email = 'reviewer@example.test'
  const member = await api('access.give', { email, name: 'Private reviewer', role: 'finance' })
  const finance = await h.signIn(email, { requested: true })
  const factor = await h.api('mfa.totp.start', finance, {})
  await h.api('mfa.totp.confirm', finance, { factor: factor.factor, code: totp(factor.secret, Date.parse(completed)) })
  const { id: product } = await api('product.create', { code: 'plan', name: 'Fixed term' })
  const { id: price } = await api('price.create', { product, kind: 'flat', unit_amount: '30' })
  const create = async () => api('payment_link.create', { name: 'Fixed term', price: [price], months: 2,
    auto_renew: false, uplift_percent: '0', notice_days: 7, confirm: true })
  const policy = async link => (await api('payment-links')).find(row => row.id === link.id)
  for (const decision of ['rejected', 'approved']) {
    const link = await create()
    assert.equal((await policy(link)).approvalStatus, 'pending')
    await offer(link, 'en', 404)
    const body = { link: link.id, basis_hash: (await policy(link)).basis, decision, confirm: true }
    await api('payment_link.approve', { ...body, confirm_single: true }, 409)
    await h.api('payment_link.approve', finance, { ...body, basis_hash: 'different' }, 409)
    await h.api('payment_link.approve', finance, body)
    const decided = await policy(link)
    assert.equal(decided.approvalStatus, decision)
    await offer(link, 'en', 404)
    assert.equal(edge.calls.length, calls)
    await api('payment_link.activate', { link: link.id, revision: decided.revision, confirm: true }, decision === 'approved' ? 200 : 409)
    if (decision === 'rejected') {
      await offer(link, 'en', 404)
      continue
    }
    const active = await policy(link)
    const attempt = await submit(link, payload(await offer(link), 'approved'))
    edge.complete(attempt.id)
    const { customer } = await finish(attempt)
    const evidence = await lab.read(customer)
    assert.deepEqual([evidence.confirmation.approvalMode, evidence.confirmation.revision, evidence.confirmation.basis,
      evidence.confirmation.renewal.autoRenew, evidence.recurringTerms, evidence.automaticDebit],
    ['two-person', active.revision, decided.basis, false, 'accepted', 'not_granted'])
    assert.equal(evidence.confirmation.renewal.noticeDays, null)
    assert.equal(evidence.confirmation.renewal.upliftPercent, null)
    const waiting = await submit(link, payload(await offer(link), 'waiting'))
    edge.complete(waiting.id)
    await api('access.end', { member: member.id })
    await offer(link, 'en', 404)
    await finish(waiting, 404)
    assert.deepEqual(await api('customers?search=waiting@example.test'), [])
    assert.equal((await lab.read(waiting.id)).available, false)
    assert.deepEqual(await lab.read(customer), evidence)
  }
}
