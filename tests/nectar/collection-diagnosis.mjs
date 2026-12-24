// Public Worker and D1 journey; only Stripe's network boundary is simulated.
import assert from 'node:assert/strict'
import { accessToken, autonomousPolicy, heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { pairedAgent } from './billing-summary.mjs'
import { nativeCollectionEdge } from './native-collection.mjs'
import { processorEdge } from './processor-edge.mjs'
import { file } from './harness.mjs'
import { totp } from './mfa.mjs'

const edge = nativeCollectionEdge(), processor = processorEdge()
let inventory = 'expired', observedMethod = 'synthetic-nectar-native-card-1'
const fetch = async request => {
  const path = new URL(request.url).pathname
  if (processor.objects.has(path.split('/').at(-1)) || processor.events.has(path.split('/').at(-1))
    || processor.transactions.has(path.split('/').at(-1))) return processor.fetch(request)
  if (path === '/v1/payment_methods') {
    const type = new URL(request.url).searchParams.get('type')
    return Response.json({ object: 'list', has_more: false, data: type === 'card' ? [{ object: 'payment_method', id: observedMethod,
      customer: 'synthetic-nectar-native-customer-1', livemode: false, type: 'card',
      card: { brand: 'visa', last4: '4242', exp_month: 9, exp_year: inventory === 'expired' ? 2026 : 2035 } }] : [] })
  }
  const response = await edge.fetch(request)
  if (path.startsWith('/v1/payment_methods/')) {
    const method = await response.json()
    if (method.card) Object.assign(method.card, { exp_month: 9, exp_year: 2026 })
    return Response.json(method, { status: response.status })
  }
  return response
}
export const harnessOptions = () => ({ stripeFetch: fetch, stripeSecret: 'synthetic-nectar-1' })

export async function collectionDiagnosisFlow(h, owner, { onState = async () => {}, approve, recordRejection } = {}) {
  let instant = Date.parse('2026-10-22T10:00:00Z')
  const clock = async value => { instant = Date.parse(value); await h.advanceClock(value); edge.capturedAt(value) }
  await clock('2026-10-22T10:00:00Z')
  const api = (path, body, status) => h.api(path, owner, body, status)
  await api('business.configure', { ...await api('business'), timezone: 'UTC', payment_terms_days: 0 })
  const customer = (await api('customer.create', { external_id: 'synthetic-nectar-301', name: 'Synthetic collection account', billing_email: address(301) })).id
  const other = (await api('customer.create', { external_id: 'synthetic-nectar-302', name: 'Synthetic other account', billing_email: address(302) })).id
  const invoice = async (target = customer) => {
    const charge = await api('charge.add', { customer: target, amount: '100', description: 'Synthetic collection source', effective_date: '2026-10-20', taxable: false })
    const draft = await api('invoice.manual', { customer: target, charges: [charge.charge], service_date: '2026-10-20' })
    await api('invoice.approve', { invoice: draft.id, acknowledge: true })
    await api('invoice.finalise', { invoice: draft.id, issue_date: '2026-10-20' })
    return api(`invoices/${draft.id}`)
  }
  const failed = await invoice(), unproved = await invoice(), foreign = await invoice(other)
  const factor = await api('mfa.totp.start', {})
  await api('mfa.totp.confirm', { factor: factor.factor, code: totp(factor.secret, instant) })
  await api('mfa.policy', { scope: 'all' })
  const binding = await api('collection.customer.bind', { customer, account_ref: 'synthetic-nectar-native-account-1', stripe_customer_ref: 'synthetic-nectar-native-customer-1', confirm: true })
  const prepared = await api('collection.prepare', { invoice: failed.id })
  edge.refuseNext('card_declined', 'expired_card')
  const refusal = await api('collection.confirm', prepared.instructions.confirm)
  assert.equal(refusal.status, 'declined')
  assert.equal(refusal.proof.declineCode, 'expired_card')
  const credential = await api('credential.issue', { name: 'Synthetic collection investigator', scopes: ['prepare'] })
  const agent = { bearer: credential.key }
  const propose = (target = customer, payload = {}, status = 200) => h.api('proposal.create', agent, {
    kind: 'collection', title: 'Review collection request', payload: { customer: target, ...payload },
  }, status)
  const detail = id => api(`proposals/${id}`)
  const diagnosis = row => row.impact.diagnoses.find(value => value.invoice === failed.id)
  const noticeCount = async () => (await api('notices')).length
  const taskCount = async () => (await api('tasks')).length
  const writes = () => edge.calls.filter(call => call.method === 'POST').length
  const refresh = () => api('customer.payment_methods.refresh', { customer })
  const signed = await pairedAgent(h, owner)
  const reminder = async (tool, args) => (await signed.tool('nectar.reminder.' + tool, args,
    { token: await accessToken(signed, { scope: 'read.reminder_' + tool }) })).result.structuredContent
  const checkEvidence = async (cause, next) => {
    const before = [edge.calls.length, h.mails.length, await noticeCount(), await taskCount()]
    const page = await reminder('due', {})
    const row = page.invoices.find(row => row.invoice === failed.id)
    assert.deepEqual([row.customer, row.balanceCents, row.next], [customer, 10000, next])
    assert.equal(page.invoices.find(row => row.invoice === unproved.id).next, 'review_plan')
    const plan = await reminder('plan', { customer: row.customer })
    assert.deepEqual(plan.overdue.map(item => item.cause).sort(), [cause, 'unknown'].sort())
    assert.doesNotMatch(JSON.stringify([page, plan]), /@|synthetic|visa|last4|recipient|snapshot|intent/i)
    assert.deepEqual([edge.calls.length, h.mails.length, await noticeCount(), await taskCount()], before)
  }

  // Expiry on an invoice cannot be inferred from the method date alone.
  const absent = await propose()
  assert.equal(diagnosis(await detail(absent.id)).cause, 'unknown')
  await refresh()
  const freshRace = await Promise.all([propose(), propose()])
  assert.equal(freshRace[0].id, freshRace[1].id, 'Concurrent first preparation has one exact-source claim')
  const known = freshRace[0], review = await detail(known.id), found = diagnosis(review)
  assert.equal(found.cause, 'expired_card')
  await checkEvidence('expired_card', 'review_plan')
  assert.deepEqual(found.card, { brand: 'visa', last4: '4242', expMonth: 9, expYear: 2026 })
  assert.equal(found.citations.find(c => c.kind === 'invoice').record, failed.id)
  assert.equal(found.citations.find(c => c.kind === 'payment_failure').record, refusal.id)
  assert.equal(found.citations.find(c => c.kind === 'payment_failure').intent, refusal.payment_intent_ref)
  assert.equal(found.citations.find(c => c.kind === 'payment_method').record, (await api(`customers/${customer}`)).billingRecord.savedPaymentMethods[0].snapshot)
  assert.equal(review.impact.diagnoses.find(value => value.invoice === unproved.id).cause, 'unknown')
  assert.ok(review.impact.diagnoses.every(value => value.invoice !== foreign.id))
  assert.ok(review.payload.body.includes(failed.number) && review.payload.body.includes('card ending 4242 expired'))
  assert.ok(!review.payload.body.includes(`invoice ${unproved.number} was declined`))
  assert.equal(review.payload.recipient, address(301))
  const read = await h.api(`customers/${customer}/collection-diagnosis`, agent)
  assert.equal(read.diagnoses.find(value => value.invoice === failed.id).cause, 'expired_card')
  await h.api(`customers/${customer}/collection-diagnosis`, undefined, undefined, 401)
  await propose(customer, { recipient: address(302) }, 409)
  await propose(customer, { body: 'Unsupported invented payment cause' }, 409)
  const counts = [await noticeCount(), await taskCount(), writes(), h.mails.length]
  const concurrent = await Promise.all([1, 2].map(() => propose()))
  assert.ok(concurrent.every(value => value.id === known.id), 'Replayed and concurrent exact-source preparation returns one proposal')
  await h.api('proposal.decide', agent, { proposal: known.id, decision: 'approved' }, 403)
  for (const changed of [{ recipient: address(302) }, { subject: 'Unreviewed subject' }, { body: 'Unreviewed demand' }]) {
    await api('proposal.decide', { proposal: known.id, decision: 'approved', ...changed }, 409)
  }
  assert.deepEqual([await noticeCount(), await taskCount(), writes(), h.mails.length], counts)
  await onState({ label: 'expired-card-review', customer, proposal: known.id, review })
  await h.rejectAudit('proposal.approve')
  await api('proposal.decide', { proposal: known.id, decision: 'approved' }, 500)
  await h.rejectAudit(null)
  assert.equal((await detail(known.id)).status, 'pending')
  assert.deepEqual([await noticeCount(), await taskCount()], counts.slice(0, 2), 'Audit failure rolls back the decision, reminder and follow-up task')
  const approved = approve ? await approve({ proposal: known.id, review }) : await api('proposal.decide', { proposal: known.id, decision: 'approved', recipient: review.payload.recipient, subject: review.payload.subject, body: review.payload.body })
  assert.equal((await detail(known.id)).status, 'approved')
  assert.deepEqual((await api(`invoices/${failed.id}`)).calculation, failed.calculation, 'Reminder approval preserves issued financial evidence')
  assert.equal((await api(`invoices/${failed.id}`)).balanceCents, 10000)
  await api('proposal.decide', { proposal: known.id, decision: 'approved' }, 409)
  const notice = (await api('notices')).find(row => row.id === approved.notice)
  assert.deepEqual([notice.recipient, notice.subject, notice.body], [review.payload.recipient, review.payload.subject, review.payload.body])
  assert.deepEqual([await noticeCount(), await taskCount()], [counts[0] + 1, counts[1] + 1])
  const exportedText = await h.page(`/app/notices/${notice.id}.txt`, owner)
  assert.ok(exportedText.includes(`To: ${address(301)}`) && exportedText.includes(review.payload.body))
  await h.page(`/app/notices/${notice.id}.txt`, owner)
  assert.equal((await propose()).id, known.id, 'Approval and repeated download confer no new proposal or send')
  assert.deepEqual([writes(), h.mails.length], counts.slice(2), 'Approval only exports a reviewed reminder; no provider POST or customer mail')
  await onState({ label: 'approved-download', customer, proposal: known.id, notice: notice.id })

  // Conflicting, missing, and stale observations yield unknown and invalidate review.
  inventory = 'future'
  await refresh()
  const conflict = await propose(), conflictDetail = await detail(conflict.id)
  assert.equal(diagnosis(conflictDetail).cause, 'unknown')
  assert.ok(!conflictDetail.payload.body.includes('card ending 4242 expired'))
  assert.equal((await detail(absent.id)).stale, true)
  await api('proposal.decide', { proposal: absent.id, decision: 'approved' }, 409)
  await h.page(`/app/notices/${notice.id}.txt`, owner, 409)
  observedMethod = 'synthetic-nectar-native-card-4'
  inventory = 'expired'; await refresh()
  const mismatch = await propose()
  assert.equal(diagnosis(await detail(mismatch.id)).cause, 'unknown')
  observedMethod = 'synthetic-nectar-native-card-1'; await refresh()
  const current = await propose()
  // The queue, balance and local day stay the same while the observation
  // ages out. That changes the next step on the approved page.
  await signed.adopt(heldPolicy())
  const due = { token: await accessToken(signed, { scope: 'read.reminder_due' }) }
  const heldRead = await signed.tool('nectar.reminder.due', {}, due)
  assert.equal(heldRead.result.resultType, 'input_required')
  await clock('2026-10-22T10:16:00Z')
  const { approval } = (await signed.decideApproval(heldRead)).body
  assert.deepEqual([approval.state, approval.code], ['refused', 'approval_evidence_changed'])
  const stale = await signed.tool('nectar.reminder.due', {}, { ...due, requestState: heldRead.result.requestState })
  assert.equal(errorCode(stale), 'approval_evidence_changed')
  assert.equal(stale.result.structuredContent, undefined)
  await signed.adopt(autonomousPolicy())
  await checkEvidence('unknown', 'review_stale_evidence')
  assert.equal((await detail(current.id)).stale, true)
  const old = await propose()
  assert.equal(diagnosis(await detail(old.id)).cause, 'unknown')
  await api('proposal.decide', { proposal: current.id, decision: 'approved' }, 409)
  await onState({ label: 'stale-evidence', customer, proposal: current.id })

  await api('mfa.verify', { code: totp(factor.secret, instant) })

  // A changed contact or balance cannot approve an old request.
  const recipient = await propose()
  const c = await api(`customers/${customer}`)
  await api('customer.update', { customer, revision: c.revision, name: c.name, billing_email: address(303) })
  await api('proposal.decide', { proposal: recipient.id, decision: 'approved' }, 409)
  const beforeFailedCreate = await api('proposals')
  await h.rejectAudit('proposal.create')
  await propose(customer, {}, 500)
  await h.rejectAudit(null)
  assert.deepEqual(await api('proposals'), beforeFailedCreate, 'A failed preparation audit leaves no proposal or source claim')
  const balanced = await propose()
  await api('credit.issue', { invoice: unproved.id, amount: '10', reason: 'Synthetic approved correction' })
  await api('proposal.decide', { proposal: balanced.id, decision: 'approved' }, 409)

  // A dispute on any invoice stops the account, including its other invoice
  // and the undisputed remainder. A later dispute also blocks downloads.
  const held = await propose(), beforeHold = await noticeCount()
  const dispute = await api('cadence.dispute', { invoice: unproved.id, line: unproved.lines[0].id, amount_cents: 100, reason: 'Synthetic disputed item' })
  await propose(customer, {}, 409)
  await api('proposal.decide', { proposal: held.id, decision: 'approved' }, 409)
  await h.page(`/app/notices/${notice.id}.txt`, owner, 409)
  assert.equal(await noticeCount(), beforeHold)
  await api('cadence.resolve', { dispute: dispute.dispute, outcome: 'Synthetic authorized resolution' })

  // A known account's external payment can be disputed without an invoice allocation.
  const externalCustomer = (await api('customer.create', { external_id: 'synthetic-nectar-305', name: 'Synthetic external payment account', billing_email: address(305) })).id
  const externalInvoice = await invoice(externalCustomer)
  await api('collection.customer.bind', { customer: externalCustomer, account_ref: 'synthetic-nectar-native-account-1', stripe_customer_ref: 'synthetic-nectar-native-customer-3', confirm: true })
  const external = processor.seed(null, 10000, 'external')
  external.intent.customer = external.charge.customer = 'synthetic-nectar-native-customer-3'
  const cash = await api('payment.record', { customer: externalCustomer, amount: '100', received_on: '2026-10-22', method: 'card_external', reference: `stripe:synthetic-nectar-native-account-1:${external.intent.id}` })
  assert.equal((await propose(externalCustomer, {}, 409)).error, 'nothing_overdue')
  const { heldMoney } = await api(`invoices/${externalInvoice.id}`)
  await api('balance.keep_apart', { invoice: externalInvoice.id, held: heldMoney.basis })
  const externalProposal = await propose(externalCustomer)
  const externalApproval = await api('proposal.decide', { proposal: externalProposal.id, decision: 'approved' })
  const download = `/app/notices/${externalApproval.notice}.txt`
  await h.page(download, owner)
  const externalDispute = { object: 'dispute', id: 'synthetic-nectar-external-dispute', charge: external.charge.id, status: 'needs_response', amount: 10000, currency: 'usd', reason: 'fraudulent', livemode: false, balance_transactions: [] }
  processor.objects.set(externalDispute.id, externalDispute)
  const observe = async (id, type) => {
    const event = processor.event(id, type, externalDispute)
    return api('processor.event.consume', { account_ref: 'synthetic-nectar-native-account-1', event_ref: event.id })
  }
  await observe('synthetic-nectar-external-open', 'charge.dispute.created')
  const observed = (await api(`processor-events?customer=${externalCustomer}`)).objects.find(row => row.object_ref === externalDispute.id)
  assert.equal(observed.customer_id, externalCustomer)
  assert.equal(observed.invoice_id, null, 'The dispute belongs to the customer without an invoice join')
  const externalRow = async () => (await reminder('due', {})).invoices.find(row => row.invoice === externalInvoice.id)
  assert.equal((await externalRow()).hold, 'account_disputed')
  const { next: disputeNext, ...disputed } = await reminder('plan', { customer: externalCustomer })
  assert.deepEqual(disputed, { available: false, reason: 'collection_account_disputed' })
  assert.match(disputeNext, /dispute/)
  const beforeExternalHold = [await api('proposals'), await api('notices'), await api('tasks'), await api(`invoices/${externalInvoice.id}`), await api('payments'), writes(), h.mails.length]
  const refusedPreparation = await h.raw('/api/nectar/proposal.create', { ...agent, body: { kind: 'collection', title: 'Disputed external payment', payload: { customer: externalCustomer } } })
  const refusedDownload = await h.raw(download, { cookie: owner })
  assert.deepEqual([refusedPreparation.status, refusedDownload.status], [409, 409], 'Unallocated external dispute refuses preparation and reminder download')
  assert.equal((await refusedPreparation.json()).error, 'collection_account_disputed')
  assert.equal((await api(`invoices/${externalInvoice.id}`)).balanceCents, 10000, 'The unallocated payment never reduces this invoice')
  assert.ok((await api('payments')).some(row => row.id === cash.payment))
  assert.deepEqual([await api('proposals'), await api('notices'), await api('tasks'), await api(`invoices/${externalInvoice.id}`), await api('payments'), writes(), h.mails.length], beforeExternalHold, 'Refused contact changes no records and sends nothing')
  await propose(customer)
  externalDispute.status = 'won'
  await observe('synthetic-nectar-external-closed', 'charge.dispute.closed')
  assert.equal((await externalRow()).next, 'review_plan')
  await propose(externalCustomer)
  await h.page(download, owner)

  // An unknown processor result is never presented as an expired-card cause.
  const pending = await api('collection.prepare', { invoice: unproved.id })
  edge.pendingPayment()
  const uncertain = await api('collection.confirm', pending.instructions.confirm)
  assert.equal(uncertain.status, 'uncertain')
  const unknown = await propose()
  assert.equal((await detail(unknown.id)).impact.diagnoses.find(row => row.invoice === unproved.id).cause, 'unknown')
  assert.equal((await api(`invoices/${unproved.id}`)).balanceCents, 9000)

  // Revocation and erasure invalidate saved proposals as well as fresh requests.
  const revoke = await propose()
  const key = (await api('credentials')).find(row => row.name === 'Synthetic collection investigator')
  await api('credential.revoke', { key: key.id })
  await propose(customer, {}, 401)
  await api('proposal.decide', { proposal: revoke.id, decision: 'approved' }, 409)
  const erased = await api('erasure.request', { customer })
  await api('erasure.verify', { request: erased.id, reason: 'Synthetic verified account owner', evidence: file('identity.txt', 'Synthetic customer evidence') })
  await api('erasure.approve', { request: erased.id, confirm: true })
  await api('proposal.decide', { proposal: revoke.id, decision: 'approved' }, 409)
  await h.page(`/app/notices/${notice.id}.txt`, owner, 409)
  assert.ok(!(await h.page('/app/proposals', owner)).includes('card ending 4242 expired'))
  const erasedPage = await h.page(`/app/proposals/${revoke.id}`, owner, 410)
  assert.ok(!erasedPage.includes('card ending 4242 expired') && !erasedPage.includes(address(303)))
  await api('proposal.create', { kind: 'collection', title: 'Erased account replay', payload: { customer } }, 404)
  await api(`customers/${customer}/collection-diagnosis`, undefined, 404)
  await api('customer.payment_methods.refresh', { customer }, 404)

  // Fully paid accounts have nothing to chase; no proposal or contact is created.
  const payment = await api('payment.record', { customer: other, amount: '100', received_on: '2026-10-22', method: 'bank_transfer', reference: 'synthetic-nectar-304' })
  await api('payment.allocate', { payment: payment.payment, invoice: foreign.id, amount: '100' })
  await api('proposal.create', { kind: 'collection', title: 'Paid account', payload: { customer: other } }, 409)
  assert.equal(edge.calls.filter(call => call.method === 'POST').length, counts[2] + 1, 'The only later provider write is the explicitly confirmed uncertain payment')
  await missingPurchaseOrder(h, owner, invoice, other, instant, { onState, approve, recordRejection })
  console.log('collectionDiagnosisFlow passed: expired-card and missing-PO evidence, exact human review, stops, replay, revocation, erasure and atomic audit')
}

async function missingPurchaseOrder(h, owner, issueInvoice, other, instant, { onState, approve, recordRejection }) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  const customer = (await api('customer.create', { external_id: 'synthetic-nectar-310', name: 'Synthetic PO account', billing_email: address(310) })).id
  const invoice = await issueInvoice(customer), sibling = await issueInvoice(customer)
  const addContact = (account, n) => api('contact.add', { customer: account, name: `AP contact ${n}`, email: address(n), role: 'accounts payable' })
  const { contact } = await addContact(customer, 311)
  const replacement = (await addContact(customer, 312)).contact
  const outsider = (await addContact(other, 313)).contact
  const agent = { bearer: (await api('credential.issue', { name: 'Synthetic PO investigator', scopes: ['prepare'] })).key }
  const financeEmail = address(315)
  await api('access.give', { email: financeEmail, name: 'Synthetic PO Finance', role: 'finance' })
  const finance = await h.signIn(financeEmail, { requested: true })
  const factor = await h.api('mfa.totp.start', finance, {})
  await h.api('mfa.totp.confirm', finance, { factor: factor.factor, code: totp(factor.secret, instant) })
  const propose = (target, overrides = {}, status = 200) => h.api('proposal.create', agent, {
    kind: 'collection', title: 'Request the missing purchase order', payload: { customer, invoice: target.id, ...overrides },
  }, status)
  const read = () => h.api(`customers/${customer}/collection-diagnosis`, agent)
  const detail = id => api(`proposals/${id}`)
  const decide = proposal => api('proposal.decide', { proposal, decision: 'approved' })
  const record = fields => api('collection.ap.rejection.record', fields)
  const fields = { invoice: invoice.id, contact, reference: 'AP-1047' }

  assert.equal((await propose(invoice, {}, 409)).error, 'ap_rejection_required')
  await h.api('collection.ap.rejection.record', agent, fields, 403)
  await api('collection.ap.rejection.record', { ...fields, contact: outsider }, 404)
  await h.rejectAudit('collection.ap.rejection.record')
  await api('collection.ap.rejection.record', fields, 500)
  await h.rejectAudit(null)
  assert.equal((await propose(invoice, {}, 409)).error, 'ap_rejection_required')
  const outbound = h.mails.length
  const saved = recordRejection ? await recordRejection(fields) : await record(fields)
  const diagnoses = (await read()).diagnoses
  const found = diagnoses.find(row => row.invoice === invoice.id)
  assert.equal(found.cause, 'missing_po')
  assert.equal(found.apRecipient, address(311))
  assert.equal(found.citations.find(row => row.kind === 'invoice').number, invoice.number)
  const citation = found.citations.find(row => row.kind === 'ap_rejection')
  assert.deepEqual(citation, { kind: 'ap_rejection', record: saved?.rejection ?? citation.record, reference: fields.reference,
    contact, observedAt: instant, source: `/app/invoices/${invoice.id}?ap_rejection=${citation.record}#ap-rejection` })
  assert.match(citation.record, /^[\da-f-]{36}$/)
  assert.equal(diagnoses.find(row => row.invoice === sibling.id).cause, 'unknown')
  await propose(invoice, { customer: other }, 409)
  await propose(invoice, { recipient: address(313) }, 409)
  assert.match(await h.page(citation.source.split('#')[0], owner), /AP-1047/)

  const first = await propose(invoice)
  assert.equal((await record(fields)).rejection, citation.record, 'Repeating the same evidence keeps its identity')
  assert.equal((await detail(first.id)).stale, false)
  await h.api('collection.ap.rejection.record', finance, { ...fields, contact: replacement, reference: 'AP-1048' })
  assert.equal((await detail(first.id)).stale, true)
  await api('proposal.decide', { proposal: first.id, decision: 'approved' }, 409)
  assert.match(await h.page(citation.source.split('#')[0], owner), /Earlier missing purchase order rejection · Reference AP-1047/)
  assert.ok(!(await h.page(`/app/invoices/${sibling.id}?ap_rejection=${citation.record}`, owner)).includes('AP-1047'))
  const draft = await propose(invoice), review = await detail(draft.id)
  assert.equal((await propose(invoice)).id, draft.id)
  assert.deepEqual(review.impact.overdue.map(row => row.id), [invoice.id])
  assert.equal(review.evidence.collection.diagnoses[0].citations.find(row => row.kind === 'ap_rejection').reference, 'AP-1048')
  assert.equal(review.payload.recipient, address(312))
  assert.equal(review.payload.subject, `Purchase order needed for invoice ${invoice.number}`)
  assert.ok(review.payload.body.includes(`invoice ${invoice.number}`) && review.payload.body.includes('reply with the purchase order number'))
  assert.ok(!review.payload.body.includes(sibling.number) && !review.payload.body.includes('AP-1048'))
  await h.api('proposal.decide', agent, { proposal: draft.id, decision: 'approved' }, 403)
  await api('proposal.decide', { proposal: draft.id, decision: 'approved', recipient: address(310) }, 409)
  assert.ok(!(await api('notices')).some(row => row.customer_id === customer))
  await onState({ label: 'missing-po-review', proposal: draft.id, review, invoice: invoice.id })
  const approved = approve ? await approve({ proposal: draft.id, review }) : await decide(draft.id)
  const notice = (await api('notices')).find(row => row.id === approved.notice)
  assert.deepEqual(JSON.parse(notice.invoice_ids), [invoice.id])
  assert.equal(notice.balance_cents, invoice.balanceCents)
  assert.equal((await api('tasks')).find(row => row.customer_id === customer).invoice_id, invoice.id)
  const download = `/app/notices/${notice.id}.txt`
  assert.equal(await h.page(download, owner), `To: ${address(312)}\nSubject: ${review.payload.subject}\n\n${review.payload.body}\n`)

  await record({ ...fields, invoice: sibling.id, reference: 'AP-1049' })
  const pending = await propose(sibling)
  const dispute = await api('cadence.dispute', { invoice: sibling.id, line: sibling.lines[0].id, amount_cents: 100, reason: 'Synthetic disputed item' })
  assert.equal((await propose(sibling, {}, 409)).error, 'collection_account_disputed')
  assert.equal((await detail(pending.id)).stale, true)
  await api('proposal.decide', { proposal: pending.id, decision: 'approved' }, 409)
  await h.page(download, owner, 409)
  await onState({ label: 'missing-po-disputed', proposal: pending.id, invoice: sibling.id })
  await api('cadence.resolve', { dispute: dispute.dispute, outcome: 'Synthetic authorized resolution' })
  await h.page(download, owner)

  const payment = await api('payment.record', { customer, amount: '100', received_on: '2026-10-22', method: 'bank_transfer', reference: 'synthetic-nectar-314' })
  await h.page(download, owner, 409)
  await api('payment.allocate', { payment: payment.payment, invoice: invoice.id, amount: '100' })
  assert.equal((await api(`invoices/${invoice.id}`)).balanceCents, 0)
  assert.deepEqual((await api(`invoices/${invoice.id}`)).calculation, invoice.calculation)
  assert.ok((await read()).diagnoses.every(row => row.invoice !== invoice.id))
  assert.equal((await propose(invoice, {}, 409)).error, 'nothing_overdue')
  await api('collection.ap.rejection.record', fields, 409)
  await h.page(download, owner, 409)
  const receivables = await h.page('/app/receivables', owner)
  assert.ok(receivables.includes(`href="/app/proposals/${draft.id}"`))
  assert.ok(!receivables.includes(download) && !receivables.includes(review.payload.subject))
  await onState({ label: 'missing-po-paid', proposal: draft.id, invoice: invoice.id })
  const unpaidDraft = await propose(sibling)
  const siblingPayment = await api('payment.record', { customer, amount: '100', received_on: '2026-10-22', method: 'bank_transfer', reference: 'synthetic-nectar-316' })
  assert.equal((await detail(unpaidDraft.id)).stale, true, 'Even before allocation, a new payment stops a prepared reminder')
  await api('proposal.decide', { proposal: unpaidDraft.id, decision: 'approved' }, 409)
  await api('payment.allocate', { payment: siblingPayment.payment, invoice: sibling.id, amount: '100' })
  assert.equal((await detail(unpaidDraft.id)).stale, true)
  await api('proposal.decide', { proposal: unpaidDraft.id, decision: 'approved' }, 409)
  const otherInvoice = await issueInvoice(other)
  await record({ invoice: otherInvoice.id, contact: outsider, reference: fields.reference })
  const otherDraft = await propose(otherInvoice, { customer: other })
  const otherReview = await detail(otherDraft.id)
  assert.equal(h.mails.length, outbound, 'The missing-PO workflow never sends customer mail')
  const erased = await api('erasure.request', { customer })
  await api('erasure.verify', { request: erased.id, reason: 'Synthetic verified account owner', evidence: file('identity.txt', 'Synthetic customer evidence') })
  await api('erasure.approve', { request: erased.id, confirm: true })
  assert.ok(!(await h.page(`/app/invoices/${invoice.id}`, owner)).includes('AP-1048'))
  assert.ok(!(await h.page(citation.source.split('#')[0], owner)).includes('AP-1047'))
  assert.ok(!(await h.page(`/app/proposals/${draft.id}`, owner, 410)).includes(address(312)))
  assert.deepEqual(await detail(otherDraft.id), otherReview, 'Erasing one account preserves another account’s draft with the same AP reference')
}

const address = number => `synthetic-nectar-${number}${String.fromCharCode(64)}example.test`
