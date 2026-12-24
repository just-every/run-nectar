// A signed sale with four billing days, approved once, in a Brisbane company and
// a Los Angeles company. Each bill goes out on its own local day, once, for the
// approved total, or stays in view with its reason. Part of the first-customer
// journey, on its own installations.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { accessToken } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { schemaErrors } from '../../src/modules/agent-door/conformance/schema.mjs'
import { listedDoor } from '../../src/modules/agent-door/conformance/discovery.mjs'
import { pairedAgent } from './billing-summary.mjs'
import { csvRows } from './financial-reports.mjs'
import { harness } from './harness.mjs'
import { totp } from './mfa.mjs'
import { applyPolicy } from './policy-helper.mjs'
import { withdrawnPlan } from './proposal-withdraw.mjs'

async function company({ mailsBills = true, ...options }, business, tax) {
  const h = await harness(options)
  assert.equal((await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Nectar Owner' } })).status, 303)
  const owner = await h.signIn(h.vars.OWNER_EMAIL), api = (path, body, status) => h.api(path, owner, body, status)
  await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
  await api('business.configure', { payment_terms_days: 14, ...business })
  const declare = async rate => { await applyPolicy(h, owner, 'tax.declare', { ...tax, tax_rate: rate }); await api('tax.review', { revision: (await api('business')).revision }) }
  await declare(tax.tax_rate)
  const { factor, secret } = await api('mfa.totp.start', {})
  await api('mfa.totp.confirm', { factor, code: totp(secret, Date.parse(options.localTime)) })
  if (mailsBills) await applyPolicy(h, owner, 'billing.notice.configure', { kind: 'invoice_issued', sender: 'nectar', archive_email: '', confirm: 'yes', revision: (await api('billing-notices')).settings.find(row => row.kind === 'invoice_issued').revision })
  const agent = { bearer: (await api('credential.issue', { name: 'Offer agent', scopes: ['prepare'] })).key }
  const tick = async status => assert.equal((await h.raw(`/cdn-cgi/local/scheduled?time=${Date.parse(h.vars.NECTAR_LOCAL_TIME)}&cron=${encodeURIComponent('* * * * *')}`)).status, status ?? 200)
  /** Presses a button of a page: posts that form with every field it holds, and what the person typed over them. */
  const press = async (action, target, typed, path = `/app/planned-bills${target.plan ? `?plan=${target.plan}` : ''}`) => {
    const [[name, id]] = Object.entries(target)
    const found = [...(await h.page(path, owner)).matchAll(/<form method="post" action="\/app\/do\/([\w.]+)"[^>]*>(.*?)<\/form>/gs)].filter(([, door, body]) => door === action && body.includes(`name="${name}" value="${id}"`))
    assert.equal(found.length, 1, `${action} has one form for this ${name}`)
    const fields = [...found[0][2].matchAll(/<input [^>]*?name="(\w+)" value="([^"]*)"/g)].map(([, field, value]) => [field, value])
    assert.ok(Object.keys(typed).every(field => fields.some(([shown]) => shown === field)), 'The form has every field the person fills in')
    const answer = await h.raw(`/app/do/${action}`, { cookie: owner, form: new URLSearchParams({ ...Object.fromEntries(fields), ...typed }) })
    const back = new URL(answer.headers.get('location'), h.origin), { notice, ...kept } = Object.fromEntries(back.searchParams), from = new URL(path, h.origin)
    assert.deepEqual([answer.status, notice, back.pathname, kept], [303, 'Saved.', from.pathname, Object.fromEntries(from.searchParams)])
  }
  const heldMails = () => h.mails.filter(mail => mail.subject === 'An approved bill did not go out').length
  return { h, owner, api, agent, declare, tick, press, heldMails, propose: async bills => (await h.api('bills.propose', agent, { bills })).results,
    /** The schedule runs at this moment. */
    at: async (instant, status) => { await h.advanceClock(instant); await tick(status) },
    planned: async (query = '') => (await h.api(`planned-bills${query}`, agent)),
    states: async plan => Object.fromEntries((await h.api(`planned-bills?plan=${plan}`, agent)).bills.map(bill => [bill.issue_on, bill.invoice ? `${bill.status} ${bill.invoice.issue_date} due ${bill.invoice.due_date}` : bill.status])),
    issued: async () => (await api('invoices')).data.filter(row => row.status === 'issued'),
    invoiceMails: () => h.mails.filter(mail => mail.attachments?.some(file => file.filename === 'invoice.pdf')).map(mail => [mail.to].flat()[0]) }
}

async function brisbane() {
  const { h, owner, api, agent, declare, tick, heldMails, propose, at, planned, states, issued, invoiceMails } = await company({ localTime: '2026-12-10T01:00:00Z' },
    { legal_name: 'Synthetic Jacaranda Fitouts Pty Ltd', address: '1 Test St, Brisbane QLD', address_country: 'AU', address_region: 'QLD', currency: 'AUD', timezone: 'Australia/Brisbane', invoice_prefix: 'JAC' },
    { tax_country: 'AU', tax_mode: 'gst', tax_rate: '10', tax_registration: '51824753556', tax_note: 'Synthetic GST' })
  try {
    // The offer tool states today's bill in full. For later stages it gives an amount with GST in it.
    const offer = (stage, total, day, due, tax) => ({ reference: `offer-shop/1/AUD/${stage}`, source: { agreement: 'offer-shop', revision: 1, stage: stage ? `Stage ${stage}` : 'Deposit', title: 'Shop fit-out', signed_on: '2026-12-10' },
      customer: { external_id: 'synthetic-shop', name: 'Synthetic Shop', billing_email: 'accounts@shop.example' }, currency: 'AUD',
      lines: [{ description: `Shop fit-out: ${stage ? `stage ${stage}` : 'deposit'}`, amount: tax ? '2469.14' : total, taxable: true }], tax: { label: 'GST', rate: '10.00', ...(tax ? { amount: tax } : { included: true }) }, total, service_date: day, due_date: due })
    const sale = [offer(0, '2716.05', '2026-12-10', '2026-12-10', '246.91'), offer(1, '3259.26', '2027-01-01', '2027-01-15'), offer(2, '2444.44', '2027-02-01', '2027-02-15'), offer(3, '2444.44', '2027-03-01', '2027-03-15')]
    const broken = await propose([...sale.slice(0, 3), { ...sale[3], tax: { ...sale[3].tax, rate: '12' } }])
    assert.deepEqual(broken.map(row => row.refused), ['plan_not_prepared', 'plan_not_prepared', 'plan_not_prepared', 'signed_total_differs'], 'A plan never leaves an amount out')
    const unsound = await propose([...sale.slice(0, 3), { ...sale[3], tax: { label: 'GST', rate: '10', amount: '1.00' } }])
    assert.deepEqual(unsound.map(row => row.refused), ['plan_not_prepared', 'plan_not_prepared', 'plan_not_prepared', 'bill_does_not_add_up'], 'Only the wrong bill is named')
    assert.deepEqual(await api('proposals'), [])
    const made = await propose(sale), [{ plan, proposal }] = made
    assert.deepEqual(made.map(row => [row.status, row.plan, row.issue_on, row.currency, row.total_cents, row.tax_cents]), [['pending', plan, '2026-12-10', 'AUD', 271605, 24691], ['pending', plan, '2027-01-01', 'AUD', 325926, 29630], ['pending', plan, '2027-02-01', 'AUD', 244444, 22222], ['pending', plan, '2027-03-01', 'AUD', 244444, 22222]], JSON.stringify(made))
    assert.deepEqual((await propose(sale)).map(row => [row.proposal, row.replayed]), made.map(row => [row.proposal, true]), 'A lost answer is asked for again and plans nothing twice')
    assert.deepEqual((await api('proposals')).map(row => row.id), [proposal], 'One plan is one decision')
    const asked = await planned('?status=awaiting_approval')
    assert.equal(asked.needs_attention, 4)
    assert.match(asked.bills[0].next, new RegExp(`person with approval.*/app/proposals/${proposal} .*once`), 'An agent learns that a person comes next, and where')
    const review = await h.page(`/app/proposals/${proposal}`, owner)
    for (const words of ['4 bills, one approval', 'Approve all 4 bills', 'AUD', '2,716.05', '3,259.26', '2,444.44', '246.91', '296.30', 'accounts@shop.example']) assert.ok(review.includes(words), words)
    await h.api('proposal.decide', agent, { proposal, decision: 'approved' }, 403)
    await at('2026-12-10T01:01:00Z')
    assert.deepEqual([await issued(), invoiceMails()], [[], []], 'Nothing goes out before a person approves')
    await withdrawnPlan({ h, api, agent, propose }, sale)

    const approved = await api('proposal.decide', { proposal, decision: 'approved' })
    assert.deepEqual(approved.bills.map(bill => bill.status), ['issued', 'planned', 'planned', 'planned'])
    await tick()
    assert.deepEqual(invoiceMails(), ['accounts@shop.example'])
    const [copy] = h.mails.flatMap(mail => mail.attachments ?? []), printed = [...Buffer.from(copy.content, 'base64').toString('latin1').matchAll(/<([0-9a-f]+)> Tj/g)].map(([, line]) => Buffer.from(line, 'hex').toString('latin1'))
    assert.match(printed.join('\n'), /^GST \(10%\): AUD /m, 'The customer’s copy calls GST by its name, with its rate')
    const [deposit] = await issued()
    const [totals, desk] = await Promise.all([api('ageing'), h.page('/app/receivables', owner)])
    assert.equal(totals.totals.total, 271605)
    assert.match(desk, /Not included: .*3 planned bills, .*8,148\.14/s, 'Reports say what they leave out')
    const { payment } = await api('payment.record', { customer: approved.customer, amount: '2716.05', currency: 'AUD', method: 'bank_transfer', reference: 'JAC deposit', received_on: '2026-12-10' })
    await api('payment.allocate', { payment, invoice: deposit.id, amount: '2716.05' })

    // 1 January in Brisbane starts while Los Angeles and UTC still have 31 December. Bills go from 06:00.
    await at('2026-12-31T19:59:00Z')
    assert.equal((await issued()).length, 1)
    await h.advanceClock('2026-12-31T20:00:00Z')
    await Promise.all([tick(), tick(), tick()])
    await tick()
    assert.deepEqual(await states(plan), { '2026-12-10': 'issued 2026-12-10 due 2026-12-10', '2027-01-01': 'issued 2027-01-01 due 2027-01-15', '2027-02-01': 'planned', '2027-03-01': 'planned' })
    assert.deepEqual([(await issued()).length, invoiceMails().length], [2, 2])

    // Another tax rate would give another total, so the bill waits. Putting the rate right sends it.
    await declare('12')
    assert.equal(heldMails(), 0)
    await at('2027-01-31T20:00:00Z')
    await at('2027-02-01T20:00:00Z')
    const held = (await planned(`?plan=${plan}`)).bills[0]
    assert.deepEqual([held.status, held.held.reason, held.held.detail.approved.total_cents, held.invoice, (await issued()).length], ['held', 'approved_total_differs', 244444, null, 2])
    assert.equal(heldMails(), 1, 'Whoever approved it hears of a held bill once, without having chosen so')
    assert.match(await h.page('/app', owner), /1 approved bill did not go out on its day/)
    const door = await pairedAgent(h, owner)
    await listedDoor(door)
    const daily = await door.tool('nectar.bills.planned', { status: 'held' }, { token: await accessToken(door, { scope: 'read.planned_bills' }) })
    assert.equal(errorCode(daily), null, JSON.stringify(daily.result ?? daily.body))
    assert.deepEqual(schemaErrors(door.listed.get('nectar.bills.planned').outputSchema, daily.result.structuredContent), [])
    assert.deepEqual(daily.result.structuredContent.bills.map(bill => [bill.reference, bill.reason, !!bill.next]), [['offer-shop/1/AUD/2', 'approved_total_differs', true]])
    const out = await door.tool('nectar.bills.planned', { status: 'issued' }, { token: await accessToken(door, { scope: 'read.planned_bills' }) })
    assert.deepEqual(out.result.structuredContent.bills.map(bill => [bill.invoiceId, bill.invoice]).sort(), (await issued()).map(row => [row.id, row.number]).sort(), 'An agent has the ID that mails an issued bill')
    const billed = (await h.api('billed?reference=offer-shop/1/AUD/2', agent)).billed[0]
    assert.deepEqual([billed.status, billed.planned_for, billed.held, billed.invoice], ['approved', '2027-02-01', 'approved_total_differs', null])
    await declare('10')
    await at('2027-02-02T20:00:00Z')
    assert.equal((await states(plan))['2027-02-01'], 'issued 2027-02-03 due 2027-02-15', 'A late bill carries the day it really went out')

    // The sale ends. What is not issued stops; what is issued stays.
    await h.api('planned_bill.cancel', agent, { plan, reason: 'Sale ended' }, 403)
    const cancelled = await api('planned_bill.cancel', { plan, reason: 'Sale ended' })
    assert.deepEqual(cancelled.cancelled, [made[3].proposal])
    await at('2027-02-28T20:00:00Z')
    assert.deepEqual([(await states(plan))['2027-03-01'], (await issued()).length], ['cancelled', 3])
    const again = await propose([sale[3]])
    assert.deepEqual([again[0].status, !!again[0].next], ['cancelled', true])
    assert.equal((await api('ageing')).totals.total, 325926 + 244444)
    assert.doesNotMatch(await h.page('/app/receivables', owner), /Not included/)

    // Ten cents carry one cent of tax at either rate. The rate printed beside it was approved too. Each bill keeps its own words about tax.
    const small = (part, note) => ({ ...offer(part, '0.11', '2027-04-01', '2027-04-15'), reference: `hook/${part}`, source: { agreement: 'hook', revision: 1, stage: `Part ${part}` }, tax_note: note })
    const [hook] = await propose([small(0, 'GST as signed'), small(1, 'Second words about GST')])
    for (const path of [`/app/proposals/${hook.proposal}`, '/app/proposals/waiting']) assert.match(await h.page(path, owner), /AU, 10\.00%.*GST as signed.*Second words about GST/s)
    await api('proposal.decide', { proposal: hook.proposal, decision: 'approved' })
    await declare('12')
    await at('2027-03-31T20:00:00Z')
    const other = (await planned(`?plan=${hook.plan}`)).bills
    assert.deepEqual(other.map(bill => [bill.status, bill.held.reason, bill.held.detail.approved.tax_rate, bill.held.detail.now.tax_rate]), [['held', 'approved_total_differs', 10, 12], ['held', 'approved_total_differs', 10, 12]])
    assert.match(await h.page('/app/planned-bills', owner), /0\.11 with 10% tax.*0\.11 with 12% tax/s)
  } finally { await h.close() }
}

async function losAngeles() {
  const { h, owner, api, agent, tick, press, heldMails, propose, at, planned, states, issued, invoiceMails } = await company({ localTime: '2026-12-10T18:00:00Z' },
    { legal_name: 'Synthetic Palisade Studio LLC', address: '2 Test Ave, Los Angeles, CA', address_country: 'US', address_region: 'CA', currency: 'USD', timezone: 'America/Los_Angeles', invoice_prefix: 'PAL' },
    { tax_country: 'US', tax_jurisdiction: 'CA', tax_mode: 'flat_rate', tax_rate: '9.5', tax_note: 'Synthetic rate' })
  try {
    const customer = (await api('customer.create', { external_id: 'synthetic-clinic', name: 'Synthetic Clinic', billing_email: 'old@clinic.example' })).id
    const bill = (part, amount, day, due) => ({ reference: `clinic-site/${part}`, customer: 'synthetic-clinic', lines: [{ description: `Website, part ${part}`, amount, taxable: false }], service_date: day, due_date: due })
    const made = await propose([bill(0, '3000.00', '2026-12-10', '2026-12-24'), bill(1, '3600.00', '2027-01-01', '2027-01-15'), bill(2, '2700.00', '2027-02-01', '2027-02-15'), bill(3, '2700.00', '2027-03-01', '2027-03-15')]), [{ plan, proposal }] = made
    assert.deepEqual(made.map(row => [row.status, row.total_cents]), [['pending', 300000], ['pending', 360000], ['pending', 270000], ['pending', 270000]], JSON.stringify(made))
    // This owner switched the email for held bills off. Approval leaves it off and says so.
    await api('notification.preferences', { mentions: true })
    assert.match(await h.page(`/app/proposals/${proposal}`, owner), /Your email for bills that did not go out is off/)
    // The page that answers many shows the plan as one line with every bill, and one yes there covers them all.
    const sheet = await h.page('/app/proposals/waiting', owner), line = sheet.match(new RegExp(`<tr>(?:(?!</tr>).)*value="${proposal}"(?:(?!</tr>).)*</tr>`, 's'))[0]
    for (const words of ['Dec 10, 2026', 'Jan 1, 2027', 'Mar 1, 2027', '$12,000.00', '4 bills, one yes', 'No payment said']) assert.ok(line.includes(words), words)
    assert.ok(made.slice(1).every(row => !sheet.includes(row.proposal)), 'One plan is one line')
    assert.ok(sheet.includes('each goes out once on the day shown') && !sheet.includes('issues that bill today'), 'A page of plans alone does not say that a yes issues a bill today')
    const decided = async seen => (await api('proposals.decide', { proposal: [proposal], line: [''], seen: [seen], answer: ['yes'], why: [''] })).results[0]
    const seen = line.match(/name="seen" value="(\w+)"/)[1]
    assert.equal((await decided('0')).state, 'changed')
    const pressed = await Promise.all([decided(seen), decided(seen)])
    assert.deepEqual(pressed.map(row => row.state), ['planned', 'planned'])
    const answer = await decided(seen)
    assert.deepEqual([answer.state, answer.bills.map(row => [row.status, row.total_cents])], ['planned', [['issued', 300000], ['planned', 360000], ['planned', 270000], ['planned', 270000]]])
    assert.match(await h.page('/app/proposals/waiting', owner), /1 issued, 3 planned for later/)
    await tick()

    // Nothing ran on 1 and 2 January. The next run bills once, dated the day it went out.
    await at('2027-01-01T13:59:00Z')
    assert.equal((await issued()).length, 1, '05:59 on 1 January in Los Angeles')
    await h.advanceClock('2027-01-03T16:00:00Z')
    assert.equal((await planned()).needs_attention, 1, 'A bill past its day is in view before the schedule runs again')
    // The mail service refuses this one. The invoice stands, and stays in view until it is sent or paid.
    h.mailResponses.push({ to: 'old@clinic.example', status: 422, body: { name: 'validation_error', message: 'Synthetic refusal' } })
    await tick()
    await tick()
    const unsent = (await planned()).bills.filter(row => row.needs_attention)
    assert.deepEqual(unsent.map(row => [row.reference, row.status, row.invoice.delivery.status, !!row.next]), [['clinic-site/1', 'issued', 'refused', true]])
    assert.match(await h.page('/app', owner), /1 planned bill was issued, but the email did not go through/)
    assert.deepEqual(await states(plan), { '2026-12-10': 'issued 2026-12-10 due 2026-12-24', '2027-01-01': 'issued 2027-01-03 due 2027-01-15', '2027-02-01': 'planned', '2027-03-01': 'planned' })

    // A corrected address stops nothing. A run that breaks off halfway is finished by the next one.
    const { revision } = await api(`customers/${customer}`)
    await api('customer.update', { customer, revision, name: 'Synthetic Clinic Inc', billing_email: 'new@clinic.example', address: '3 Test Blvd, Los Angeles, CA' })
    const approvedPage = (await h.page(`/app/proposals/${proposal}`, owner)).replaceAll('<wbr>', ''), addressed = reference => approvedPage.split('<tr').find(row => row.includes(reference) && row.includes('@clinic.example'))?.match(/\w+@clinic\.example/)[0]
    assert.deepEqual(['clinic-site/1', 'clinic-site/2', 'clinic-site/3'].map(addressed), ['old@clinic.example', 'new@clinic.example', 'new@clinic.example'], 'An approved plan names the address each bill still to go out will use')
    assert.match(approvedPage, /billed at new@clinic\.example/)
    assert.equal((await h.page(`/app/planned-bills?plan=${plan}`, owner)).replaceAll('<wbr>', '').match(/<span class="sub">new@clinic\.example<\/span>/g).length, 2, 'Planned bills names the address of each bill still to go out')
    assert.equal((await h.page('/app/planned-bills', owner)).split(`<a href="/app/planned-bills?plan=${plan}">All remaining bills of this plan</a>`).length - 1, 2, 'The page of all planned bills leads to the rest of a plan')
    // These bills belong to no subscription. A company that leaves finds what is still to come with its customer.
    const leaving = csvRows(await h.page('/app/exports/customers.csv', owner)).find(row => row.customer_id === customer)
    assert.deepEqual(JSON.parse(leaving.planned_bills_json).map(row => [row.reference, row.status, row.issue_on, row.due_on, row.currency, row.total, row.lines[0].description]), [
      ['clinic-site/2', 'planned', '2027-02-01', '2027-02-15', 'USD', '2700.00', 'Website, part 2'], ['clinic-site/3', 'planned', '2027-03-01', '2027-03-15', 'USD', '2700.00', 'Website, part 3']])
    await h.rejectAudit('invoice.issue')
    try { await at('2027-02-01T14:00:00Z', 500) } finally { await h.rejectAudit() }
    assert.deepEqual([(await issued()).length, (await states(plan))['2027-02-01']], [2, 'planned'])
    await tick(); await tick()
    assert.deepEqual([(await issued()).length, (await states(plan))['2027-02-01'], invoiceMails()], [3, 'issued 2027-02-01 due 2027-02-15', ['old@clinic.example', 'old@clinic.example', 'new@clinic.example']])

    // A person moves the last bill a month. It then waits for the customer's purchase order number, and goes when that is recorded.
    assert.deepEqual((await api('planned_bill.move', { proposal: made[3].proposal, issue_on: '2027-04-01' })).moved, [{ proposal: made[3].proposal, from: '2027-03-01', issue_on: '2027-04-01', due_on: '2027-04-15' }])
    await at('2027-03-02T16:00:00Z')
    assert.equal((await issued()).length, 3)
    const purchaseOrder = async settings => { const c = await api(`customers/${customer}`); await api('customer.update', { customer, revision: c.revision, name: c.name, billing_email: c.billing_email, address: c.address, invoice_settings: settings }) }
    await purchaseOrder({ poRequired: true })
    await at('2027-04-01T14:00:00Z')
    const { needs_attention, bills: [held] } = await planned('?status=held')
    assert.deepEqual([needs_attention, held.held.reason, held.held.detail[0].code], [1, 'invoice_blocked', 'po_required'])
    assert.match(await h.page('/app/planned-bills', owner), /A purchase order number is required/, 'The page names the missing fact')
    assert.equal(heldMails(), 0)
    // The page moves a held bill too. Today is a day it can still go.
    await press('planned_bill.move', { proposal: held.proposal }, { issue_on: '2027-04-01' })
    assert.equal((await states(plan))['2027-04-01'], 'planned')
    await purchaseOrder({ poRequired: true, poNumber: 'PO-77' })
    await tick()
    assert.deepEqual([(await states(plan))['2027-04-01'], (await issued()).map(row => row.total_cents).sort()], ['issued 2027-04-01 due 2027-04-15', [270000, 270000, 300000, 360000]])
    await api('planned_bill.cancel', { proposal: made[3].proposal, reason: 'Too late' }, 409)
    assert.equal((await h.api('billed', agent)).billed.length, 4)

    // Cancelled after a run broke off, sent again and approved while the schedule runs: still one invoice, for its own customer.
    const later = bill(4, '500.00', '2027-05-01', '2027-05-15'), other = { ...bill(5, '80.00', '2027-05-01', '2027-05-15'), customer: undefined, new_customer: { external_id: 'synthetic-dentist', name: 'Synthetic Dentist', billing_email: 'pay@dentist.example' } }
    const pair = await propose([later, other])
    assert.deepEqual(pair.map(row => [row.customer.external_id, row.plan]), [['synthetic-clinic', pair[0].proposal], ['synthetic-dentist', pair[1].proposal]], 'Two customers are two plans')
    await api('proposal.decide', { proposal: pair[0].proposal, decision: 'approved' })
    await h.rejectAudit('invoice.issue')
    try { await at('2027-05-01T14:00:00Z', 500) } finally { await h.rejectAudit() }
    await press('planned_bill.cancel', { proposal: pair[0].proposal }, { reason: 'Wrong scope' })
    const [again] = await propose([{ ...later, replaces: pair[0].proposal }])
    assert.equal(again.status, 'pending', JSON.stringify(again))
    await Promise.all([api('proposal.decide', { proposal: again.proposal, decision: 'approved' }), tick(), tick(), tick()])
    await tick()
    assert.deepEqual((await issued()).filter(row => row.total_cents === 50000).length, 1)
    assert.deepEqual((await h.api('billed?reference=clinic-site/4', agent)).billed.map(row => [row.status, row.balance_cents, row.proposal]), [['issued', 50000, again.proposal]])
  } finally { await h.close() }
}

/** An agent at the door with prepare.bills, a sale in another currency with nothing due today, and what it is told at each step. */
async function doorSale() {
  const { h, owner, api, agent, press, propose } = await company({ localTime: '2026-12-22T14:20:00Z', mailsBills: false },
    { legal_name: 'Synthetic Wattle Signs Pty Ltd', address: '1 Test St, Brisbane QLD', address_country: 'AU', address_region: 'QLD', currency: 'AUD', timezone: 'Australia/Brisbane', invoice_prefix: 'INV' },
    { tax_country: 'AU', tax_mode: 'gst', tax_rate: '10', tax_registration: '51824753556', tax_note: 'Synthetic GST' })
  try {
    const save = async remitTo => api('business.configure', { ...await api('business'), invoice_branding: { remitTo } })
    const door = await pairedAgent(h, owner)
    const call = async (tool, args = {}) => door.tool(`nectar.${tool}`, args, { token: await accessToken(door, { scope: door.resourceScopes.join(' ') }) })
    const answer = async (tool, args) => { const made = await call(tool, args); assert.equal(errorCode(made), null, JSON.stringify(made.result ?? made.body)); return made.result.structuredContent }
    const part = (n, day, total) => ({ reference: `OFFER-7/1/${n}`, service_date: day, lines: [{ description: `Sign: part ${n}`, amount: total, taxable: false }], total, due_date: day })
    const sale = { ...part(0, '2027-01-01', '1000.00'), source: { agreement: 'OFFER-7', revision: 1 }, customer: { external_id: 'crm-7', name: 'Synthetic Birch', billing_email: 'ap@birch.example' }, currency: 'USD',
      later: [part(1, '2027-02-01', '200.00'), part(2, '2027-03-01', '300.00')] }
    const send = () => answer('bills.propose', { ...sale, idempotency_key: randomUUID() })

    await save('Pay into account A')
    const made = await send()
    const page = await h.page(`/app/proposals/${made.proposal}`, owner)
    assert.match(page, /USD 1,000\.00.*Pay into account A/s); assert.doesNotMatch(page, /\$1,000\.00/)
    // Each bill prints the details of its own day, so changing them asks nobody to prepare or approve again.
    await save('Pay into account B')
    const both = await Promise.all([0, 1].map(() => h.raw('/api/nectar/proposal.decide', { cookie: owner, body: { proposal: made.proposal, decision: 'approved' } })))
    assert.deepEqual(both.map(row => row.status).toSorted(), [200, 409], 'two answers at one moment decide once')
    assert.deepEqual((await answer('setup.status')).next.map(row => row.step), ['await_planned_bill'])
    const [{ id: customer }] = await api('customers')
    assert.match((await answer('customer.card', { customer })).next, /never bill those amounts again/)

    await save('')
    await api('planned_bill.move', { proposal: made.proposal, issue_on: '2027-01-05' })
    const moved = await send()
    assert.deepEqual([moved.issue_on, moved.due_date, moved.planned], ['2027-01-05', '2027-01-05', 'planned'])
    assert.doesNotMatch(`${moved.payment_note} ${moved.next}`, /before anyone approves|can be approved/)
    assert.match((await answer('bills.planned', {})).paymentNote, /do not say how to pay/)
    // Every bill of the plan, by the page's own forms.
    await press('planned_bill.move', { plan: made.proposal }, { issue_on: '2027-01-06' })
    assert.deepEqual([await send()].flatMap(sent => [sent, ...sent.later]).map(row => row.issue_on), ['2027-01-06', '2027-02-02', '2027-03-02'])
    await press('planned_bill.cancel', { plan: made.proposal }, { reason: 'Sale ended' })
    assert.match((await send()).next, /cancelled/)
    // The agreement changes while a bill of its first signing is still to go out. The agent and the approver are told, and the approver stops it there.
    const signing = (revision, total, extra) => ({ ...part(0, '2027-03-20', total), reference: `OFFER-9/${revision}/0`, source: { agreement: 'OFFER-9', revision, ...extra }, customer: sale.customer, currency: 'USD', idempotency_key: randomUUID() })
    const first = await answer('bills.propose', signing(1, '300.00'))
    await api('proposal.decide', { proposal: first.proposal, decision: 'approved' })
    const refused = await call('bills.propose', signing(2, '180.00')), refusal = JSON.stringify(refused.result ?? refused.body)
    assert.equal(errorCode(refused), 'other_revision_billed')
    for (const words of ['2027-03-20', '30000', 'still goes out by itself']) assert.ok(refusal.includes(words), words)
    // The memo saved for this customer prints on the bill, so the approver reads it before a yes.
    const birch = await api(`customers/${(await api('customers')).find(row => row.external_id === 'crm-7').id}`)
    await api('customer.update', { customer: birch.id, revision: birch.revision, name: birch.name, billing_email: birch.billing_email, invoice_edit: 'yes', invoice_memo: 'Synthetic thanks, Wattle' })
    const second = await answer('bills.propose', signing(2, '180.00', { also_billed: ['OFFER-9/1/0'] })), its = `/app/proposals/${second.proposal}`
    assert.match(await h.page(its, owner), /prints the customer’s invoice memo.*Synthetic thanks, Wattle/s)
    assert.deepEqual(second.still_planned.map(row => [row.proposal, row.status, row.issue_on, row.total_cents]), [[first.proposal, 'planned', '2027-03-20', 30000]])
    assert.match(second.next, /^Tell the company what still_planned_note/)
    assert.match(await h.page(its, owner), /Still going out for the same agreement.*Mar 20, 2027.*USD 300\.00/s)
    await press('planned_bill.cancel', { proposal: first.proposal }, {}, its)
    assert.doesNotMatch(await h.page(its, owner), /Still going out|Check before approving/)
    await api('proposal.decide', { proposal: second.proposal, decision: 'approved' })
    assert.deepEqual((await answer('bills.planned', {})).bills.filter(row => row.reference.startsWith('OFFER-9/')).map(row => [row.reference, row.status]).sort(), [['OFFER-9/1/0', 'cancelled'], ['OFFER-9/2/0', 'planned']])
    // Issuing breaks off, and a person cancels that bill. The card money said with it went nowhere, and both readers are told.
    const desk = { ...sale, ...part(0, '2026-12-23', '70.00'), reference: 'OFFER-10/1/0', source: { agreement: 'OFFER-10', revision: 1 }, later: [{ ...part(1, '2027-04-01', '30.00'), reference: 'OFFER-10/1/1' }],
      card_payment: { amount: '70.00', received_on: '2026-12-22', reference: 'T-1', told: 'Paid at the desk', told_by: 'Synthetic desk' } }
    const taken = await answer('bills.propose', { ...desk, idempotency_key: randomUUID() })
    await h.rejectAudit('invoice.issue')
    try { await h.raw('/api/nectar/proposal.decide', { cookie: owner, body: { proposal: taken.proposal, decision: 'approved' } }) } finally { await h.rejectAudit() }
    await api('planned_bill.cancel', { proposal: taken.proposal, reason: 'Sale ended' })
    const { card_payment: lost } = await answer('bills.propose', { ...desk, idempotency_key: randomUUID() })
    assert.deepEqual([taken.card_payment.state, lost.state, lost.refused, (await api('payments')).length], ['waiting', 'not_recorded', 'bill_cancelled', 0])
    assert.match(await h.page(`/app/proposals/${taken.proposal}`, owner), /cancelled before it was issued, so this payment was not recorded/)
    // A plan that stops on one bill says that only nothing new was made.
    const bare = (n, extra) => ({ reference: `OFFER-8/1/${n}`, customer: 'crm-7', lines: [{ description: 'Extra', amount: '10.00', taxable: false }], service_date: '2027-04-01', due_date: '2027-04-01', ...extra })
    const [kept] = await propose([bare(0)])
    const [same, , broken] = await propose([bare(0), bare(1), bare(2, { due_date: '2027-03-01' })])
    assert.deepEqual([same.proposal, broken.refused], [kept.proposal, 'due_date_before_service_date'], JSON.stringify([same, broken]))
    // The bill due now goes out at approval, but Nectar mails none by itself here. The read says so, with the ID that sends it.
    const now = await answer('bills.propose', { ...sale, ...part(0, '2026-12-23', '90.00'), reference: 'OFFER-11/1/0', source: { agreement: 'OFFER-11', revision: 1 }, later: [{ ...part(1, '2027-04-01', '30.00'), reference: 'OFFER-11/1/1' }], idempotency_key: randomUUID() })
    await api('proposal.decide', { proposal: now.proposal, decision: 'approved' })
    const [out, still] = (await answer('bills.planned', {})).bills.filter(row => row.reference.startsWith('OFFER-11/')).sort((a, b) => a.reference.localeCompare(b.reference))
    assert.deepEqual([out.status, out.balanceCents, out.delivery, /nectar\.invoice\.send/.test(out.next), still.status, still.next], ['issued', 9000, 'not_emailed', true, 'planned', null])
    assert.equal((await api(`invoices/${out.invoiceId}`)).number, out.invoice)
  } finally { await h.close() }
}

export async function plannedBillsFlow() {
  const failures = (await Promise.allSettled([brisbane(), losAngeles(), doorSale()])).flatMap(result => result.status === 'rejected' ? [result.reason] : [])
  if (failures.length) throw new AggregateError(failures, 'Planned bills')
  console.log('NEC-14 planned bills: one approval, four local billing days, missed and broken runs, holds, a move and a cancelled sale passed')
}
