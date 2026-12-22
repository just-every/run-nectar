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
import { applyPolicy } from './policy-helper.mjs'

const errorOf = answer => answer.result?._meta?.['com.runeditrun/error']
const offer = (id, currency, amount, tax, total) => ({ reference: `${id}/1/deposit`, source: { agreement: id, revision: 1, stage: 'Deposit', title: 'Shop sign', signed_on: '2026-12-20' },
  customer: { external_id: `crm-${id}`, name: `Synthetic ${id}`, billing_email: `${id}@example.test`.toLowerCase() }, currency,
  lines: [{ description: 'Shop sign: deposit', amount, taxable: !!tax }], ...(tax ? { tax: { label: 'GST', rate: '10', amount: tax } } : {}), total, due_date: '2027-01-22' })

export async function brisbaneFirstBill() {
  const h = await harness({ localTime: '2026-12-22T14:20:00Z' })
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
    await h.submit('tax.declare', owner, { tax_country: 'AU', tax_mode: 'gst', tax_rate: '10', tax_registration: '51824753556', tax_note: 'Synthetic GST' }, '/app/settings')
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

    // Beside a bill in the company's own currency, each is totalled by itself.
    const local = offer('OFFER-2', 'AUD', '200.00', '20.00', '220.00'), second = (await propose(local)).result.structuredContent
    assert.equal(second.currency_note, undefined)
    // The owner adds the details while this bill waits. The same proposal then carries them, and the issued bill is unchanged.
    const save = async remitTo => api('business.configure', { ...await api('business'), invoice_branding: { remitTo } })
    const printed = async id => (await api(`invoices/${id}`)).calculation.inputs.invoiceContent.branding.remitTo, details = 'Pay by bank transfer to Synthetic Bank\nQuote the invoice number'
    await save(details)
    assert.match(await h.page(`/app/proposals/${second.proposal}`, owner), /Pay by bank transfer to Synthetic Bank\nQuote the invoice number/)
    assert.deepEqual([(await propose(local)).result.structuredContent.payment_note, (await read('setup.status')).billsSayHowToPay], [undefined, true])
    await api('proposal.decide', { proposal: second.proposal, decision: 'approved' })
    const issued = (await propose(local)).result.structuredContent.invoice
    assert.deepEqual([issued.paymentNote, await printed(issued.id), await printed(billed.id)], [undefined, details, ''])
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
    console.log('NEC-14 first bill in Brisbane: prepared at the agent door in USD, approved by a person, and true reports a minute later passed')
    await cardDeskFlow({ h, owner, api, agent, call, read, propose })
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
  assert.match(mail(paid)[0].text, /It is paid, and you owe nothing on it\. The payment was received on December 22, 2026/)
  assert.doesNotMatch(mail(paid)[0].text, /, due /)
  assert.match(mail(visit('BO'))[0].text, /, due /)

  // One list, one yes. A person types one of them meanwhile, and one no longer fits.
  const line = (bill, reference, extra = {}) => ({ bill: bill.invoice.number, currency: 'AUD', ...said(reference), ...extra })
  const list = { payments: [line(bo, 'T-2'), line(cy, 'T-3'), line(dee, 'T-4'), line(dee, 'T-5', { currency: 'USD' }), line(dee, 'T-6', { amount: '900.00' }), line(ada, 'T-7', { amount: '20.00' })] }
  const bring = async () => structured(await call('card_payments.propose', { ...list, idempotency_key: randomUUID() }))
  const brought = await bring(), states = answer => answer.results.map(row => row.refused ?? row.state)
  assert.deepEqual(states(brought), ['waiting', 'waiting', 'waiting', 'currency_mismatch', 'exceeds_balance', 'invoice_already_settled'])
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
  assert.deepEqual([(await api('payments')).length, (await api(`invoices/${bo.invoice.id}`)).balanceCents, states(after).slice(0, 3)], [before + 4, 0, ['recorded', 'recorded', 'exceeds_balance']])
  assert.match(await h.page(`/app/invoices/${bo.invoice.id}`, owner), /did not see the card charge.*Synthetic desk said/s)
  assert.equal(mail(visit('BO')).length, 1, 'recording a payment later mails nobody')

  // The money reaching the bank is not counted again, and a named line asks.
  const bank = await read('statement.match', { content: 'Date,Description,Amount\n23/12/2026,TYRO SETTLEMENT,180.00\n23/12/2026,CARD SYNTHETIC BO,90.00' })
  assert.deepEqual(bank.lines.map(row => row.status), ['not_customer_money', 'question'])
  console.log('NEC-11 cardDeskFlow: card money an agent brings is recorded once on one yes, and the mail of a paid bill says paid passed')
}
