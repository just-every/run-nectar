import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { canonicalJson } from '@runeditrun/rer/modules/portability'
import { publishPrice } from './price-helper.mjs'

export async function rampCatchUpFlow(h, owner) {
  await h.advanceClock('2026-10-25T12:00:00Z')
  const api = (path, body, status) => h.api(path, owner, body, status)
  const ownerId = (await api('me')).id
  const financeEmail = 'finance-ramp@example.test'
  await api('access.give', { email: financeEmail, name: 'Ramp finance', role: 'finance' })
  const finance = await h.signIn(financeEmail, { requested: true })
  const agent = { bearer: (await api('credential.issue', { name: 'Ramp investigator', scopes: ['prepare'] })).key }
  const contact = 'billing-ramp@example.test'
  const customer = (await api('customer.create', { external_id: 'catch-up-target', name: 'Ramp target', billing_email: contact })).id
  const foreign = (await api('customer.create', { external_id: 'catch-up-control', name: 'Ramp control', billing_email: 'billing-control@example.test' })).id
  const product = (await api('product.create', { code: 'catch-up-seat', name: 'Seat' })).id
  const old = (await publishPrice(h, owner, { product, kind: 'seat', unit_amount: '95', taxable: false })).id
  const signed = (await publishPrice(h, owner, { product, kind: 'seat', unit_amount: '120', taxable: false })).id
  const start = { start_date: '2026-07-01', anchor_day: 1, price: [old], quantity: ['48'] }
  const subscription = (await api('subscription.create', { customer, ...start })).id
  await api('subscription.create', { customer: foreign, ...start })
  const sub = await api('subscriptions/' + subscription)
  await api('contract.prepare', { subscription, revision: sub.revision, clause: 'Signed order: 48 seats at $120 from July 2, 2026.',
    ramps: [{ item: sub.items[0].id, effective_date: '2026-07-02', price: signed, quantity: 48 }] })
  const invoiceFromRun = async (period, target = customer) => {
    const run = await api('billrun.prepare', { period })
    const invoice = (await api('runs/' + run.id)).invoices.find(row => row.customer_id === target)
    assert.ok(invoice, 'the requested subscription has a recurring draft')
    return await api('invoices/' + invoice.id)
  }
  const issue = async (invoice, issue_date) => {
    await api('invoice.approve', { invoice: invoice.id, acknowledge: true })
    await api('invoice.finalise', { invoice: invoice.id, issue_date })
    return await api('invoices/' + invoice.id)
  }
  const original = await issue(await invoiceFromRun('2026-07'), '2026-08-01')
  assert.equal(original.subtotal_cents, 456000)
  const scan = await h.api('assurance.scan', agent, { period: '2026-07', owner: ownerId })
  assert.equal(scan.opened.length, 1)
  const [caseId] = scan.opened
  const examined = await h.api('assurance-cases/' + caseId, agent)
  assert.equal(examined.customer_id, customer)
  assert.equal(examined.evidence.differenceCents, 116129, 'the historical charge is prorated for the 30 affected days')

  const request = { kind: 'amendment', title: 'Catch up July seats', assurance_case: caseId, payload: { ramp_catchup: true } }
  const prepare = () => h.api('proposal.create', agent, request)
  const decide = (proposal, decision = 'approved', status = 200) => h.api('proposal.decide', finance, { proposal, decision }, status)
  const detail = id => api('proposals/' + id)
  const charges = async (id = customer) => (await api('customers/' + id)).charges
  const mailCountBefore = h.mails.length
  const customerMail = () => h.mails.filter(mail => [mail.to].flat().some(address => address === contact || address === 'new-' + contact))

  await h.api('proposal.create', agent, { ...request, assurance_case: undefined }, 400)
  await h.api('proposal.create', agent, { ...request, payload: { ramp_catchup: true, customer: foreign, amount: '0.01' } }, 400)
  const rejected = await prepare(), stale = await prepare()
  await h.api('proposal.decide', agent, { proposal: rejected.id, decision: 'approved' }, 403)
  await decide(rejected.id, 'rejected')
  await decide(rejected.id, 'approved', 409)
  assert.deepEqual((await detail(rejected.id)).customerMessages, [])
  assert.deepEqual(await charges(), [])
  assert.equal(h.mails.length, mailCountBefore)

  const revokedKey = await api('credential.issue', { name: 'Revoked ramp investigator', scopes: ['prepare'] })
  const revoked = await h.api('proposal.create', { bearer: revokedKey.key }, request)
  await api('credential.revoke', { key: revokedKey.id })
  assert.equal((await detail(revoked.id)).stale, true)
  assert.equal((await decide(revoked.id, 'approved', 409)).error, 'assurance_proposer_unavailable')
  assert.deepEqual(await charges(), [])
  assert.equal(h.mails.length, mailCountBefore)

  const billing = await api('customers/' + customer)
  await api('customer.update', { customer, revision: billing.revision, name: billing.name, billing_email: 'new-' + contact, language: 'es-US' })
  assert.equal((await detail(stale.id)).stale, true)
  assert.equal((await decide(stale.id, 'approved', 409)).error, 'proposal_stale')
  assert.deepEqual((await detail(stale.id)).customerMessages, [])
  assert.deepEqual(await charges(), [])
  assert.equal(h.mails.length, mailCountBefore)

  const issuedBeforeApproval = await api('invoices/' + original.id)
  const oldDraft = await invoiceFromRun('2026-08')
  assert.equal(oldDraft.subtotal_cents, 456000)
  assert.ok(!oldDraft.lines.some(line => line.kind === 'one_time'))
  const list = await h.page('/app/proposals', owner)
  assert.match(list, /Open missed-ramp cases/)
  assert.match(list, /Prepare catch-up/)
  const path = await h.submit('proposal.create', owner, { ...request, payload: JSON.stringify(request.payload) }, '/app/proposals/{id}')
  const id = path.pathname.split('/').at(-1)
  const proposal = await detail(id)
  const preview = proposal.impact.rampCatchUp
  const [notice] = proposal.payload.noticeDrafts
  assert.equal(preview.amountCents, 116129)
  assert.equal(preview.description, 'Ajuste por cambio de precio')
  assert.equal(proposal.evidence.assurance.case, caseId)
  assert.equal(notice.recipient, 'new-' + contact)
  assert.match(notice.subject, /Corrección única/)
  assert.match(notice.body, /USD\s+1,161\.29/)
  assert.ok(notice.body.includes(original.number), 'the wording cites the underbilled invoice')
  const { id: customerId, billing_email, language, currency, revision } = await api('customers/' + customer)
  const { id: subscriptionId, start_date, cutover_start, end_date, revision: subscriptionRevision } = sub
  const { amountCents, taxable, effectiveDate, description } = preview
  const originalBasis = canonicalJson({ proof: examined.evidence.basis, pendingCents: 0,
    customer: { id: customerId, billing_email, language, currency, revision },
    subscription: { id: subscriptionId, start_date, cutover_start, end_date, revision: subscriptionRevision },
    charge: { customer, subscription, amountCents, currency, taxable, effectiveDate, description }, noticeDrafts: [notice] })
  assert.equal(proposal.basis.correctionState, createHash('sha256').update(originalBasis).digest('hex'), 'an unchanged quote keeps its original approval fingerprint')
  const review = await h.page(path.pathname, finance)
  assert.match(review, /One-time charge preview/)
  assert.match(review, /Approve catch-up and queue email/)
  assert.match(review, /\$1,161\.29/)
  assert.ok(review.includes(notice.subject) && review.includes(notice.recipient))

  await api('portal.configure', { hosts: [h.origin], parents: [] })
  const sessions = await Promise.all([customer, foreign].map(customer => api('portal.session.issue', { customer, origin: h.origin, audience: 'hosted' })))
  const customerCorrection = session => h.raw('/portal/corrections/' + id + '?session=' + encodeURIComponent(session.token))
  const [ownSession, otherSession] = sessions
  assert.equal((await customerCorrection(ownSession)).status, 404)

  const duplicate = await prepare()
  await h.rejectAudit('proposal.approve')
  try {
    await decide(id, 'approved', 500)
    assert.equal((await detail(id)).status, 'pending')
    assert.deepEqual((await detail(id)).customerMessages, [])
    assert.deepEqual(await charges(), [])
    assert.equal(h.mails.length, mailCountBefore)
  } finally { await h.rejectAudit(null) }

  const accepted = await h.submit('proposal.decide', finance, { proposal: id, decision: 'approved' }, path.pathname)
  assert.equal(accepted.searchParams.get('notice'), 'Saved.')
  const approved = await detail(id)
  assert.equal(approved.status, 'approved')
  assert.equal(approved.decided_by, financeEmail)
  assert.equal(approved.customerMessages.length, 1)
  assert.equal(approved.customerMessages[0].status, 'accepted')
  const ownCorrection = await customerCorrection(ownSession)
  assert.equal(ownCorrection.status, 200)
  const [visible] = (await ownCorrection.json()).corrections
  assert.deepEqual(visible.charge, { amountCents: preview.amountCents, currency: 'USD', taxable: false })
  assert.equal(visible.message.body, notice.body)
  assert.equal((await customerCorrection(otherSession)).status, 404)
  assert.deepEqual(customerMail().map(mail => [mail.to, mail.subject, mail.text]), [[[notice.recipient], notice.subject, notice.body]])
  assert.equal((await detail(duplicate.id)).stale, true)
  await decide(duplicate.id, 'approved', 409)
  await decide(id, 'approved', 409)
  assert.equal(h.mails.length, mailCountBefore + 1, 'replays and competing approvals make no second submission')
  const [staged] = await charges()
  assert.deepEqual([staged.id, staged.subscription_id, staged.amount_cents, staged.invoice_id],
    [approved.result.charge, subscription, preview.amountCents, null])
  assert.deepEqual(await charges(foreign), [])
  assert.deepEqual(await api('invoices/' + original.id), issuedBeforeApproval, 'the issued history stays intact')
  assert.equal((await api('assurance-cases/' + caseId)).status, 'open')
  await api('invoice.manual', { customer, charges: [staged.id], service_date: '2026-09-01' }, 409)
  await api('invoice.approve', { invoice: oldDraft.id, acknowledge: true }, 409)

  const next = await invoiceFromRun('2026-08')
  const [line] = next.lines.filter(line => line.kind === 'one_time')
  assert.deepEqual([line.amount_cents, line.evidence.charge, line.evidence.rampCatchUpProposal], [preview.amountCents, staged.id, id])
  assert.equal(line.description, preview.description)
  const billed = await issue(next, '2026-09-01')
  assert.equal(billed.subtotal_cents - oldDraft.subtotal_cents, preview.amountCents)
  assert.deepEqual((await charges()).map(charge => [charge.amount_cents, charge.invoice_id]), [[preview.amountCents, billed.id]])
  assert.ok(!(await invoiceFromRun('2026-09')).lines.some(line => line.kind === 'one_time'), 'later recurring invoices cannot consume it again')
  assert.equal((await h.api('assurance.recheck', agent, { case: caseId })).evidence.chargedCents, preview.amountCents)

  await stageRoundingRamp(h, owner)
  await stageRoundingRamp(h, owner, { cancelled: true })
}

export async function stageRoundingRamp(h, owner, { cancelled = false } = {}) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  const key = cancelled ? 'cancelled-ramp' : 'rounding-ramp'
  const customer = (await api('customer.create', { external_id: key, name: 'Rounding ramp', billing_email: `${key}@example.test` })).id
  const product = (await api('product.create', { code: key, name: 'Rounding ramp seat' })).id
  const price = async amount => (await publishPrice(h, owner, { product, kind: 'seat', unit_amount: amount, taxable: false })).id
  const old = await price('0.15'), signed = await price('0.30')
  const subscription = (await api('subscription.create', { customer, start_date: '2026-06-01', anchor_day: 1, price: [old], quantity: ['1'] })).id
  const sub = await api('subscriptions/' + subscription)
  await api('contract.prepare', { subscription, revision: sub.revision, clause: 'Signed order: one seat at $0.30 from June 2.',
    ramps: [{ item: sub.items[0].id, effective_date: '2026-06-02', price: signed, quantity: 1 }] })
  const { id: run } = await api('billrun.prepare', { period: '2026-06' })
  const invoice = (await api('runs/' + run)).invoices.find(row => row.customer_id === customer).id
  await api('invoice.approve', { invoice, acknowledge: true })
  await api('invoice.finalise', { invoice, issue_date: '2026-07-01' })
  assert.equal((await api('invoices/' + invoice)).subtotal_cents, 15)
  await api('assurance.scan', { period: '2026-06', owner: (await api('me')).id })
  const caseId = (await api('assurance-cases')).find(row => row.customer_id === customer).id
  const request = { kind: 'amendment', title: 'Catch up June seat', assurance_case: caseId, payload: { ramp_catchup: true } }
  const { id: proposal } = await api('proposal.create', request)
  const preview = (await api('proposals/' + proposal)).impact.rampCatchUp
  // Billing rounds the unchanged day to 1¢ and the 29 days at the new
  // rate to 29¢. The signed total is 30¢ against the issued 15¢.
  assert.equal(preview.amountCents, 15)
  if (cancelled) {
    const before = h.mails.length
    await api('subscription.cancel', { subscription, revision: sub.revision, mode: 'immediate', effective_date: '2026-07-01', reason: 'End after final issued invoice' })
    assert.equal((await api('proposal.create', request, 409)).error, 'assurance_no_eligible_invoice')
    assert.equal((await api('proposal.decide', { proposal, decision: 'approved' }, 409)).error, 'proposal_stale')
    assert.deepEqual((await api('customers/' + customer)).charges, [])
    assert.deepEqual((await api('proposals/' + proposal)).customerMessages, [])
    assert.equal(h.mails.length, before)
    return
  }
  const approved = await api('proposal.decide', { proposal, decision: 'approved' })
  const { id: nextRun } = await api('billrun.prepare', { period: '2026-07' })
  const nextInvoice = (await api('runs/' + nextRun)).invoices.find(row => row.customer_id === customer).id
  const lines = (await api('invoices/' + nextInvoice)).lines.filter(line => line.kind === 'one_time')
  assert.deepEqual(lines.map(line => [line.amount_cents, line.evidence.charge]), [[15, approved.charge]])
  return { proposal, charge: approved.charge, caseId }
}
