// A new company in Brisbane whose first real bill is in US dollars. An agent
// prepares it at the door from a signed offer, a person approves it, and what
// the agent reads a minute later is true although the company's day is already
// one ahead of UTC. Part of the first-customer journey, on its own installation.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { accessToken, autonomousPolicy, heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { schemaErrors } from '../../src/modules/agent-door/conformance/schema.mjs'
import { pairedAgent } from './billing-summary.mjs'
import { harness } from './harness.mjs'
import { totp } from './mfa.mjs'
import { nativeCollectionEdge } from './native-collection.mjs'
import { applyPolicy } from './policy-helper.mjs'

const errorOf = answer => answer.result?._meta?.['com.runeditrun/error']
const offer = (id, currency, amount, tax, total) => ({ reference: `${id}/1/deposit`, source: { agreement: id, revision: 1, stage: 'Deposit', title: 'Shop sign', signed_on: '2026-12-20' },
  customer: { external_id: `crm-${id}`, name: `Synthetic ${id}`, billing_email: `${id}@example.test`.toLowerCase() }, currency,
  lines: [{ description: 'Shop sign: deposit', amount, taxable: !!tax }], ...(tax ? { tax: { label: 'GST', rate: '10', amount: tax } } : {}), total, due_date: '2027-01-22' })

/** The card stand-in, which also refunds a charge in the currency it was paid in. */
function refundingEdge() {
  const edge = nativeCollectionEdge(), list = data => Response.json({ object: 'list', has_more: false, data })
  const taken = id => [...edge.charges.values()].map(row => row.value).find(row => row.id === id)
  return { ...edge, refund: null, async fetch(request) {
    const url = new URL(request.url), [, , kind, id] = url.pathname.split('/')
    if (kind === 'charges' && id) return Response.json(taken(id))
    if (kind === 'balance_transactions') return Response.json({ object: 'balance_transaction', id, type: 'refund', currency: this.refund.currency, amount: -this.refund.amount, source: this.refund.id })
    if (kind !== 'refunds') return edge.fetch(request)
    if (request.method === 'GET') return list(this.refund ? [this.refund] : [])
    const form = new URLSearchParams(await request.text()), charge = taken(form.get('charge')), amount = Number(form.get('amount'))
    charge.amount_refunded += amount
    return Response.json(this.refund = { object: 'refund', id: 'synthetic-refund-1', charge: charge.id, payment_intent: charge.payment_intent, amount, currency: charge.currency, status: 'succeeded', created: charge.created, balance_transaction: 'synthetic-refund-balance-1',
      metadata: Object.fromEntries([...form].filter(([name]) => name.startsWith('metadata[')).map(([name, value]) => [name.slice(9, -1), value])) })
  } }
}

export async function brisbaneFirstBill() {
  const edge = refundingEdge(), h = await harness({ localTime: '2026-12-22T14:20:00Z', stripeFetch: request => edge.fetch(request), stripeSecret: 'synthetic-nectar-1' })
  try {
    await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Synthetic Owner' } })
    const owner = await h.signIn(h.vars.OWNER_EMAIL), api = (path, body, status) => h.api(path, owner, body, status)
    await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
    await api('business.configure', { legal_name: 'Synthetic Wattle Signs Pty Ltd', timezone: 'Australia/Brisbane', currency: 'AUD', address_country: 'AU', address_region: 'QLD', invoice_prefix: 'INV', payment_terms_days: 30 })
    const agent = await pairedAgent(h, owner)
    const list = async scope => (await agent.mcp('tools/list', {}, { token: await accessToken(agent, { scope }) })).result
    const call = async (tool, args = {}, options = {}) => agent.tool(`nectar.${tool}`, args, { ...options, token: await accessToken(agent, { scope: agent.resourceScopes.join(' ') }) })
    const { tools } = await list(agent.resourceScopes.join(' '))
    const read = async (tool, args) => {
      const answer = await call(tool, args)
      assert.equal(errorCode(answer), null, JSON.stringify(answer.body))
      assert.deepEqual(schemaErrors(tools.find(row => row.name === `nectar.${tool}`).outputSchema, answer.result.structuredContent), [])
      return answer.result.structuredContent
    }

    // A grant that opens nothing says so. The tax declaration stays the owner's, in one press fewer.
    const nothing = await list('read.unknown')
    assert.deepEqual(nothing.tools, [])
    assert.ok(nothing._meta['com.runeditrun/notice'].scopes.includes('setup:read'))
    assert.equal((await read('setup.status')).next[0].step, 'declare_tax')
    const propose = (bill, options) => call('bills.propose', { ...bill, idempotency_key: options?.key ?? randomUUID() }, options)
    const first = offer('OFFER-1', 'USD', '315.00', null, '315.00')
    const prepared = await h.submit('tax.declare', owner, { tax_country: 'AU', tax_mode: 'gst', tax_rate: '10', tax_registration: '51824753556', tax_note: 'Synthetic GST' }, '/app/settings')
    assert.equal(prepared.searchParams.get('notice'), 'Prepared. Nothing changes until this is approved.', 'a change that still waits is not called saved')
    assert.equal((await read('setup.status')).next[0].step, 'confirm_tax')
    const [{ id: request }] = await api('policies')
    assert.match(await h.page('/app/settings', owner), /name="tax_reviewed" value="yes"/)
    await h.submit('policy.decide', owner, { request, decision: 'approved', confirm_single: 'yes', tax_reviewed: 'yes' }, '/app/settings')
    assert.deepEqual([(await api('business')).taxReady, (await api('business')).tax_reviewed_by], [true, h.vars.OWNER_EMAIL])

    // The company's policy can hold the call. Its yes lets the agent prepare the bill, not issue it.
    const policy = heldPolicy()
    await agent.adopt({ ...policy, rules: policy.rules.filter(rule => rule.class === '*') })
    const key = randomUUID(), held = await propose(first, { key })
    assert.equal(held.result.resultType, 'input_required')
    assert.deepEqual(await api('proposals'), [])
    await agent.decideApproval(held)
    const made = (await propose(first, { key, requestState: held.result.requestState })).result.structuredContent
    await agent.adopt(autonomousPolicy())
    assert.deepEqual([made.status, made.total_cents, made.tax_cents, made.invoice], ['pending', 31500, 0, null])
    assert.match(made.currency_note, /USD.*AUD/)
    const buyers = async () => [(await api('customers')).length, (await h.database.prepare('SELECT COUNT(*) AS n FROM nc_invoices').first()).n, h.mails.filter(mail => JSON.stringify(mail).includes(first.customer.billing_email)).length]
    assert.deepEqual(await buyers(), [0, 0, 0], 'a proposal adds, bills and emails no customer')
    const again = (await propose(first)).result.structuredContent
    assert.deepEqual([again.proposal, again.replayed, (await api('proposals')).length], [made.proposal, true, 1])
    const wrong = await propose({ ...offer('OFFER-3', 'AUD', '200.00', '15.00', '215.00') })
    assert.equal(errorCode(wrong), 'signed_total_differs')
    assert.ok(wrong.result._meta['com.runeditrun/error'].next, 'a refusal names the next step')
    // This company saved no payment details. The agent and the approver learn that before the bill goes out, and may go on.
    const waiting = await read('setup.status')
    assert.deepEqual([waiting.billsSayHowToPay, waiting.next.map(row => [row.step, row.who])], [false, [['add_payment_details', 'owner'], ['approve_bill', 'approver']]])
    // Nectar mails no bill by itself until the owner turns that on. The agent learns that too before a bill reaches nobody, with every button and where it is.
    assert.deepEqual([waiting.billEmail.state, waiting.address], ['on_request', new URL(waiting.address).origin])
    assert.match(waiting.billEmail.how, /nectar\.invoice\.send.*\/app\/billing#invoice-delivery.*“Prepare email delivery policy”.*\/app\/settings#policy-changes.*“Confirm single-approver change”/)
    assert.match(waiting.billSignedOffer.how, /no payment details/)
    for (const answer of [made, again]) assert.match(answer.payment_note, /does not tell the customer how to pay.*\/app\/settings#payment-details.*can be approved without them/)
    const page = await h.page(`/app/proposals/${made.proposal}`, owner)
    assert.match(page, /How the customer pays.*does not tell the customer how to pay/s)
    assert.match(page, /USD 315\.00/); assert.match(page, /company’s own currency is AUD/); assert.doesNotMatch(page, /\$315\.00/)

    // Issued at 00:29 on 23 December in Brisbane: 14:29 on the 22nd in UTC.
    await h.advanceClock('2026-12-22T14:29:31Z')
    await api('proposal.decide', { proposal: made.proposal, decision: 'approved' })
    const billed = (await propose(first)).result.structuredContent.invoice
    assert.deepEqual([billed.number, billed.issueDate, billed.balanceCents, billed.currency], ['INV-000001', '2026-12-23', 31500, 'USD'])
    await h.advanceClock('2026-12-22T14:30:23Z')
    const window = { from: '2026-12-01T00:00:00Z', to: '2026-12-22T14:30:23Z', asOf: '2026-12-22T14:30:23Z' }
    const started = answer => [answer.coverage, answer.reasons.map(row => row.code), /2026-12-23/.test(answer.reasons[0].detail)]
    for (const answer of [await read('billing.summary', { metric: 'confirmed_collections', ...window }), await read('billing.summary', { metric: 'paid_starts', ...window }), await read('collections.detail', window)]) {
      assert.deepEqual(started(answer), ['partial', ['billing_started'], true])
    }
    const earlier = await read('billing.summary', { metric: 'confirmed_collections', ...window, to: '2026-12-22T14:00:00Z' })
    assert.deepEqual([earlier.coverage, earlier.reasons[0].code], ['no_source', 'billing_not_started'], 'the company’s 23 December begins at 14:00 UTC')
    const [{ id: customer }] = await api('customers')
    const { next, ...plan } = await read('reminder.plan', { customer })
    assert.deepEqual(plan, { available: false, reason: 'not_yet_due' }); assert.match(next, /2027-01-22/)
    assert.equal((await read('reminder.due')).currency, null)
    const collect = (await read('setup.status')).next
    assert.deepEqual(collect.map(row => row.step), ['collect_first_invoice']); assert.match(collect[0].how, /issued without payment details/)
    assert.match(billed.paymentNote, /stays as issued/)
    // The open bill is the way to be paid. A new one would ask for the same money twice.
    const { next: advice } = await read('customer.card', { customer })
    assert.ok(advice.indexOf('do not bill the same thing again') > 0 && advice.indexOf('do not bill the same thing again') < advice.indexOf('one_off_invoice'), advice)
    assert.doesNotMatch(await h.page(`/app/invoices/${billed.id}`, owner), /Tax destination at issue|Unknown/)

    assert.doesNotMatch(await h.page('/app', owner), /Start a subscription/, 'a company that bills single jobs is not asked to start a subscription')

    // Beside a bill in the company's own currency, each is totalled by itself.
    const local = offer('OFFER-2', 'AUD', '200.00', '20.00', '220.00'), second = (await propose(local)).result.structuredContent
    assert.equal(second.currency_note, undefined)
    // The owner adds the details while this bill waits. The same proposal then carries them, and the issued bill is unchanged.
    // A misspelt field is refused by name, not saved without the bank details.
    const misspelt = await api('business.configure', { ...await api('business'), payment_details: 'IBAN' }, 400)
    assert.deepEqual([misspelt.error, misspelt.detail?.fields ?? misspelt.fields], ['unexpected_input', ['payment_details']])
    const save = async remitTo => api('business.configure', { ...await api('business'), invoice_branding: { remitTo } })
    const printed = async id => (await api(`invoices/${id}`)).calculation.inputs.invoiceContent.branding.remitTo, details = 'Pay by bank transfer to Synthetic Bank\nQuote the invoice number'
    await save(details)
    assert.match(await h.page(`/app/proposals/${second.proposal}`, owner), /Pay by bank transfer to Synthetic Bank\nQuote the invoice number/)
    assert.deepEqual([(await propose(local)).result.structuredContent.payment_note, (await read('setup.status')).billsSayHowToPay], [undefined, true])
    await api('proposal.decide', { proposal: second.proposal, decision: 'approved' })
    const issued = (await propose(local)).result.structuredContent.invoice
    assert.deepEqual([issued.paymentNote, await printed(issued.id), await printed(billed.id)], [undefined, details, ''])
    // With no email the owner hands the bill over, so its page gives the file the customer would get.
    assert.match(await h.page(`/app/invoices/${issued.id}`, owner), new RegExp(`href="/app/invoices/${issued.id}\\.pdf"`))
    const file = await h.raw(`/app/invoices/${issued.id}.pdf`, { cookie: owner }), pdf = Buffer.from(await file.arrayBuffer()).toString('latin1')
    assert.deepEqual([file.status, file.headers.get('content-type'), pdf.slice(0, 5)], [200, 'application/pdf', '%PDF-'])
    for (const line of [issued.number, 'Pay by bank transfer to Synthetic Bank']) assert.ok(pdf.includes(Buffer.from(line, 'latin1').toString('hex')), line)
    assert.notEqual((await h.raw(`/app/invoices/${issued.id}.pdf`)).status, 200)
    // Details that change under a waiting bill are never swapped in: the approver read other ones.
    const third = (await propose(offer('OFFER-4', 'AUD', '10.00', '1.00', '11.00'))).result.structuredContent
    await save('Pay by bank transfer to another account')
    assert.equal((await api('proposal.decide', { proposal: third.proposal, decision: 'approved' }, 409)).error, 'proposal_stale')
    const ages = await api('ageing')
    assert.deepEqual([ages.currency, ages.totals, ages.byCurrency.map(row => [row.currency, row.totals.total])], [null, null, [['AUD', 22000], ['USD', 31500]]])
    const receivables = await h.page('/app/receivables', owner)
    for (const owed of [/AUD 220\.00/, /USD 315\.00/]) assert.match(receivables, owed)
    assert.doesNotMatch(receivables, /535\.00/)
    const month = await read('revenue.month', { period: '2026-12' })
    assert.deepEqual([month.available, month.reason], [false, 'mixed_currency_report_requires_currency_report'])

    // A rate nobody signed is refused even where a small bill rounds to the same cents.
    const refusal = answer => { const { next, detail } = answer.result._meta['com.runeditrun/error']; return [errorCode(answer), detail.why, next] }
    const small = offer('OFFER-5', 'AUD', '0.20', '0.02', '0.22')
    assert.deepEqual(refusal(await propose({ ...small, tax: { ...small.tax, rate: '11' } })).slice(0, 2), ['signed_total_differs', 'policy_has_another_rate'])
    // The owner saves "no tax". A sale signed with GST is then never billed without it, and the agent hears who cures that and where.
    await h.submit('tax.declare', owner, { tax_country: 'AU', tax_mode: 'no_tax', tax_note: 'Synthetic, no GST' }, '/app/settings')
    const [{ id: untaxed }] = (await api('policies')).filter(row => row.status === 'pending')
    await h.submit('policy.decide', owner, { request: untaxed, decision: 'approved', confirm_single: 'yes', tax_reviewed: 'yes' }, '/app/settings')
    assert.deepEqual((await read('setup.status')).taxPolicy, { charges_tax: false, name: null, rate: null, country: 'AU', state: null })
    const waitingCount = (await api('proposals')).length, taxed = offer('OFFER-6', 'AUD', '300.00', '30.00', '330.00'), [code, why, cure] = refusal(await propose(taxed))
    assert.deepEqual([code, why, (await api('proposals')).length], ['signed_total_differs', 'policy_charges_no_tax', waitingCount])
    assert.match(cure, /signed GST at 10%.*charges no tax.*Only the owner.*\/app\/settings.*already issued stay as they are/)
    const { tax: _tax, ...bare } = taxed
    assert.equal(refusal(await propose({ ...bare, total: '300.00', tax_on_top: true }))[1], 'policy_has_no_tax_to_add')
    // What the customer signed about tax is printed, and the issued bills come back as they were issued.
    const reason = 'No GST is charged: export of services', exported = { ...offer('OFFER-7', 'AUD', '50.00', null, '50.00'), tax_note: reason }
    const abroad = (await propose(exported)).result.structuredContent
    assert.ok((await h.page(`/app/proposals/${abroad.proposal}`, owner)).includes(reason))
    await api('proposal.decide', { proposal: abroad.proposal, decision: 'approved' })
    assert.ok((await h.page(`/app/invoices/${(await propose(exported)).result.structuredContent.invoice.id}`, owner)).includes(reason))
    const { billed: back } = await read('bills.read', { reference: [local.reference, exported.reference] })
    assert.deepEqual(back.map(row => [row.reference, row.status, row.total_cents, row.tax_cents, row.balance_cents]), [[local.reference, 'issued', 22000, 2000, 22000], [exported.reference, 'issued', 5000, 0, 5000]])
    // The customer asks for its full name. The agent prepares that once; a person approves it, and only the name moves.
    const wish = { invoice: billed.number, name: 'Synthetic Offer One Pty Ltd', address: '5 Wattle Lane\nBrisbane QLD 4000', reason: 'The customer asked for its full company name' }
    const correct = () => call('bill.correct', { ...wish, idempotency_key: randomUUID() }), asked = (await correct()).result.structuredContent
    assert.deepEqual([asked.status, asked.from.name, asked.to.name, asked.invoice.totalCents, (await correct()).result.structuredContent.proposal], ['pending', first.customer.name, wish.name, 31500, asked.proposal])
    assert.equal((await api(`invoices/${billed.id}`)).billedTo.name, first.customer.name)
    assert.match(await h.page(`/app/proposals/${asked.proposal}`, owner), /Synthetic Offer One Pty Ltd[\s\S]*full company name[\s\S]*Approve and correct the bill/)
    await api('proposal.decide', { proposal: asked.proposal, decision: 'approved' })
    const right = await api(`invoices/${billed.id}`)
    assert.deepEqual([right.billedTo.name, right.billedTo.corrected.from.name, right.number, right.total_cents, right.customer_name], [wish.name, first.customer.name, billed.number, 31500, first.customer.name])
    assert.equal(errorCode(await correct()), 'invoice_details_unchanged')
    // An empty address is an answer: the approver reads that none is printed, and the bill then prints none.
    const unaddressed = () => call('bill.correct', { ...wish, address: '', idempotency_key: randomUUID() }), without = (await unaddressed()).result.structuredContent
    assert.deepEqual([without.from.address, without.to.address], [wish.address, ''])
    assert.match(await h.page(`/app/proposals/${without.proposal}`, owner), /5 Wattle Lane.*None printed/s)
    await api('proposal.decide', { proposal: without.proposal, decision: 'approved' })
    assert.deepEqual([(await api(`invoices/${billed.id}`)).billedTo.address, errorCode(await unaddressed())], ['','invoice_details_unchanged'])
    // Money the customer already has here is named before the next bill is approved, and after.
    await api('payment.record', { customer, currency: 'USD', amount: '40.00', received_on: '2026-12-23', method: 'bank_transfer', reference: 'synthetic-early' })
    const next2 = { ...offer('OFFER-8', 'USD', '100.00', null, '100.00'), customer: first.customer }, credited = (await propose(next2)).result.structuredContent
    assert.match(credited.credit_note, /holds USD 40\.00 of credit/); assert.match(credited.next, /credit_note/)
    await api('proposal.decide', { proposal: credited.proposal, decision: 'approved' })
    const owing = (await propose(next2)).result.structuredContent
    assert.match(owing.invoice.creditNote, /holds USD 40\.00 of credit/); assert.equal(owing.invoice.balanceCents, 10000)
    console.log('NEC-14 first bill in Brisbane: prepared at the agent door in USD, approved by a person, and true reports a minute later passed')
    await cardDeskFlow({ h, owner, api, agent, call, read, propose })
    await savedCardFlow({ h, owner, api, propose, edge })
  } finally { await h.close() }
}

/** NEC-11: card money taken at a desk. Said with the bill it goes out as paid; said later, one yes covers the list. */
async function cardDeskFlow({ h, owner, api, agent, call, read, propose }) {
  const factor = await api('mfa.totp.start', {})
  await api('mfa.totp.confirm', { factor: factor.factor, code: totp(factor.secret, Date.parse('2026-12-22T14:30:23Z')) })
  await applyPolicy(h, owner, 'billing.notice.configure', { kind: 'invoice_issued', sender: 'nectar', revision: 0, confirm: true })
  const visit = (name, extra) => ({ ...offer(name, 'AUD', '90.00', null, '90.00'), ...extra })
  const said = (reference, amount = '90.00') => ({ amount, received_on: '2026-12-22', reference, told: 'Paid by card after the visit', told_by: 'Synthetic desk' })
  const structured = answer => { assert.equal(errorCode(answer), null, JSON.stringify(answer.body)); return answer.result.structuredContent }
  const issue = async bill => { await api('proposal.decide', { proposal: structured(await propose(bill)).proposal, decision: 'approved' }); return structured(await propose(bill)) }
  const mail = bill => h.mails.filter(row => JSON.stringify(row.to).includes(bill.customer.billing_email))

  // A grant to prepare bills does not become a grant to say what was paid.
  const paid = visit('ADA', { card_payment: said('T-1') }), billsOnly = agent.resourceScopes.filter(scope => scope !== 'prepare.card_payments').join(' ')
  const refused = await agent.tool('nectar.bills.propose', { ...paid, idempotency_key: randomUUID() }, { token: await accessToken(agent, { scope: billsOnly }) })
  assert.equal(errorCode(refused), 'forbidden')
  assert.match(errorOf(await propose(visit('ADA', { customer: { ...paid.customer, external_id: 'ada@example.test' } }))).next, /letters, digits.*email/i)
  const before = (await api('payments')).length, ada = await issue(paid)
  assert.deepEqual([ada.card_payment.state, ada.invoice.balanceCents], ['recorded', 0])
  const [bo, cy, dee] = [await issue(visit('BO')), await issue(visit('CY')), await issue(visit('DEE'))]
  await h.advanceClock('2026-12-22T14:32:00Z')
  await h.raw(`/cdn-cgi/local/scheduled?time=${Date.parse('2026-12-22T14:32:00Z')}&cron=${encodeURIComponent('* * * * *')}`)
  assert.match(mail(paid)[0].text, /It is paid, and you owe nothing on it\. The payment was received on 22 December 2026/)
  assert.doesNotMatch(mail(paid)[0].text, /, due /)
  assert.match(mail(visit('BO'))[0].text, /, due /)

  // One list, one yes. A person types one of them meanwhile, and one no longer fits.
  const line = (bill, reference, extra = {}) => ({ bill: bill.invoice.number, currency: 'AUD', ...said(reference), ...extra })
  const list = { payments: [line(bo, 'T-2'), line(cy, 'T-3'), line(dee, 'T-4'), line(dee, 'T-5', { currency: 'USD' }), line(dee, 'T-6', { amount: '900.00' }), line(ada, 'T-7', { amount: '20.00' })] }
  const bring = async () => structured(await call('card_payments.propose', { ...list, idempotency_key: randomUUID() }))
  const brought = await bring(), states = answer => answer.results.map(row => row.refused ?? row.state)
  assert.deepEqual(states(brought), ['waiting', 'waiting', 'waiting', 'currency_mismatch', 'card_payment_waiting', 'invoice_already_settled'])
  assert.ok(brought.results.filter(row => row.refused).every(row => row.next))
  const { proposal } = brought.results[0]
  assert.deepEqual([(await bring()).results[0].proposal, (await api('payments')).length], [proposal, before + 1], 'the same list again waits once and records nothing')
  const pay = async (bill, amount, reference) => {
    const { payment } = await api('payment.record', { customer: (await api(`invoices/${bill.invoice.id}`)).customer_id, amount, received_on: '2026-12-22', method: 'card_external', reference })
    await api('payment.allocate', { payment, invoice: bill.invoice.id, amount })
  }
  await pay(cy, '90.00', 'typed by hand'); await pay(dee, '50.00', 'half in cash')
  assert.match(await h.page(`/app/proposals/${proposal}`, owner), /did not see any card charge.*Already recorded.*Not recorded\./s)
  const answers = await Promise.all([0, 1].map(() => h.raw('/api/nectar/proposal.decide', { cookie: owner, body: { proposal, decision: 'approved' } })))
  assert.deepEqual(answers.map(answer => answer.status).toSorted(), [200, 409])
  const done = await answers.find(answer => answer.status === 200).json()
  assert.deepEqual(done.payments.map(row => [row.reference, row.state, row.code]), [['T-2', 'recorded', undefined], ['T-3', 'already_recorded', undefined], ['T-4', 'not_recorded', 'exceeds_balance']])
  const after = await bring()
  assert.match(after.results[1].next, /under the reference in payment.*paid twice/)
  // Sent again, the money above the bill is shown as credit and waits for its own yes.
  assert.deepEqual([(await api('payments')).length, (await api(`invoices/${bo.invoice.id}`)).balanceCents, states(after).slice(0, 3), after.results[2].credit_cents], [before + 4, 0, ['recorded', 'recorded', 'waiting'], 5000])
  assert.match(await h.page(`/app/invoices/${bo.invoice.id}`, owner), /did not see the card charge.*Synthetic desk said/s)
  assert.equal(mail(visit('BO')).length, 1, 'recording a payment later mails nobody')

  // A customer who paid too much, or twice, keeps the rest as credit. A transfer is never taken for the card payment.
  const send = async (...payments) => structured(await call('card_payments.propose', { payments, idempotency_key: randomUUID() })).results
  const credits = async () => Object.fromEntries((await api('payments')).filter(row => row.method === 'card_external' && row.unallocated_cents > 0).map(row => [row.reference, row.unallocated_cents]))
  assert.match(await h.page(`/app/proposals/${after.results[2].proposal}`, owner), /AUD 40\.00 goes on this bill|\$40\.00 goes on this bill/)
  await api('proposal.decide', { proposal: after.results[2].proposal, decision: 'approved' })
  const eli = await issue(visit('ELI')), other = line(eli, 'T-8')
  structured(await call('statement.record', { content: `Date,Description,Amount\n22/12/2026,ELI ${eli.invoice.number},90.00`, idempotency_key: randomUUID() }))
  const [twice] = await send(other)
  assert.deepEqual([twice.refused, twice.detail.payments.map(row => row.method)], ['invoice_already_settled', ['bank_transfer']])
  const [second] = await send({ ...other, separate_from: twice.detail.separate_from })
  assert.match(await h.page(`/app/proposals/${second.proposal}`, owner), /stays as the customer’s credit.*other money than what is already in: Bank transfer/s)
  assert.deepEqual(await credits(), { 'T-4': 5000 }, 'nothing is recorded before the yes')
  await api('proposal.decide', { proposal: second.proposal, decision: 'approved' })
  assert.deepEqual([await credits(), (await send(other))[0].state], [{ 'T-4': 5000, 'T-8': 9000 }, 'recorded'])
  const over = await issue(visit('FAY', { card_payment: said('T-9', '100.00') }))
  assert.deepEqual([over.card_payment.credit_cents, over.invoice.balanceCents, (await credits())['T-9']], [1000, 0, 1000])

  // One doubted line stops only itself, and its reason reaches the agent.
  const late = [await issue(visit('GIL')), await issue(visit('HAN')), await issue(visit('IDA'))], doubted = late.map((bill, index) => line(bill, `T-1${index}`))
  const day = (await send(...doubted))[0].proposal
  const split = await api('proposal.decide', { proposal: day, decision: 'approved', line: ['T-10', 'T-11'], answer: ['yes', 'no'], why: ['', 'Not on the machine'] })
  assert.deepEqual(split.payments.map(row => row.state), ['recorded', 'rejected', 'moved'])
  const heard = await send(...doubted)
  assert.deepEqual(heard.map(row => [row.state, row.why, row.proposal]), [['recorded', undefined, undefined], ['rejected', 'Not on the machine', day], ['waiting', undefined, split.waiting.proposal]])

  // An evening on one page: a yes, a no and a bill that changed since, pressed twice and sent once more.
  const evening = [visit('JON', { card_payment: said('T-13') }), visit('KIM', { card_payment: said('T-14') }), visit('LEO', { card_payment: said('T-15') })]
  const wait = []
  for (const bill of evening) wait.push(structured(await propose(bill)).proposal)
  const sheet = await h.page('/app/proposals/waiting', owner), seen = id => sheet.match(new RegExp(`name="proposal" value="${id}"><input type="hidden" name="line" value=""><input type="hidden" name="seen" value="(\\w+)"`))[1]
  assert.match(sheet, /name="line" value="T-12"/, 'the payment left for later is on the same page')
  await api('customer.create', { external_id: evening[2].customer.external_id, name: 'Made meanwhile', billing_email: 'meanwhile@example.test' })
  const pressed = { proposal: [...wait, split.waiting.proposal], line: ['', '', '', 'T-12'], seen: [...wait.map(seen), ''], answer: ['yes', 'no', 'yes', 'yes'], why: ['', 'Paid in cash', '', ''] }
  const presses = [...await Promise.all([0, 1].map(() => api('proposals.decide', pressed))), await api('proposals.decide', pressed)]
  for (const { results } of presses) assert.deepEqual(results.map(row => row.state), ['issued', 'rejected', 'stale', 'recorded'])
  assert.match(presses[0].said, /1 changed after you opened this page.*LEO/)
  assert.match(await h.page('/app/proposals/waiting', owner), /A customer with the ID crm-LEO was added since/, 'the page says what is different')
  assert.equal(new Set(presses.map(({ results }) => results[0].number)).size, 1)
  const told = await Promise.all(evening.map(async bill => structured(await propose(bill))))
  assert.deepEqual(told.map(row => [row.status, row.why, row.invoice?.balanceCents]), [['approved', undefined, 0], ['rejected', 'Paid in cash', undefined], ['pending', undefined, undefined]])
  const kept = (await api('payments')).map(row => row.reference).filter(reference => /^T-1[0-5]$/.test(reference)).toSorted()
  assert.deepEqual(kept, ['T-10', 'T-12', 'T-13'], 'only a yes is in the books, once')

  // "Not now" stays through later saves and on a page opened before it. A line that does not add up never starts at yes.
  const [mia, ned, oda] = [await issue(visit('MIA')), await issue(visit('NED')), await issue(visit('ODA'))]
  const [{ proposal: mixed }] = await send(line(mia, 'T-16'), line(ned, 'T-17', { amount: '58.00' })), [shared] = await send(line(oda, 'T-17'))
  assert.deepEqual(shared.same_reference.map(row => row.bill), [ned.invoice.number])
  const starts = async () => { const html = await h.page('/app/proposals/waiting', owner); return Object.fromEntries([...html.matchAll(/name="line" value="(T-\d+)".*?name="answer".*?value="(\w+)" selected/gs)].map(([, reference, start]) => [reference, start])) }
  const asked = await starts()
  assert.ok(asked['T-16'] === 'yes' && asked['T-17'] === 'later', JSON.stringify(asked))
  assert.match(await h.page('/app/proposals/waiting', owner), /The slip says[^.]*58\.00, the bill asks for[^.]*90\.00.*Receipt T-17 is also given for/s)
  const press = (references, answer) => api('proposals.decide', { proposal: references.map(() => mixed), line: references, seen: references.map(() => ''), answer: references.map(() => answer), why: references.map(() => '') })
  assert.deepEqual((await press(['T-16', 'T-17'], 'later')).results.map(row => row.state), ['waiting', 'waiting'])
  await press(['T-16', 'T-17'], 'yes')
  assert.deepEqual([(await starts())['T-16'], (await send(line(mia, 'T-16')))[0].set_aside, (await api('payments')).some(row => row.reference === 'T-16')], ['later', true, false])
  // One yes to a whole list names no line, so it records only what nobody set aside.
  assert.equal((await api('proposal.decide', { proposal: mixed, decision: 'approved' }, 409)).error, 'card_payments_set_aside')
  const [pat, quy] = [await issue(visit('PAT')), await issue(visit('QUY'))], [{ proposal: both }] = await send(line(pat, 'T-18'), line(quy, 'T-19'))
  await api('proposal.decide', { proposal: both, decision: 'approved', line: ['T-19'], answer: ['later'], why: [''] })
  assert.deepEqual((await api('proposal.decide', { proposal: both, decision: 'approved' })).payments.map(row => [row.reference, row.state, row.code]), [['T-18', 'recorded', undefined], ['T-19', 'moved', 'set_aside']])
  assert.equal((await starts())['T-19'], 'later')

  // One read names who owes what and whose money is held. A transfer may go on the customer's own bill; card money waits for a person.
  const [nedId, fayId] = await Promise.all([ned, over].map(async bill => (await api(`invoices/${bill.invoice.id}`)).customer_id))
  const { payment: transfer } = await api('payment.record', { customer: nedId, amount: '100.00', received_on: '2026-12-22', method: 'bank_transfer', reference: 'NED EARLY' })
  const owes = async customer => (await read('bills.read', { open: true, customer })).customers.map(row => [row.owedCents, row.heldCents, row.held.map(held => held.usedBy)])
  assert.deepEqual([await owes(nedId), await owes(fayId)], [[[9000, 10000, ['nectar.payment.move']]], [[0, 1000, ['person']]]])
  const everyone = await read('bills.read', { open: true }), page = await read('bills.read', { open: true, limit: 1 })
  // Who owes what needs its own grant beside read.bills. Either one alone opens nothing of it.
  for (const [scope, code] of [['read.bills', 'forbidden'], ['read.open_bills', 'insufficient_scope']])
    assert.equal(errorCode(await agent.tool('nectar.bills.read', { open: true }, { token: await accessToken(agent, { scope }) })), code)
  assert.equal(errorCode(await call('bills.read', { limit: 1 })), 'open_or_signed')
  assert.deepEqual([page.totals, page.customersLeft], [everyone.totals, everyone.customers.length - 1], 'the totals cover everyone, whatever the page')
  assert.deepEqual(everyone.totals.map(row => [row.currency, row.owedCents]).toSorted(), (await api('ageing')).byCurrency.map(row => [row.currency, row.totals.total]).toSorted())
  const use = (payment, bill) => call('payment.move', { payment, from: 'credit', to: [{ number: bill.invoice.number }], reason: 'Paid before the bill', idempotency_key: randomUUID() })
  // A person keeps the transfer apart from the bill. The agent reads that and cannot put it there; it can once a person used some by name.
  const nedHeld = async () => (await api(`invoices/${ned.invoice.id}`)).heldMoney.basis
  await api('balance.keep_apart', { invoice: ned.invoice.id, held: await nedHeld() })
  assert.deepEqual((await read('bills.read', { open: true, customer: nedId })).customers[0].held[0].keptApartFrom, [ned.invoice.number])
  assert.equal(errorCode(await use(transfer, ned)), 'held_money_kept_apart')
  assert.equal((await api('payment.allocate', { payment: transfer, invoice: ned.invoice.id, amount: '90.00' }, 409)).error, 'held_money_kept_apart')
  await api('payment.allocate', { payment: transfer, invoice: ned.invoice.id, amount: '90.00', held: await nedHeld() })
  assert.deepEqual(await owes(nedId), [[0, 1000, ['nectar.payment.move']]])
  assert.equal(errorCode(await use((await api('payments')).find(row => row.reference === 'T-9').id, oda)), 'payment_from_processor')

  // Card money typed in after the bill's page was opened: that page's yes issues nothing, because the bill would now go out unpaid.
  const wes = visit('WES', { customer: visit('MIA').customer, card_payment: said('T-22', '95.00') }), { proposal: waits } = structured(await propose(wes))
  const opened = async () => { const html = await h.page(`/app/proposals/${waits}`, owner); return { html, seen: html.match(/name="cards_seen" value="([^"]+)"/)[1] } }
  const { seen: first } = await opened(), count = (await api('invoices')).length
  await api('payment.record', { customer: (await api(`invoices/${mia.invoice.id}`)).customer_id, amount: '95.00', received_on: '2026-12-22', method: 'card_external', reference: 'typed meanwhile' })
  assert.equal((await api('proposal.decide', { proposal: waits, decision: 'approved', cards_seen: first }, 409)).error, 'card_payment_changed')
  assert.deepEqual([(await api('invoices')).length, structured(await propose(wes)).status], [count, 'pending'])
  assert.match((await opened()).html, /Not recorded\..*may be this money/s)

  // The money reaching the bank is not counted again, and a named line asks.
  const bank = await read('statement.match', { content: 'Date,Description,Amount\n23/12/2026,TYRO SETTLEMENT,180.00\n23/12/2026,CARD SYNTHETIC BO,90.00\n23/12/2026,CARDPOINT SETTLEMENT 22-23 DEC,181.00' })
  assert.deepEqual(bank.lines.map(row => row.status), ['not_customer_money', 'question', 'not_customer_money'])
  console.log('NEC-11 cardDeskFlow: card money an agent brings is recorded once on one yes, and the mail of a paid bill says paid passed')
}

/** A card the company keeps in its own Stripe pays a bill in Australian or New Zealand dollars on the owner's yes, and only there. */
async function savedCardFlow({ h, owner, api, propose, edge }) {
  const account = 'synthetic-nectar-native-account-1', stripeOf = n => `synthetic-nectar-native-customer-${n}`
  edge.capturedAt('2026-12-22T14:32:00Z')
  await applyPolicy(h, owner, 'tax.declare', { tax_country: 'AU', tax_mode: 'gst', tax_rate: '10', tax_registration: '51824753556', tax_note: 'Synthetic GST' })
  await api('tax.review', { revision: (await api('business')).revision })
  const issue = async (name, ...money) => {
    const bill = offer(name, ...money), prepared = (await propose(bill)).result.structuredContent
    await api('proposal.decide', { proposal: prepared.proposal, decision: 'approved' })
    return api(`invoices/${(await propose(bill)).result.structuredContent.invoice.id}`)
  }
  const link = (bill, n) => api('collection.customer.bind', { customer: bill.customer_id, account_ref: account, stripe_customer_ref: stripeOf(n), confirm: true })
  const listed = async bill => { const { ready, without } = await api('card-charges'); return [ready.find(row => row.invoice === bill.id), without.find(row => row.invoice === bill.id)] }

  // 200.00 and 10% GST: the card pays 220.00 AUD, and Nectar's books and Stripe say the same.
  const taxed = await issue('SAVED-1', 'AUD', '200.00', '20.00', '220.00')
  assert.deepEqual([taxed.currency, taxed.tax_cents, taxed.total_cents, (await listed(taxed))[1].why], ['AUD', 2000, 22000, 'not_linked'])
  const issuedPage = await h.page(`/app/invoices/${taxed.id}`, owner)
  assert.ok(issuedPage.includes('action="/app/do/collection.prepare"'))
  await link(taxed, 1)
  const [offered] = await listed(taxed)
  assert.deepEqual([offered.currency, offered.amountCents, offered.card.last4], ['AUD', 22000, '4242'])
  const chargePage = await h.page('/app/card-charges', owner)
  assert.ok(chargePage.includes(`value="${offered.charge}"`) && chargePage.includes(`${offered.currency} ${(offered.amountCents / 100).toFixed(2)}`))
  const paid = await api('collection.confirm', (await api('collection.prepare', { invoice: taxed.id })).instructions.confirm)
  assert.deepEqual([paid.status, paid.proof.currency, paid.proof.amountCents], ['collected', 'aud', 22000])
  const [charge] = [...edge.charges.values()].map(row => row.value)
  assert.deepEqual([edge.charges.size, charge.currency, charge.amount], [1, 'aud', 22000])
  const settled = await api(`invoices/${taxed.id}`), received = (await api('payments')).find(row => row.customer_id === taxed.customer_id)
  assert.deepEqual([settled.balanceCents, received.currency, received.amount_cents, received.unallocated_cents], [0, 'AUD', 22000, 0])
  assert.equal((await listed(taxed)).some(Boolean), false, 'a paid bill is not offered again')
  // A refund of a taxed bill is made in Stripe, as in every currency; one of an untaxed bill goes from here, below.
  const back = { invoice: taxed.id, amount: '20.00', destination: 'original' }, { basis, executionAvailable } = await api('invoice.refund.preview', back)
  assert.equal(executionAvailable, false)
  assert.equal((await api('invoice.refund.execute', { ...back, basis, reason: 'Synthetic complaint', confirm: true }, 409)).error, 'invoice_refund_provider_tax_required')

  // The bank says no: the bill stays owed and says why, and nothing tries again by itself.
  const refused = await issue('SAVED-2', 'AUD', '100.00', '10.00', '110.00')
  await link(refused, 3)
  edge.refuseNext('card_declined', 'insufficient_funds')
  const { charge: yes } = (await listed(refused))[0]
  const { collected, results: [declined] } = await api('collection.charge', { charges: [yes], confirm: true })
  assert.deepEqual([collected, declined.status, (await api(`invoices/${refused.id}`)).balanceCents], [0, 'declined', 11000])
  const afterDecline = await h.page('/app/card-charges', owner)
  assert.ok(afterDecline.includes(`/app/invoices/${refused.id}#collection`) && !afterDecline.includes(`value="${yes}"`))
  assert.equal((await api('collection.recovery.prepare', { request: declined.request }, 409)).error, 'native_recovery_attempt_limit', 'as for a US dollar bill: not again on the same card so soon')
  assert.equal((await api('collection.charge', { charges: [yes], confirm: true })).results[0].status, 'refused')
  assert.deepEqual([edge.intents.size, edge.charges.size], [2, 1])

  const kiwi = await issue('SAVED-3', 'NZD', '50.00', null, '50.00')
  await link(kiwi, 4)
  assert.equal((await api('collection.charge', { charges: [(await listed(kiwi))[0].charge], confirm: true })).collected, 1)
  assert.deepEqual([(await api(`invoices/${kiwi.id}`)).balanceCents, [...edge.charges.values()].at(-1).value.currency], [0, 'nzd'])
  const some = { invoice: kiwi.id, amount: '20.00', destination: 'original' }, quote = await api('invoice.refund.preview', some)
  const sent = await api('invoice.refund.execute', { ...some, basis: quote.basis, reason: 'Synthetic complaint', confirm: true })
  assert.deepEqual([quote.currency, sent.status, edge.refund.currency, edge.refund.amount], ['NZD', 'completed', 'nzd', 2000])
  assert.deepEqual((await api(`invoices/${kiwi.id}`)).credits.map(row => [row.currency, row.amount_cents]), [['NZD', 2000]])

  // Every other way to take a card or a bank debit stays with US dollar bills.
  const open = await issue('SAVED-4', 'AUD', '30.00', '3.00', '33.00')
  edge.customers.set('synthetic-nectar-au-customer', { account: 1, method: 'synthetic-nectar-au-card' })
  await api('collection.customer.bind', { customer: open.customer_id, account_ref: account, stripe_customer_ref: 'synthetic-nectar-au-customer', confirm: true })
  const work = (await api('charge.add', { customer: open.customer_id, amount: '40.00', description: 'Shop sign: rest', effective_date: '2026-12-22', taxable: true })).charge
  const draft = (await api('invoice.manual', { customer: open.customer_id, charges: [work], service_date: '2026-12-22' })).id
  for (const [action, body, code] of [
    ['proposal.create', { kind: 'amendment', title: 'Pay page', payload: { payment_link: true, invoice: open.id } }, 'payment_link_currency_unsupported'],
    ['invoice.partial.prepare', { invoice: open.id, amount_cents: 1000 }, 'invoice_partial_unsupported_source'],
    ['automatic.collection.prepare', { invoice: draft, issue_date: '2026-12-23' }, 'automatic_collection_draft_required'],
    ['payment.ach_evidence.record', { invoice: open.id, account_ref: account, payment_intent_ref: 'synthetic-intent', confirm: true }, 'currency_path_not_supported'],
  ]) assert.deepEqual([action, (await api(action, body, 409)).error], [action, code])
  assert.deepEqual([edge.intents.size, edge.calls.filter(call => call.method === 'POST').length], [3, 3], 'three charges were asked for, and nothing else')
  console.log('First bill in Brisbane: a saved card pays an AUD bill with GST and an NZD bill once each, a decline stays owed, and dollar-only ways stay closed')
}
