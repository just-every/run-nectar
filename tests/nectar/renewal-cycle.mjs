import assert from 'node:assert/strict'
import { accessToken, autonomousPolicy, heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { APPROVAL, errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { trialLab } from './trial-staff-lab.mjs'
import { harnessOptions as reviewOptions, workspace } from './renewal-review.mjs'
import { retryEdge } from './retry-edge.mjs'
import { totp } from './mfa.mjs'

let edge
export function harnessOptions() {
  edge = retryEdge()
  return { ...reviewOptions(), stripeFetch: edge.fetch }
}

export async function renewalCycleFlow(h, owner) {
  const { api, create, runs, schedule } = await workspace(h, owner)
  const sub = await create('lab'), { subscription, customer } = sub
  const guarded = await create('lab-held')
  await h.advanceClock('2026-11-02T17:00:00Z')
  const { agent, finance, peer, reader } = await trialLab(h, owner)
  const price = (await sub.detail()).items[0].price_id
  const amend = async ({ subscription }, value, effective_from, effective_to) => {
    const { amendment } = await api('amendment.propose', { subscription, price, value, effective_from, effective_to,
      kind: 'price_override', clause: 'LAB annual service USD ' + value })
    await h.api('amendment.decide', finance.cookie, { amendment, decision: 'approved' })
    return amendment
  }
  const initial = account => amend(account, '199.99', '2026-01-01', '2027-01-01')
  const change = account => amend(account, '189.99', '2027-01-01', '2029-01-01')
  const first = await initial(sub)
  await initial(guarded)
  const invoices = await runs('2026-01')
  const pay = async ({ subscription, customer }) => {
    const { id: invoice, total_cents } = invoices.find(i => i.subscription_id === subscription)
    assert.equal(total_cents, 19999)
    await api('invoice.approve', { invoice, acknowledge: true })
    await api('invoice.finalise', { invoice, issue_date: '2026-10-22' })
    const amount = '199.99'
    const { payment } = await api('payment.record', { customer, amount, received_on: '2026-10-22',
      method: 'bank_transfer', reference: 'LAB paid term ' + invoice })
    await api('payment.allocate', { payment, invoice, amount })
    return { invoice, payment }
  }
  const { invoice, payment } = await pay(sub)
  await pay(guarded)
  const instruction = 'LAB-431 Do not renew. Keep my paid service.'
  const request = { ...await sub.request(), instruction }
  const { hold } = await api('term.hold', request)
  const stop = await api('term.hold', { ...await guarded.request(), instruction })
  const question = 'Does service continue through December?'
  await h.api('note.add', finance.cookie, { kind: 'customer', record: customer, body: question })
  await h.restart()
  const review = () => h.api(sub.reviewPath, peer.cookie)
  await h.api(sub.reviewPath, reader.cookie, undefined, 403)
  const held = await review()
  assert.deepEqual([held.hold, held.amountCents, held.reviews[0].instruction], [hold, 19999, instruction])
  assert.equal(await sub.access('2026-12-31'), true)
  const resolve = { ...held.target, hold, confirm: true, decision: 'restore', evidence: question }
  await api('term.resolve', resolve, 400)
  assert.deepEqual(await review(), held)
  await agent.adopt(autonomousPolicy())
  const call = async options => {
    const token = await accessToken(agent, { ...peer.claims, scope: 'read.renewal_dispute' })
    return agent.tool('nectar.renewal.dispute', { subscription, hold }, { token, ...options })
  }
  const signed = async () => (await call()).result.structuredContent
  assert.equal((await signed()).currentHold, 'this')
  // Same paid price and later amendment, with the refusal still open.
  const old = await guarded.review()
  assert.equal(old.canRestore, true)
  await change(guarded)
  const changed = await guarded.review()
  assert.equal(changed.canRestore, false)
  for (const basis of [old, changed]) {
    await api('term.resolve', { ...resolve, ...basis.target, hold: stop.hold, customer_reaffirmed: true }, 409)
  }
  assert.deepEqual(await guarded.review(), changed)
  assert.equal(await guarded.access('2026-12-31'), true)

  // Adverse control only. The seed trusts staff even when their words contradict the flag.
  const attestation = { ...resolve, customer_reaffirmed: true, evidence: 'LAB-432 Staff assumption only' }
  await api('term.resolve', attestation)
  const restored = await signed()
  assert.deepEqual([restored.review, restored.currentHold, restored.currentAutomaticRenewal,
    restored.paidFrom, restored.paidUntil, restored.cycle], ['restored', 'none', 'on', '2026-01-01', '2027-01-01', 0])
  const prior = await sub.request()
  await agent.adopt(heldPolicy())
  const { result } = await call()
  assert.equal(result.resultType, 'input_required')
  assert.equal(result.structuredContent, undefined)
  const path = '/agents/api/approvals/' + result._meta[APPROVAL].id
  const cookie = peer.cookie
  const { approval } = await (await h.raw(path, { cookie })).json()
  assert.deepEqual(await sub.request(), prior, 'A read approval request places no hold')
  const second = await change(sub)
  assert.equal(errorCode(await call({ requestState: result.requestState })), 'approval_evidence_changed')
  const body = { revision: approval.revision, summary_sha256: approval.summary_sha256 }
  const { approval: refused } = await (await h.raw(path + '/approve', { cookie, body })).json()
  assert.deepEqual([refused.state, refused.code], ['refused', 'approval_evidence_changed'])
  await agent.adopt(autonomousPolicy())
  assert.deepEqual(await signed(), restored)
  await api('term.hold', prior, 409)
  const amended = await sub.request()
  const { term } = await sub.termRequest()
  await h.api('term.decide', finance.cookie, { term, decision: 'approved' })
  await api('term.hold', amended, 409)
  await api('term.resolve', attestation, 409)
  const next = await review()
  assert.deepEqual([next.target.term, next.target.cycle, next.target.receipt, next.hold], [term, 0, payment, null])
  assert.notEqual(term, sub.term)
  assert.deepEqual(await signed(), restored)
  const read = path => h.api(path, cookie)
  const detail = () => read('subscriptions/' + subscription)
  const before = await detail()
  assert.deepEqual(before.amendments.filter(a => a.status === 'approved').map(a =>
    [a.id, a.price_id, a.value, a.effective_from, a.effective_to]), [
    [first, price, '199.99', '2026-01-01', '2027-01-01'], [second, price, '189.99', '2027-01-01', '2029-01-01'],
  ])
  assert.equal(before.renewal.terms.find(t => t.id === sub.term).status, 'superseded')
  assert.deepEqual(before.renewal.terms.filter(t => t.status === 'active').map(t =>
    [t.id, t.cycle, t.end_date, t.auto_renew, t.notice_days]), [[term, 0, '2027-01-01', 1, 30]])
  const original = next.reviews.find(r => r.id === hold)
  assert.deepEqual([original.term_id, original.cycle, original.instruction, original.evidence, original.invoice_id,
    original.receipt_id, original.renewal_date], [sub.term, 0, instruction, attestation.evidence, invoice, payment, '2027-01-01'])
  const historical = async () => {
    const paid = await read('invoices/' + original.invoice_id)
    const receipt = await read('payments/' + original.receipt_id + '/receipt')
    assert.deepEqual([paid.subscription_id, paid.customer_id, paid.currency, paid.balanceCents, paid.total_cents,
      paid.period_start, paid.period_end], [subscription, customer, 'USD', 0, 19999, restored.paidFrom, restored.paidUntil])
    assert.equal(receipt.number, restored.receiptNumber)
    assert.deepEqual(receipt.allocations.map(a => [a.invoice, a.amountCents]), [[invoice, 19999]])
  }
  await historical()
  assert.equal(await sub.access('2026-12-31'), true)
  assert.equal(edge.writes.length, 0)
  console.log('LAB replacement still returns identical historical projection')

  await h.advanceClock('2027-01-01T07:59:59Z')
  const last = await review()
  assert.equal(last.day, '2026-12-31')
  assert.deepEqual(last.target, next.target)
  const due = '2027-01-01T17:00:00Z'
  await h.advanceClock(due)
  edge.setTime(Date.parse(due))
  assert.equal((await review()).target, null, 'The boundary closes even before the job runs')
  await schedule(due)
  await schedule(due)
  const future = await runs('2027-01')
  assert.equal(future.some(i => i.subscription_id === guarded.subscription), false)
  assert.equal(future.filter(i => i.subscription_id === subscription).length, 1)
  const [later] = future.filter(i => i.subscription_id === subscription)
  assert.equal(later.total_cents, 18999)
  await refuseAttempt(h, api, finance, customer, later.id, due)
  await h.restart('2027-02-15T17:00:00Z')
  const stillHeld = await guarded.review()
  assert.deepEqual(stillHeld.reviews, changed.reviews)
  assert.equal(stillHeld.hold, stop.hold)
  assert.deepEqual((await guarded.detail()).renewal.events, [])
  const open = () => h.api('invoices/' + later.id, peer.cookie)
  const bill = await open()
  assert.deepEqual([bill.balanceCents, bill.attempt_count, bill.next_payment_attempt], [18999, 1, null])
  assert.deepEqual([bill.subscription_id, bill.status, bill.period_start, bill.period_end, bill.due_date, bill.paidCents],
    [subscription, 'issued', '2027-01-01', '2028-01-01', '2027-01-31', 0])
  await historical()
  const mailCount = h.mails.length
  const jobs = await api('job-runs')
  const current = await review()
  assert.equal(current.target, null)
  assert.deepEqual(current.reviews, next.reviews)
  const after = await detail()
  assert.deepEqual(after.renewal.events.map(e => [e.term_id, e.cycle, e.effective_date, e.kind]),
    [[term, 0, '2027-01-01', 'renew']])
  const active = after.renewal.terms.find(t => t.status === 'active')
  assert.deepEqual([active.id, active.cycle, active.end_date, active.auto_renew], [term, 1, '2028-01-01', 1])
  assert.deepEqual(await signed(), restored)
  await api('term.hold', { ...next.target, instruction, confirm: true }, 409)
  const portal = await sub.portal()
  for (const body of [await h.page(portal), await (await h.raw(portal, { headers: { accept: 'application/json' } })).text(),
    JSON.stringify([await sub.detail(), bill, await api('audit'), h.mails])])
    assert.doesNotMatch(body, /LAB-43[12]/)
  assert.deepEqual(await open(), bill)
  assert.deepEqual(await detail(), after)
  assert.deepEqual(await review(), current)
  assert.deepEqual(await api('job-runs'), jobs)
  assert.equal(h.mails.length, mailCount)
  assert.equal(edge.writes.length, 1)
  console.log('LAB historical dispute, replacement, rollover and separate overdue attempt passed')
}

// Independent synthetic fixture for an issued invoice with a terminal refusal.
async function refuseAttempt(h, api, finance, customer, invoice, instant) {
  const ownerFactor = await api('mfa.totp.start', {})
  await api('mfa.totp.confirm', { factor: ownerFactor.factor, code: totp(ownerFactor.secret, Date.parse(instant)) })
  const factor = await h.api('mfa.totp.start', finance.cookie, {})
  await h.api('mfa.totp.confirm', finance.cookie, { factor: factor.factor, code: totp(factor.secret, Date.parse(instant)) })
  await api('collection.customer.bind', { customer, confirm: true, account_ref: 'synthetic-nectar-native-account-1',
    stripe_customer_ref: 'synthetic-nectar-native-customer-1' })
  const issue_date = instant.slice(0, 10)
  const request = await api('automatic.collection.prepare', { invoice, issue_date, enable_retries: true })
  const session = await api('portal.session.issue', { customer, origin: h.origin, audience: 'hosted' })
  const basis = { request: request.id, basis_hash: request.basis }
  assert.equal((await h.raw('/portal/automatic-collections/' + request.id + '?session=' + session.token,
    { body: { ...basis, accept: true } })).status, 200)
  await h.api('automatic.collection.decide', finance.cookie, { ...basis, decision: 'approved', confirm: true })
  edge.rules.set('synthetic-nectar-native-card-1', { code: 'stolen_card', recoverAt: Infinity, advice: 'do_not_try_again' })
  await api('invoice.approve', { invoice, acknowledge: true })
  await api('invoice.finalise', { invoice, issue_date })
}
