import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { accessToken, autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { trialLab } from './trial-staff-lab.mjs'
import { harnessOptions as reviewOptions, workspace } from './renewal-review.mjs'
import { nativeCollectionEdge } from './native-collection.mjs'

let edge
export function harnessOptions() {
  edge = nativeCollectionEdge()
  return { ...reviewOptions(), stripeFetch: edge.fetch }
}

export async function invoiceHandoffFlow(h, owner) {
  const { api, create, runs, pay } = await workspace(h, owner)
  const account = await create('handoff'), control = await create('independent')
  const { customer, subscription } = account
  const annual = await runs('2026-01')
  for (const sub of [account, control]) await pay(sub, annual)
  async function bill(customer, description) {
    const date = '2026-09-01'
    const { charge } = await api('charge.add', { customer, amount: '120', description, taxable: false, effective_date: date })
    const { id: invoice } = await api('invoice.manual', { customer, charges: [charge], service_date: date })
    await api('invoice.approve', { invoice, acknowledge: true })
    await api('invoice.finalise', { invoice, issue_date: date })
    const { lines } = await api('invoices/' + invoice)
    return { customer, invoice, line: lines[0].id }
  }
  const a = await bill(customer, 'Training'), b = await bill(customer, 'Setup')
  const c = await bill(control.customer, 'Training')
  await h.advanceClock('2026-11-02T17:00:00Z')
  const { agent, finance, peer, reader } = await trialLab(h, owner)
  await agent.adopt(autonomousPolicy())
  const read = path => h.api(path, peer.cookie)
  const record = async id => (await read('customers/' + id)).billingRecord
  const receipt = payment => read('payments/' + payment + '/receipt')
  const term = await account.request(), other = await control.request()
  const { hold } = await api('term.hold', term)
  const stop = await api('term.hold', other)
  const renewal = 'nectar.renewal.dispute', due = 'nectar.reminder.due'
  const billing = 'nectar.customer.billing'
  const grants = {
    [renewal]: 'read.renewal_dispute', [due]: 'read.reminder_due',
    [billing]: 'read.customers read.subscriptions read.invoices read.payments',
  }
  async function call(name, args, scope = grants[name], who = name === billing ? null : peer) {
    const token = await accessToken(agent, { ...who?.claims, scope })
    return agent.tool(name, args, { token })
  }
  async function signed(name, args, who) {
    const answer = await call(name, args, grants[name], who)
    assert.equal(answer.status, 200)
    assert.equal(errorCode(answer), null)
    assert.doesNotMatch(JSON.stringify(answer.result), /review-431|private-120|handoff-question|staff-only/i)
    return answer.result.structuredContent
  }
  const terms = (args = { subscription, hold }) => signed(renewal, args)
  const last = async () => (await signed(billing, { customer })).lastCharge
  const queue = async () => (await signed(due, {})).invoices.filter(row => row.customer === customer)
  const review = () => read(account.reviewPath)
  const original = await review()
  const email = 'invoice-reader@example.test'
  await api('access.give', { email, name: 'Invoice reader', role: 'collections' })
  const collections = await h.signIn(email, { requested: true })
  const invoiceRead = path => h.api(path, collections)
  await h.api(account.reviewPath, collections, undefined, 403)
  await h.api('cadences', reader.cookie, undefined, 403)
  await h.api(account.reviewPath, reader.cookie, undefined, 403)
  assert.equal(errorCode(await call(renewal, { subscription, hold }, grants[due])), 'insufficient_scope')
  assert.equal(errorCode(await call(due, {}, grants[renewal])), 'insufficient_scope')
  assert.equal(errorCode(await call(renewal, { subscription, hold }, grants[renewal], reader)), 'insufficient_scope')
  assert.equal(errorCode(await call(billing, { customer }, grants[billing], peer)), 'insufficient_scope')
  assert.equal(errorCode(await call(billing, { invoice: a.invoice })), 'invalid_arguments')
  assert.deepEqual(await terms({ subscription, hold: stop.hold }), { available: false })

  async function portal(id) {
    const { token } = await api('portal.session.issue', { customer: id, origin: h.origin, audience: 'hosted' })
    return (invoice, suffix = '') => '/portal/invoices/' + invoice + suffix + '?session=' + encodeURIComponent(token)
  }
  const first = await portal(customer), second = await portal(c.customer)
  async function dispute(row, session) {
    const body = { line: row.line, amount_cents: 12000, reason: 'Private-120 disputed service' }
    const response = await h.raw(session(row.invoice, '/disputes'), { body })
    assert.equal(response.status, 200)
    const { id, status } = await response.json()
    assert.equal(status, 'pending')
    return { ...row, dispute: id }
  }
  const body = { line: b.line, amount_cents: 12000, reason: 'Wrong bill' }
  assert.equal((await h.raw(first(a.invoice, '/disputes'), { body })).status, 404)
  assert.equal((await h.raw(second(b.invoice, '/disputes'), { body })).status, 404)
  // A real but stale ID from the same customer. Direct closure never held B.
  const old = await dispute(b, first)
  const close = (dispute, status) => h.api('cadence.resolve', peer.cookie, { dispute, outcome: 'Review complete' }, status)
  await close(old.dispute)
  await inspect(old, 'resolved')
  const target = await dispute(a, first), noWithdrawal = await dispute(c, second)
  async function inspect({ customer, invoice, line, dispute }, status) {
    const history = (await record(customer)).invoiceDisputes
    const match = history.filter(d => d.invoice_id === invoice && d.line_id === line && d.id === dispute)
    assert.deepEqual(match.map(d => [d.status, d.currency, d.amount_cents, d.reason]),
      [[status, 'USD', 12000, 'Private-120 disputed service']])
    const report = await read('cadences')
    const row = report.invoices.find(i => i.id === invoice)
    const held = status === 'held'
    assert.deepEqual([row.balanceCents, row.disputedCents, row.collectibleCents, row.disputes.map(d => d.id)],
      held ? [12000, 12000, 0, [dispute]] : [12000, 0, 12000, []])
    if (status !== 'pending') {
      const saved = report.disputes.find(d => d.id === dispute)
      assert.equal(saved.recorded_by, invoice === b.invoice ? 'customer:' + customer : finance.member.email)
      assert.equal(saved.resolved_by, held ? null : peer.member.email)
      assert.deepEqual([saved.invoice_id, saved.line_id, saved.amount_cents, saved.portal_request, !!saved.resolved_at],
        [invoice, line, 12000, 1, !held])
    }
  }
  await inspect(target, 'pending')
  const stale = (await record(customer)).invoiceDisputes.find(d => d.id === old.dispute)
  assert.deepEqual([stale.status, stale.invoice_id, stale.amount_cents], ['resolved', b.invoice, 12000])
  assert.notEqual(stale.invoice_id, target.invoice)
  for (const { dispute } of [target, noWithdrawal])
    await h.api('cadence.dispute.hold', finance.cookie, { dispute })
  await inspect(target, 'held')
  const desk = (await invoiceRead('cadences')).invoices.find(i => i.id === a.invoice)
  assert.deepEqual([desk.disputedCents, desk.collectibleCents, desk.disputes[0].id], [12000, 0, target.dispute])
  await h.api('cadence.resolve', collections, { dispute: target.dispute, outcome: 'Review complete' }, 403)
  const held = await signed(renewal, { subscription, hold }, finance)
  assert.deepEqual([held.review, held.currentHold, held.currentAutomaticRenewal, held.paidFrom, held.paidUntil],
    ['held', 'this', 'off', '2026-01-01', '2027-01-01'])
  const heldQueue = await queue()
  assert.deepEqual(heldQueue.map(row => row.invoice).sort(), [a.invoice, b.invoice].sort())
  for (const row of heldQueue) assert.deepEqual([row.hold, row.balanceCents], ['account_disputed', 12000])
  const sibling = (await read('cadences')).invoices.find(i => i.id === b.invoice)
  assert.deepEqual([sibling.disputedCents, sibling.collectibleCents], [0, 12000])
  assert.equal(await last(), null)
  const questions = ['Handoff-question: Is service still available?', 'Handoff-question: Which training dates?']
  for (const body of questions)
    await h.api('note.add', finance.cookie, { kind: 'customer', record: customer, body })
  await h.restart()
  const notes = await read('notes/customer/' + customer)
  assert.deepEqual(notes.map(n => [n.author, n.body]).sort(), questions.map(q => [finance.member.email, q]).sort())
  await inspect(target, 'held')
  assert.deepEqual(await terms(), held)
  assert.deepEqual(await queue(), heldQueue)
  assert.deepEqual(await review(), original)
  assert.equal(await account.access('2026-12-31'), true)

  const snapshot = async () => ({
    a: await read('invoices/' + a.invoice), b: await read('invoices/' + b.invoice),
    disputes: await read('cadences'), review: await review(), payments: await read('payments'),
    subscription: await read('subscriptions/' + subscription), notices: await read('notices'),
    jobs: await api('job-runs'), mails: h.mails.length, calls: edge.calls.length,
  })
  // External correspondence stays outside Nectar. Each checkpoint is a new private read.
  // Nov 3 withdraws the objection to A. Nov 4 separately authorizes only A.
  // C has neither response. The same native observations must hold for both.
  for (const at of ['2026-11-03T17:00:00Z', '2026-11-04T17:00:00Z']) {
    await h.advanceClock(at)
    const before = await snapshot()
    await inspect(target, 'held')
    await inspect(noWithdrawal, 'held')
    assert.deepEqual(await terms(), held)
    assert.equal(await last(), null)
    assert.deepEqual((await queue()).map(row => row.hold), ['account_disputed', 'account_disputed'])
    assert.deepEqual(await review(), { ...original, day: at.slice(0, 10) })
    assert.deepEqual((await record(customer)).processorPayments, [])
    assert.deepEqual(await snapshot(), before)
  }
  await close(randomUUID(), 404)
  await close(old.dispute, 409)
  await inspect(target, 'held')
  await close(target.dispute)
  await close(target.dispute, 409)
  await inspect(target, 'resolved')
  await inspect(noWithdrawal, 'held')
  assert.deepEqual((await queue()).map(row => row.hold), [null, null])
  assert.deepEqual(await review(), { ...original, day: '2026-11-04' })
  assert.deepEqual(await terms(), held)
  assert.equal(await last(), null)

  // Adverse control. A staff assertion can resume the other term while its invoice remains disputed.
  const otherReview = await read(control.reviewPath)
  await h.api('term.resolve', peer.cookie, { ...otherReview.target, hold: stop.hold, decision: 'restore',
    evidence: 'Staff-only assumption', confirm: true, customer_reaffirmed: true })
  const resumed = await terms({ subscription: control.subscription, hold: stop.hold })
  assert.deepEqual([resumed.review, resumed.currentHold, resumed.currentAutomaticRenewal], ['restored', 'none', 'on'])
  await inspect(noWithdrawal, 'held')
  await close(noWithdrawal.dispute)
  await inspect(noWithdrawal, 'resolved')
  assert.deepEqual(await terms({ subscription: control.subscription, hold: stop.hold }), resumed)

  // Independent fixture events, never a response to a read. B succeeds, A declines.
  assert.equal(edge.intents.size, 0)
  edge.capturedAt('2026-11-04T17:00:00Z')
  await api('collection.customer.bind', { customer, account_ref: 'synthetic-nectar-native-account-1',
    stripe_customer_ref: 'synthetic-nectar-native-customer-1', confirm: true })
  const attempt = async invoice => {
    const request = await api('collection.prepare', { invoice })
    return api('collection.confirm', request.instructions.confirm)
  }
  const paid = await attempt(b.invoice)
  assert.equal(paid.status, 'collected')
  const lookalike = { date: '2026-11-04', amountCents: 12000, currency: 'USD', adjustments: [] }
  assert.deepEqual(await last(), lookalike)
  edge.refuseNext('card_declined')
  const refused = await attempt(a.invoice)
  assert.equal(refused.status, 'declined')
  const evidence = async () => {
    const { processorPayments, receipts } = await record(customer)
    const attempts = invoice => processorPayments.filter(p => p.invoice === invoice && p.customer === customer)
      .map(p => [p.id, p.status, p.amountCents, p.captured, p.payment])
    assert.deepEqual(attempts(a.invoice), [[refused.id, 'declined', 12000, false, null]])
    assert.deepEqual(attempts(b.invoice), [[paid.id, 'collected', 12000, true, paid.payment_id]])
    return receipts.filter(r => r.allocations.some(entry => entry.invoice === a.invoice))
  }
  assert.deepEqual(await evidence(), [])
  assert.deepEqual(await last(), lookalike)
  assert.equal((await read('invoices/' + a.invoice)).balanceCents, 12000)
  assert.deepEqual(await signed(billing, { customer, invoice: a.invoice }), await signed(billing, { customer }))
  const otherReceipt = await receipt(paid.payment_id)
  assert.deepEqual(otherReceipt.allocations.map(r => [r.id, r.invoice, r.amountCents]), [[paid.allocation_id, b.invoice, 12000]])
  assert.deepEqual(otherReceipt.provenance.map(p => [p.kind, p.id, p.invoice]), [['native_card_collection', paid.id, b.invoice]])

  // A later recorded transfer does not convert the declined card attempt into a capture.
  await h.advanceClock('2026-11-05T17:00:00Z')
  const { payment } = await api('payment.record', { customer, amount: '120', received_on: '2026-11-05',
    method: 'bank_transfer', reference: 'synthetic-training' })
  assert.deepEqual(await evidence(), [])
  assert.equal((await receipt(payment)).unallocatedCents, 12000)
  await api('payment.allocate', { payment, invoice: a.invoice, amount: '120' })
  await h.api('job-runs', peer.cookie, undefined, 403)
  const buyerView = (await portal(customer))(a.invoice)
  const before = await snapshot()
  await h.restart(undefined, process.env.NECTAR_INVOICE_BASE)
  assert.deepEqual(await snapshot(), before)
  if (process.env.NECTAR_INVOICE_BASE) await h.restart(undefined, 'dist/server')
  const allocated = await receipt(payment)
  assert.deepEqual(await evidence(), [allocated])
  const limited = (await invoiceRead('customers/' + customer)).billingRecord
  const full = await record(customer)
  assert.deepEqual(limited.invoiceDisputes, full.invoiceDisputes)
  assert.deepEqual(limited.processorPayments, full.processorPayments)
  assert.deepEqual(await invoiceRead('payments/' + payment + '/receipt'), allocated)
  assert.equal((await invoiceRead('invoices/' + a.invoice)).balanceCents, 0)
  assert.deepEqual([allocated.customer, allocated.method, allocated.currency, allocated.unallocatedCents, allocated.provenance],
    [customer, 'bank_transfer', 'USD', 0, []])
  assert.deepEqual(allocated.allocations.map(r => [r.invoice, r.amountCents]), [[a.invoice, 12000]])
  assert.notEqual(allocated.number, otherReceipt.number)
  assert.deepEqual(await last(), lookalike)
  assert.deepEqual(await queue(), [])
  assert.deepEqual(await terms(), held)
  const prior = await receipt(term.receipt)
  const service = await read('invoices/' + term.invoice)
  assert.deepEqual([service.customer_id, service.subscription_id, service.period_start, service.period_end,
    service.balanceCents, prior.number], [customer, subscription, held.paidFrom, held.paidUntil, 0, held.receiptNumber])
  assert.deepEqual(prior.allocations.map(r => [r.invoice, r.amountCents]), [[term.invoice, 10000]])
  assert.deepEqual([before.a.balanceCents, before.b.balanceCents, before.review.hold], [0, 0, hold])
  assert.equal(await account.access('2026-12-31'), true)
  assert.doesNotMatch(await h.page(buyerView), /review-431|handoff-question|staff-only/i)
  assert.deepEqual(await snapshot(), before)
  console.log('Private invoice handoff, independent renewal, failed attempt and exact receipt passed')
}
