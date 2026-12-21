// Built Worker, ordinary sessions and persisted D1. Only network edges are synthetic.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { file } from './harness.mjs'
import { publishPrice } from './price-helper.mjs'
import { retryEdge } from './retry-edge.mjs'
import { totp } from './mfa.mjs'

const initial = '2026-10-22T17:00:00Z', expiry = '2027-01-01T08:00:00Z'
const instruction = '  Do not renew.\nPrivate <review-431> & original wording.  '
const resolve = (review, decision = 'nonrenewal') => ({
  ...review.target, hold: review.hold, decision, confirm: true,
  evidence: 'Synthetic verified follow-up 812', ...(decision === 'restore' ? { customer_reaffirmed: true } : {}),
})
let edge, pendingDebit
export function harnessOptions() {
  const persistence = mkdtempSync(join(homedir(), 'nectar-review-'))
  process.once('exit', () => rmSync(persistence, { recursive: true, force: true }))
  edge = retryEdge()
  return { persistence, assets: true, localTime: initial, stripeSecret: 'synthetic-nectar-1',
    stripeFetch: async request => {
      if (pendingDebit && request.method === 'POST' && new URL(request.url).pathname === '/v1/payment_intents') {
        pendingDebit.started()
        await pendingDebit.wait
      }
      return edge.fetch(request)
    } }
}

export async function workspace(h, owner) {
  const api = (name, body, status) => h.api(name, owner, body, status)
  await api('portal.configure', { hosts: [h.origin], parents: [] })
  const product = (await api('product.create', { code: 'review-service', name: 'Synthetic annual access' })).id
  await api('feature.grant', { product, feature: 'review-access' })
  const price = (await publishPrice(h, owner, { product, kind: 'flat', unit_amount: '100', taxable: false,
    billing_interval: 'annual', billing_timing: 'advance' })).id
  const runs = async period => (await api('runs/' + (await api('billrun.prepare', { period })).id)).invoices
  const schedule = async (at, cron = '0 14 * * *') => {
    const response = await h.raw(`/cdn-cgi/local/scheduled?time=${Date.parse(at)}&cron=${encodeURIComponent(cron)}`)
    assert.equal(response.status, 200)
    const run = (await api('job-runs')).runs[0]
    assert.equal(run.status, 'completed')
    for (const job of ['automatic-collections', 'payment-retries', 'invoice-automation', ...(cron === '* * * * *' ? [] : ['renewals'])])
      assert.equal(run.jobs.find(row => row.job === job).status, 'completed')
  }
  const create = async (name, start = '2026-01-01', existing) => {
    const customer = existing ?? (await api('customer.create', { external_id: 'synthetic-' + name, name, billing_email: name + '@example.test' })).id
    const subscription = (await api('subscription.create', { customer, start_date: start, term_months: 12, price: [price] })).id
    const path = 'subscriptions/' + subscription, reviewPath = path + '/renewal-review'
    const detail = () => api(path)
    const termRequest = async () => api('term.prepare', { subscription, revision: (await detail()).revision, term_start: start,
      months: 12, auto_renew: true, notice_days: 30, uplift_percent: '0' })
    const { term } = await termRequest()
    await api('term.decide', { term, decision: 'approved', confirm_single: true })
    const review = () => api(reviewPath)
    const request = async () => {
      const { target } = await review()
      assert.ok(target, 'paid service must have an exact review target')
      return { ...target, instruction, confirm: true }
    }
    const access = async date => (await api(`entitlements/${customer}?feature=review-access&date=${date}`)).allowed
    const portal = async () => {
      const session = await api('portal.session.issue', { customer, origin: h.origin, audience: 'hosted' })
      return `/portal/renewal/${subscription}?session=${session.token}`
    }
    return { customer, subscription, detail, term, termRequest, reviewPath, review, request, access, portal, page: '/app/' + path }
  }
  async function pay(sub, invoices, split = false) {
    const invoice = invoices.find(i => i.subscription_id === sub.subscription).id
    await api('invoice.approve', { invoice, acknowledge: true })
    await api('invoice.finalise', { invoice, issue_date: '2026-10-22' })
    for (const amount of split ? ['40', '60'] : ['100']) {
      const { payment } = await api('payment.record', { customer: sub.customer, amount, received_on: '2026-10-22',
        method: 'bank_transfer', reference: 'synthetic-' + invoice + amount })
      await api('payment.allocate', { payment, invoice, amount })
    }
    assert.equal((await api('invoices/' + invoice)).balanceCents, 0)
  }
  return { api, create, runs, pay, schedule }
}

export async function renewalReviewFlow(h, owner) {
  const { api, create, runs, pay, schedule } = await workspace(h, owner)
  const { paths } = await api('openapi')
  for (const operation of [paths['/api/nectar/subscriptions/{id}/renewal-review'].get,
    paths['/api/nectar/term.hold'].post, paths['/api/nectar/term.resolve'].post])
    assert.deepEqual(operation.security, [{ session: [] }])
  const a = await create('held', '2025-01-01')
  await pay(a, await runs('2025-01'))
  const prior = (await a.detail()).invoices[0]
  const priorReceipt = (await api('customers/' + a.customer)).billingRecord.receipts[0]
  assert.equal((await a.review()).target, null, 'Expired even if the timer is late')
  await schedule('2026-01-01T08:00:00Z')
  const b = await create('unrelated'), link = await create('link'), portal = await create('portal')
  const restored = await create('restored'), split = await create('split'), race = await create('race')
  const resolving = await create('resolving')
  const current = await runs('2026-01')
  assert.equal((await a.review()).target, null, 'Last cycle paid, current service still unpaid')
  for (const sub of [a, b, link, portal, restored, race, split, resolving]) await pay(sub, current, sub === split)
  assert.equal((await split.review()).target, null, 'Two receipts are ambiguous even at zero balance')
  const request = await a.request(), other = await b.request()
  assert.equal(request.cycle, 1)
  const receipt = () => api('payments/' + request.receipt + '/receipt')
  const original = await receipt(), invoice = await api('invoices/' + request.invoice)
  assert.equal(original.number, request.receipt_number)
  assert.equal(original.allocations[0].invoice, request.invoice)
  const member = async role => {
    const email = role + '-review@example.test'
    await api('access.give', { email, name: 'Review ' + role, role })
    return h.signIn(email, { requested: true })
  }
  const reader = await member('support'), finance = await member('finance')
  const agent = { bearer: (await api('credential.issue', { name: 'Synthetic reader', scopes: ['prepare'] })).key }
  for (const who of [reader, agent, null]) {
    await h.api(a.reviewPath, who, undefined, who ? 403 : 401)
    for (const action of ['term.hold','term.resolve']) await h.api(action, who, request, who ? 403 : 401)
  }
  assert.equal((await h.raw('/api/nectar/term.hold', { cookie: owner, body: request, headers: { origin: 'https://wrong.example.test' } })).status, 403)
  const duplicate = new URLSearchParams(request)
  duplicate.append('receipt', other.receipt)
  assert.equal((await h.raw('/api/nectar/term.hold', { cookie: owner, form: duplicate })).status, 400)
  for (const mismatch of [{ customer: other.customer }, { customer_revision: other.customer_revision },
    { subscription: other.subscription }, { term: other.term }, { revision: other.revision }, { term_revision: other.term_revision },
    { renewal_date: '2028-01-01' }, { cycle: 0 }, { receipt_number: other.receipt_number },
    { receipt: other.receipt, receipt_number: other.receipt_number }, { invoice: other.invoice },
    { invoice: prior.id, receipt: priorReceipt.payment, receipt_number: priorReceipt.number }])
    await api('term.hold', { ...request, ...mismatch }, 409)
  for (const invalid of [{ confirm: false }, { instruction: '  ' }, { instruction: 'a\0b' }, { instruction: 'x'.repeat(4001) }, { resume_date: '2027-02-01' }])
    await api('term.hold', { ...request, ...invalid }, 400)
  assert.equal((await a.review()).reviews.length, 0)
  await h.rejectAudit('term.hold')
  await api('term.hold', request, 500)
  await h.rejectAudit(null)
  assert.deepEqual(await a.request(), request)
  const beforeMail = h.mails.length
  const responses = await Promise.all([owner, finance].map(cookie => h.raw('/api/nectar/term.hold', { cookie, body: request })))
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409])
  const result = await responses.find(r => r.status === 200).json()
  assert.equal(result.paymentAuthority, false)
  const saved = await h.api(a.reviewPath, finance)
  assert.equal(saved.reviews.length, 1)
  assert.equal(saved.reviews[0].instruction, instruction)
  assert.equal(saved.hold, result.hold)
  assert.equal(saved.canRestore, true)
  assert.equal(h.mails.length, beforeMail)
  await api('term.hold', request, 409)
  const detail = await a.detail()
  assert.equal(detail.renewal.terms[0].cancelled_at, null)
  assert.equal(detail.renewal.terms[0].auto_renew, 0)
  assert.equal(detail.lifecycle.length, 0)
  assert.equal(detail.end_date, request.renewal_date)
  assert.deepEqual(await receipt(), original)
  assert.deepEqual(await api('invoices/' + request.invoice), invoice)
  assert.equal(await a.access('2026-12-31'), true)
  const staff = await h.page(a.page, finance)
  assert.match(staff, /Renewal on hold/)
  assert.match(staff, /&lt;review-431&gt;/)
  assert.doesNotMatch(staff, /<review-431>/)
  const decisions = resolve(saved, 'restore')
  await h.api('term.resolve', reader, decisions, 403)
  await h.api('term.resolve', agent, decisions, 403)
  await api('term.resolve', { ...decisions, customer_reaffirmed: false }, 400)
  await api('term.resolve', { ...decisions, hold: other.term }, 409)
  await api('term.resolve', { ...decisions, evidence: '' }, 400)
  const termChange = await a.termRequest()
  await h.api('term.decide', finance, { term: termChange.term, decision: 'approved' }, 409)
  assert.equal((await a.detail()).end_date, request.renewal_date)
  await h.rejectAudit('term.resolve')
  await api('term.resolve', decisions, 500)
  await h.rejectAudit(null)
  assert.deepEqual(await a.review(), saved)
  const restoredTarget = await restored.request()
  assert.match(await h.page(restored.page, finance), /Hold renewal for review/)
  assert.equal((await h.submit('term.hold', finance, restoredTarget, restored.page)).searchParams.get('notice'), 'Saved.')
  const restore = resolve(await restored.review(), 'restore')
  assert.equal((await h.submit('term.resolve', finance, restore, restored.page)).searchParams.get('notice'), 'Saved.')
  await api('term.resolve', restore, 409)
  assert.equal((await restored.review()).reviews[0].status, 'restored')
  assert.equal((await restored.detail()).renewal.terms[0].auto_renew, 1)
  const cancellationPath = new URL((await api('term.link', { term: link.term })).cancelUrl).pathname
  await api('term.hold', await link.request())
  const cancelPage = await h.page(cancellationPath)
  assert.match(cancelPage, /Cancel renewal/)
  assert.doesNotMatch(cancelPage, /review-431|value="save"/)
  assert.equal((await h.raw(cancellationPath, { form: new URLSearchParams({ confirm: 'cancel' }) })).status, 200)
  assert.ok((await link.detail()).renewal.terms[0].cancelled_at)
  const keyedRequest = await portal.request()
  const replay = () => h.raw('/api/nectar/term.hold', { cookie: owner, body: keyedRequest, headers: { 'idempotency-key': 'review-once' } })
  assert.equal((await replay()).status, 200)
  const repeated = await replay()
  assert.equal(repeated.headers.get('idempotent-replayed'), 'true')
  assert.doesNotMatch(await repeated.text(), /review-431/)
  const portalBefore = await portal.review(), path = await portal.portal()
  const data = await (await h.raw(path, { headers: { accept: 'application/json' } })).json()
  assert.deepEqual([data.term.autoRenew, data.term.cancelled, data.save], [false, false, null])
  assert.match(await h.page(path), /Cancel renewal/)
  assert.equal((await h.raw(path, { body: { basis: data.basis, confirm: 'cancel' } })).status, 200)
  assert.equal((await replay()).status, 409, 'Cached hold cannot falsely confirm after customer cancellation')
  await api('term.resolve', resolve(portalBefore, 'restore'), 409)
  const cancelled = await portal.review()
  assert.equal(cancelled.canRestore, false)
  await api('term.resolve', resolve(cancelled, 'restore'), 409)
  await h.api('term.resolve', finance, resolve(cancelled))
  assert.equal((await replay()).status, 409)
  assert.ok((await portal.detail()).renewal.terms[0].cancelled_at)
  await api('term.hold', await resolving.request())
  const open = await resolving.review()
  const endings = await Promise.all([
    h.raw('/api/nectar/term.resolve', { cookie: owner, body: resolve(open) }),
    h.raw('/api/nectar/term.resolve', { cookie: finance, body: resolve(open, 'restore') }),
  ])
  assert.deepEqual(endings.map(r => r.status).sort(), [200, 409])
  const winner = endings[0].status === 200 ? 'nonrenewal' : 'restored'
  assert.equal((await resolving.review()).reviews[0].status, winner)
  assert.equal((await resolving.detail()).renewal.terms[0].auto_renew, winner === 'restored' ? 1 : 0)
  const beforeChange = await race.request()
  const changing = await race.termRequest()
  const compete = await Promise.all([
    h.raw('/api/nectar/term.hold', { cookie: owner, body: beforeChange }),
    h.raw('/api/nectar/term.decide', { cookie: finance, body: { term: changing.term, decision: 'approved' } }),
  ])
  assert.deepEqual(compete.map(r => r.status).sort(), [200, 409])
  await api('term.hold', beforeChange, 409)
  const left = (await a.review()).reviews[0]
  assert.deepEqual(left, saved.reviews[0])
  const audit = await api('audit')
  assert.equal(audit.filter(e => e.action === 'term.hold' && e.subject === a.subscription).length, 1)
  for (const value of [audit, detail, data, await h.page(a.page, reader), await api('customers/' + a.customer),
    await h.page('/app/exports/subscriptions.csv', owner), await h.page('/app/payments/' + request.receipt + '/receipt', owner),
    await h.api('subscriptions/' + a.subscription, agent), h.mails])
    assert.doesNotMatch(JSON.stringify(value), /review-431|follow-up 812/)
  const reviewer = (await api('members')).find(m => m.role === 'finance')
  await api('access.end', { member: reviewer.id })
  await h.api(a.reviewPath, finance, undefined, 401)
  await h.api('term.resolve', finance, decisions, 401)

  await h.restart('2026-12-03T17:00:00Z')
  assert.equal((await a.review()).reviews[0].instruction, instruction)
  await api('term.resolve', decisions, 409)
  await schedule('2026-12-03T17:00:00Z')
  assert.equal((await a.detail()).renewal.notices.length, 0)
  assert.equal((await b.detail()).renewal.notices.length, 1)
  await h.advanceClock(expiry)
  await schedule(expiry)
  await schedule(expiry)
  assert.equal((await a.detail()).renewal.events.length, 1, 'Only the prior cycle rolled')
  assert.equal((await b.detail()).renewal.events[0].kind, 'renew')
  assert.equal((await portal.detail()).renewal.events[0].kind, 'end')
  assert.equal((await restored.detail()).renewal.events[0].kind, 'renew')
  assert.equal((await resolving.detail()).renewal.events[0].kind, winner === 'restored' ? 'renew' : 'end')
  assert.equal(await a.access('2027-01-01'), false)
  assert.equal(await b.access('2027-01-01'), true)
  await api('term.hold', other, 409)
  await api('term.resolve', decisions, 409)
  await h.restart('2028-01-02T18:00:00Z')
  await schedule('2028-01-02T18:00:00Z')
  assert.equal((await a.review()).reviews[0].status, 'held')
  assert.equal((await a.detail()).end_date, '2027-01-01')
  const close = resolve(await a.review())
  assert.equal((await api('term.resolve', close)).status, 'nonrenewal')
  await api('term.resolve', close, 409)
  await schedule('2028-01-02T18:00:00Z')
  const ended = await a.detail()
  assert.deepEqual(ended.renewal.events.map(e => e.kind), ['renew', 'end'])
  assert.equal(ended.end_date, '2027-01-01')
  assert.deepEqual(await receipt(), original)
  for (const month of ['2027-01', '2028-01']) {
    const drafts = await runs(month)
    assert.ok(!drafts.some(i => i.subscription_id === a.subscription), 'No catch-up billing')
    assert.ok(drafts.some(i => i.subscription_id === b.subscription))
  }
  assert.equal(edge.writes.length, 0)
  await checkImport(h, owner, request)
  const erase = await api('erasure.request', { customer: a.customer })
  await api('erasure.verify', { request: erase.id, reason: 'Verified synthetic customer',
    evidence: file('evidence.txt', 'Independent identity evidence', 'text/plain') })
  await api('erasure.approve', { request: erase.id, confirm: true })
  await api(a.reviewPath, undefined, 410)
  assert.equal((await h.database.prepare('SELECT COUNT(*) AS n FROM nc_renewal_holds WHERE customer_id=?').bind(a.customer).first()).n, 0)
  console.log('SUB-004 paid receipt, private review, cancellation, stale writes, expiry, restart, access and erasure passed')
}

async function checkImport(h, owner, request) {
  const api = (name, body, status) => h.api(name, owner, body, status)
  const files = {}
  for (const name of ['manifest','customers','products','prices','subscriptions','invoices','meters']) {
    const filename = name + '.json'
    files[name] = file(filename, await readFile(new URL('../fixtures/stripe/' + filename, import.meta.url)), 'application/json')
  }
  const { fingerprint } = await api('import.preview', files)
  await api('import.apply', { ...files, fingerprint })
  const account = (await api('customers')).find(c => c.external_id === 'cus_NcAtlasFreight01')
  const sub = (await api('customers/' + account.id)).subscriptions[0]
  assert.equal(sub.billing_mode, 'shadow')
  assert.equal((await api('subscriptions/' + sub.id + '/renewal-review')).target, null)
  await api('term.hold', { ...request, subscription: sub.id, customer: account.id, revision: sub.revision }, 409)
}

// Exercise the adverse order: an approved next-period invoice and its own
// retry consent already exist when the staff review commits. Time travel
// only stages the stale queue; no table or application code is substituted.
export async function renewalDebitFlow(h, owner) {
  const { api, create, runs, pay, schedule } = await workspace(h, owner)
  const held = await create('queued'), control = await create('control'), issued = await create('already-issued', undefined, control.customer)
  const paid = await runs('2026-01')
  for (const sub of [held, control, issued]) await pay(sub, paid)
  for (const [customer, n] of [[held.customer, 1], [control.customer, 4]]) {
    await api('collection.customer.bind', { customer, confirm: true, account_ref: 'synthetic-nectar-native-account-1',
      stripe_customer_ref: 'synthetic-nectar-native-customer-' + n })
  }
  const heldRequest = await held.request(), controlRequest = await control.request(), issuedRequest = await issued.request()
  const receipts = async () => (await api('customers/' + held.customer)).billingRecord.receipts
  const original = await receipts()
  assert.deepEqual(original.map(r => r.payment), [heldRequest.receipt])
  const move = async date => { edge.setTime(Date.parse(date)); await h.advanceClock(date) }
  await move(expiry)
  const future = await runs('2027-01')
  const factor = await api('mfa.totp.start', {})
  await api('mfa.totp.confirm', { factor: factor.factor, code: totp(factor.secret, Date.parse(expiry)) })
  const queue = async sub => {
    const invoice = future.find(row => row.subscription_id === sub.subscription).id
    const request = await api('automatic.collection.prepare', { invoice, issue_date: '2027-01-01', enable_retries: true })
    const session = await api('portal.session.issue', { customer: sub.customer, origin: h.origin, audience: 'hosted' })
    const accepted = await h.raw(`/portal/automatic-collections/${request.id}?session=${session.token}`,
      { body: { request: request.id, basis_hash: request.basis, accept: true } })
    assert.equal(accepted.status, 200)
    const active = await api('automatic.collection.decide', { request: request.id, basis_hash: request.basis,
      decision: 'approved', confirm: true, confirm_single: true })
    assert.equal(active.status, 'active')
    await api('invoice.approve', { invoice, acknowledge: true })
    return invoice
  }
  const stopped = await queue(held), allowed = await queue(control), tooLate = await queue(issued)
  const queued = async () => (await api('automatic-collections')).find(r => r.invoice === stopped)
  const authorized = await queued()
  assert.equal(authorized.status, 'active')
  assert.ok(authorized.acceptedAt && authorized.approvedAt && authorized.quote.retryPolicy)
  const issue = (invoice, status) => api('invoice.finalise', { invoice, issue_date: '2027-01-01' }, status)
  assert.equal(edge.writes.length, 0)
  const started = Promise.withResolvers(), release = Promise.withResolvers()
  pendingDebit = { started: started.resolve, wait: release.promise }
  const charging = issue(tooLate)
  try {
    await Promise.race([started.promise, charging.then(() => assert.fail('Expected a processor request'))])
    assert.equal((await api('automatic-collections')).find(r => r.invoice === tooLate).status, 'claimed')
    await api('term.hold', issuedRequest, 409)
  } finally {
    release.resolve()
    pendingDebit = null
    await charging
  }
  assert.equal((await api('invoices/' + tooLate)).paidCents, 10000)
  await move(initial)
  await api('term.hold', issuedRequest, 409)
  assert.equal((await issued.review()).target, null, 'Already issued and debited even if a stale clock says upcoming')
  assert.equal((await issued.review()).reviews.length, 0)
  await api('term.hold', { ...controlRequest, receipt: issuedRequest.receipt, receipt_number: issuedRequest.receipt_number }, 409)
  assert.equal((await api('term.hold', heldRequest)).status, 'held')
  const stoppedReview = await held.review()
  // A restore must not let a delayed finalisation consume the old
  // invoice approval and charge its previously authorized payment method.
  const restore = resolve(stoppedReview, 'restore')
  const attempted = await h.raw('/api/nectar/term.resolve', { cookie: owner,
    body: { ...restore, evidence: 'Staff assumption only. No new customer instruction.' } })
  const disposition = await attempted.json()
  await api('term.resolve', restore, 409)
  const after = await held.review()
  assert.deepEqual(await queued(), authorized)
  assert.equal(edge.writes.length, 1)
  await h.restart(expiry)
  edge.setTime(Date.parse(expiry))
  const beforeIssue = edge.writes.length
  const lateIssue = await h.raw('/api/nectar/invoice.finalise', { cookie: owner,
    body: { invoice: stopped, issue_date: '2027-01-01' } })
  await lateIssue.arrayBuffer()
  const observed = await api('invoices/' + stopped)
  assert.deepEqual({
    canRestore: stoppedReview.canRestore, resolve: attempted.status, issue: lateIssue.status,
    invoice: observed.status, paidCents: observed.paidCents, processorWrites: edge.writes.length - beforeIssue,
  }, { canRestore: false, resolve: 409, issue: 409, invoice: 'approved', paidCents: 0, processorWrites: 0 })
  assert.equal(disposition.error, 'renewal_review_changed')
  assert.deepEqual(after, stoppedReview)
  assert.equal((await held.detail()).renewal.terms[0].auto_renew, 0)
  edge.rules.set('synthetic-nectar-native-card-4', { code: 'processing_error', recoverAt: 2 })
  await Promise.all([issue(stopped, 409), issue(allowed)])
  assert.equal((await api('collection.prepare', { invoice: stopped }, 409)).error, 'native_issued_invoice_required')
  assert.equal((await api('automatic.collection.reconcile', { request: authorized.id }, 409)).error, 'automatic_collection_not_claimed')
  const retry = (await api('invoices/' + allowed)).next_payment_attempt
  assert.equal(retry, Date.parse(expiry) + 4 * 3600000)
  assert.equal(edge.writes.length, 2)
  await api('term.hold', controlRequest, 409)
  await schedule(expiry)
  await issue(stopped, 409)
  const retryTime = new Date(retry).toISOString()
  await move(retryTime)
  await schedule(retryTime, '* * * * *')
  await schedule(retryTime, '* * * * *')
  assert.equal(edge.writes.length, 3)
  assert.equal(edge.writes[1].id, edge.writes[2].id, 'Only the control invoice retried')
  assert.ok([...edge.intents.values()].every(({ value }) => value.customer === 'synthetic-nectar-native-customer-4'))
  assert.equal((await api('invoices/' + allowed)).paidCents, 10000)
  const blocked = await api('invoices/' + stopped)
  assert.equal(blocked.status, 'approved')
  assert.equal(blocked.number, null)
  assert.equal((await api('automatic-collections')).find(r => r.invoice === stopped).claimedAt, null)
  assert.equal((await held.detail()).renewal.events.length, 0)
  assert.equal((await control.detail()).renewal.events[0].kind, 'renew')
  assert.deepEqual((await runs('2027-01')).filter(i => i.subscription_id === held.subscription), [])
  assert.equal((await held.review()).reviews[0].status, 'held')
  assert.equal(await held.access('2026-12-31'), true)
  assert.equal(await held.access('2027-01-01'), false)
  // Deliver a delayed tick and the original issue command again after the
  // retry window. Existing authority remains separate and still unclaimed.
  const late = '2027-02-01T14:00:00Z'
  await h.restart(late)
  edge.setTime(Date.parse(late))
  await schedule(late)
  await issue(stopped, 409)
  assert.deepEqual(await queued(), authorized)
  assert.deepEqual(await receipts(), original)
  assert.equal(edge.writes.length, 3)
  assert.equal((await held.detail()).invoices.filter(i => i.status === 'issued').length, 1)
  console.log('SUB-004 preauthorized draft stopped, actual in-flight refusal, unrelated debit and retry through built Worker passed')
}

// The scheduled dispatcher runs invoice automation *before* term rollover.
// Exercise that ordering on a shared customer, with independent same-day work.
export async function renewalTimerFlow(h, owner) {
  const { api, create, runs, pay, schedule } = await workspace(h, owner)
  const stopped = await create('one-account'), sibling = await create('sibling', undefined, stopped.customer)
  const competitor = await create('race-timer'), changed = await create('changed')
  const first = await runs('2026-01')
  for (const sub of [stopped, sibling, competitor, changed]) await pay(sub, first)
  const hold = await stopped.request()
  const siblingTarget = await sibling.request()
  await api('term.hold', { ...hold, receipt: siblingTarget.receipt, receipt_number: siblingTarget.receipt_number }, 409)
  const changedRequest = await changed.request()
  const account = await api('customers/' + changed.customer)
  await api('customer.update', { customer: account.id, revision: account.revision, name: 'Changed account', billing_email: account.billing_email })
  await api('term.hold', changedRequest, 409)
  const latest = await changed.request()
  const repeat = () => h.raw('/api/nectar/term.hold', { cookie: owner, body: latest, headers: { 'idempotency-key': 'changed-account' } })
  assert.equal((await repeat()).status, 200)
  const after = await changed.review()
  await api('customer.update', { customer: account.id, revision: after.target.customer_revision, name: 'New details', billing_email: account.billing_email })
  assert.equal((await repeat()).status, 409)
  await api('term.resolve', resolve(after, 'restore'), 409)
  assert.equal((await changed.review()).canRestore, false)
  await api('term.resolve', resolve(await changed.review(), 'restore'), 409)

  const automation = await api('invoice.automation.prepare', { enabled: true, hour: 6 })
  await api('invoice.automation.decide', { request: automation.request, decision: 'approved', confirm_single: true })
  await api('term.hold', hold)
  const at = '2027-01-01T07:59:59Z'
  await h.advanceClock(at)
  assert.equal(await stopped.access('2026-12-31'), true)
  assert.equal((await stopped.review()).canRestore, false)
  const competing = await competitor.request()
  // The timer crosses local midnight while the staff request uses the
  // preceding second. Whichever commits first owns the observed boundary.
  const [response] = await Promise.all([
    h.raw('/api/nectar/term.hold', { cookie: owner, body: competing }),
    schedule(expiry),
  ])
  assert.ok([200, 409].includes(response.status))
  const billingTime = '2027-01-01T14:00:00Z'
  await h.restart(billingTime)
  await schedule(billingTime)
  const nextIssued = async sub => (await sub.detail()).invoices.filter(i => i.status === 'issued' && i.period_start === '2027-01-01')
  assert.equal((await nextIssued(sibling)).length, 1)
  assert.equal((await sibling.detail()).renewal.events.length, 1)
  for (const sub of [stopped, changed]) {
    assert.deepEqual(await nextIssued(sub), [])
    assert.equal((await sub.detail()).end_date, '2027-01-01')
    assert.equal((await sub.review()).reviews[0].status, 'held')
  }
  const accountAccess = await api(`entitlements/${stopped.customer}?feature=review-access&date=2027-01-01`)
  assert.equal(accountAccess.paths.find(p => p.subscription === stopped.subscription).granted, false)
  assert.equal(accountAccess.paths.find(p => p.subscription === sibling.subscription).granted, true)
  const won = response.status === 200
  assert.equal((await competitor.review()).reviews.length, won ? 1 : 0)
  assert.equal((await competitor.detail()).renewal.events.length, won ? 0 : 1)
  assert.equal((await nextIssued(competitor)).length, won ? 0 : 1)
  assert.equal(edge.writes.length, 0)
  console.log('SUB-004 timer race, enabled automatic invoicing, changed customer and same-account isolation passed')
}

// Two objections can have identical business facts. Recover each by ID
// through Finance's own session, including after the target disappears.
export async function renewalHandoffFlow(h, owner) {
  const { api, create, runs, pay } = await workspace(h, owner)
  const sub = await create('handoff'), peer = await create('peer', undefined, sub.customer)
  const invoices = await runs('2026-01')
  for (const account of [sub, peer]) await pay(account, invoices)
  const email = 'handoff@example.test'
  await api('access.give', { email, name: 'Second reviewer', role: 'finance' })
  const finance = await h.signIn(email, { requested: true })
  const beforeMail = h.mails.length
  const read = path => h.api(path, finance)
  const review = () => read(sub.reviewPath)
  const request = await sub.request(), other = await peer.request()
  const first = await api('term.hold', request)
  const sibling = await api('term.hold', { ...other, instruction: 'Peer objection only' })
  const peerRows = (await peer.review()).reviews
  const original = await sub.review()
  const notes = () => read('notes/customer/' + sub.customer)
  const note = (who, body) => h.api('note.add', who, { kind: 'customer', record: sub.customer, body })
  const questions = [[owner, 'total', 'What is the total on this invoice?'], [finance, 'balance', 'What is still owed?']]
  for (const [who, topic, question] of questions) {
    await h.api('answer.read', who, { customer: sub.customer, invoice: request.invoice, topic, question })
    assert.deepEqual(await notes(), [])
    assert.deepEqual(await review(), original)
  }
  await note(owner, questions[0][2])
  const balance = await note(finance, questions[1][2])
  await note(finance, 'Balance only, following up on ' + balance.note)
  const savedNotes = await notes()
  assert.equal(savedNotes.length, 3)
  assert.deepEqual(await review(), original)
  await h.restart('2026-10-23T17:00:00Z')
  const held = await review()
  assert.deepEqual(await notes(), savedNotes)
  assert.deepEqual(held.reviews, original.reviews)
  assert.equal(held.hold, first.hold)
  assert.equal(held.canRestore, true)
  assert.match(await h.page(sub.page, finance), /&lt;review-431&gt; &amp; original wording/)
  const receiptPath = 'payments/' + held.target.receipt + '/receipt'
  const invoicePath = 'invoices/' + held.target.invoice
  const receipt = await read(receiptPath), invoice = await read(invoicePath)
  assert.deepEqual([receipt.number, receipt.customer, receipt.amountCents, receipt.currency],
    ['RCT-00000001', sub.customer, 10000, 'USD'])
  assert.deepEqual(receipt.allocations.map(a => [a.invoice, a.amountCents]), [[invoice.id, 10000]])
  assert.deepEqual([invoice.subscription_id, invoice.customer_id, invoice.status, invoice.balanceCents, invoice.total_cents, invoice.currency],
    [sub.subscription, sub.customer, 'issued', 0, 10000, 'USD'])
  assert.deepEqual([invoice.period_start, invoice.period_end], ['2026-01-01', '2027-01-01'])
  assert.equal(held.serviceStart, invoice.period_start)
  assert.ok(invoice.lines.some(line => line.period_start === invoice.period_start && line.period_end === invoice.period_end))
  function checkRow(rows, id, words, status) {
    const matches = rows.filter(row => row.id === id)
    assert.equal(matches.length, 1)
    const [row] = matches
    assert.deepEqual([row.customer_id, row.subscription_id, row.term_id, row.cycle, row.renewal_date,
      row.invoice_id, row.receipt_id, row.receipt_number, row.instruction, row.reviewer, row.status],
      [sub.customer, sub.subscription, sub.term, 0, invoice.period_end,
        invoice.id, receipt.id, receipt.number, words, h.vars.OWNER_EMAIL, status])
    return row
  }
  checkRow(held.reviews, first.hold, instruction, 'held')
  const decide = (body, status) => h.api('term.resolve', finance, body, status)
  // A withdrawal request alone supplies neither a decision nor reaffirmation.
  const withdrawal = { ...resolve(held), decision: 'withdraw', evidence: 'Please withdraw the objection.' }
  await decide(withdrawal, 400)
  // Neither a later question nor proof of the paid term supplies reaffirmation.
  for (const evidence of [withdrawal.evidence, ...questions.map(([, , question]) => question), receipt.number]) {
    await decide({ ...withdrawal, decision: 'restore', evidence }, 400)
    assert.deepEqual(await review(), held)
  }
  assert.equal((await sub.detail()).renewal.terms[0].auto_renew, 0)
  const restore = { ...resolve(held, 'restore'), evidence: 'Verified fresh agreement to renew Jan 1, case 432' }
  for (const mismatch of [{ hold: sibling.hold }, { revision: request.revision }, { cycle: 1 }, { receipt: other.receipt }])
    await decide({ ...restore, ...mismatch }, 409)
  for (const invalid of [{ customer_reaffirmed: false }, { evidence: '  ' }])
    await decide({ ...restore, ...invalid }, 400)
  assert.deepEqual(await review(), held)
  const restored = await decide(restore)
  assert.deepEqual([restored.hold, restored.status, restored.paymentAuthority], [first.hold, 'restored', false])
  const words = 'Second objection, keep the paid year only. Case 433'
  const second = await api('term.hold', { ...await sub.request(), instruction: words })
  assert.notEqual(second.hold, first.hold)
  await h.restart('2026-10-24T17:00:00Z')
  const again = await review()
  assert.equal(again.hold, second.hold)
  checkRow(again.reviews, first.hold, instruction, 'restored')
  checkRow(again.reviews, second.hold, words, 'held')
  const end = { ...resolve(again), evidence: 'Verified nonrenewal, case 434' }
  await decide(restore, 409)
  for (const hold of [first.hold, sibling.hold]) await decide({ ...end, hold }, 409)
  assert.deepEqual(await review(), again)
  const closed = await decide(end)
  assert.deepEqual([closed.hold, closed.status, closed.paymentAuthority], [second.hold, 'nonrenewal', false])
  await decide(end, 409)
  await h.restart('2026-10-25T17:00:00Z')
  const final = await review()
  assert.deepEqual(final, await sub.review())
  assert.equal(final.target, null)
  assert.deepEqual(final.reviews.map(row => row.id), [second.hold, first.hold])
  const page = await h.page(sub.page, finance)
  for (const [decision, text, status] of [[restore, instruction, 'restored'], [end, words, 'nonrenewal']]) {
    const row = checkRow(final.reviews, decision.hold, text, status)
    assert.deepEqual([row.resolver, row.evidence], [email, decision.evidence])
    assert.ok(row.resolved_at >= row.held_at)
    assert.ok(page.includes(row.evidence))
  }
  assert.match(page, /&lt;review-431&gt;/)
  assert.ok(page.includes(words))
  assert.deepEqual(await read(receiptPath), receipt)
  assert.deepEqual(await read(invoicePath), invoice)
  assert.deepEqual(await notes(), savedNotes)
  assert.deepEqual((await peer.review()).reviews, peerRows)
  const detail = await sub.detail()
  assert.equal(detail.renewal.terms[0].auto_renew, 0)
  assert.equal(detail.end_date, invoice.period_end)
  assert.equal(await sub.access('2026-12-31'), true)
  const portal = await (await h.raw(await sub.portal(), { headers: { accept: 'application/json' } })).json()
  assert.equal(portal.term.autoRenew, false)
  for (const value of [portal, detail, await api('customers/' + sub.customer), await api('audit'),
    await h.page('/app/exports/customers.csv', owner), invoice, receipt, savedNotes, h.mails])
    assert.doesNotMatch(JSON.stringify(value), /review-431|case 432|case 433|case 434/i)
  assert.equal(h.mails.length, beforeMail)
  console.log('SUB-004 Finance recovered both decisions, cycle and paid interval after restart')
}
