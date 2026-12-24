// INV-002 uses the real Worker, D1, sign-in, invoice forms and scheduler.
// The harness substitutes only the Resend transport and its signed callbacks.
import assert from 'node:assert/strict'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { accessToken } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { schemaErrors } from '../../src/modules/agent-door/conformance/schema.mjs'
import { pairedAgent } from './billing-summary.mjs'
import { totp } from './mfa.mjs'

const instant = '2026-10-15T18:00:00Z'
const timestamp = Date.parse(instant)
const signingKey = randomBytes(32)
const archive = 'archive@invoice.example'
const recipient = 'primary@invoice.example'
// The Business relay at the network edge: one recipient, no copies or attachments, a coded refusal.
const relayed = [], relayAnswers = new Map()
async function relayFetch(request) {
  if (!request.url.endsWith('/send')) return new Response(null, { status: 201 })
  const body = await request.json()
  assert.deepEqual(Object.keys(body).sort(), [...(body.to === archive ? [] : ['kind']), 'html', 'subject', 'text', 'to'].sort(), 'A bill says what it is; the company’s own archive copy says nothing')
  assert.deepEqual([typeof body.to, body.kind], ['string', body.to === archive ? undefined : 'transactional'])
  relayed.push(body)
  const answer = relayAnswers.get(body.to)
  relayAnswers.delete(body.to)
  await answer?.first?.()
  return answer ? Response.json(answer.body, { status: answer.status, headers: answer.headers })
    : Response.json({ messageId: `<relay-${relayed.length}@mail.relay.example>` }, { status: 202 })
}
export const harnessOptions = () => ({
  localTime: instant, relayFetch,
  settings: { MAIL_RESEND_WEBHOOK_SECRET: `whsec_${signingKey.toString('base64')}` },
})

export async function issueDeliveryInvoice(h, owner, customer, description) {
  const api = (path, body) => h.api(path, owner, body)
  const date = instant.slice(0, 10)
  const { charge } = await api('charge.add', { customer, amount: '1234.56', description, effective_date: date, taxable: false })
  const { id } = await api('invoice.manual', { customer, charges: [charge], service_date: date })
  await api('invoice.approve', { invoice: id, acknowledge: true })
  await api('invoice.finalise', { invoice: id })
  return api(`invoices/${id}`)
}

export async function invoiceDeliveryFlow(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  const factor = await api('mfa.totp.start', {})
  await api('mfa.totp.confirm', { factor: factor.factor, code: totp(factor.secret, timestamp) })
  const access = async (role) => {
    const email = `${role}@invoice.example`
    await api('access.give', { email, name: role, role })
    return h.signIn(email, { requested: true })
  }
  const finance = await access('finance'), support = await access('support')
  const customer = async (name, billing_email, language = 'en') => (await api('customer.create', { external_id: name.toLowerCase().replaceAll(' ', '-'), name, billing_email, language })).id
  const issue = (customer, description) => issueDeliveryInvoice(h, owner, customer, description)
  const tick = async (time = timestamp) => {
    const response = await h.raw(`/cdn-cgi/local/scheduled?time=${time}&cron=${encodeURIComponent('* * * * *')}`)
    assert.equal(response.status, 200, response.ok ? undefined : JSON.stringify((await api('job-runs')).runs.flatMap(run => run.jobs.filter(job => job.status === 'failed'))))
  }
  const invoiceMails = () => h.mails.filter(mail => mail.attachments?.some(file => file.filename === 'invoice.pdf'))
  const original = await customer('Cedar Primary', recipient, 'es-US')
  const other = await customer('Cedar Other', 'other@invoice.example')
  const entity = await api('entity.create', {
    revision: (await api('business')).revision, legal_name: 'Cedar Billing Subsidiary', address: '1 Cedar Way, CA, US',
    ein: '12-3456789', invoice_prefix: 'SUB', invoice_number_width: 4, payment_terms_days: 30,
    processor_account_ref: 'synthetic-subsidiary', ledger_company_ref: 'synthetic-subsidiary-ledger', tax_registration: 'synthetic-subsidiary-tax',
  })
  await api('customer.entity', { revision: (await api('business')).revision, customer: original, entity: entity.id, confirm: true })
  const held = await customer('Cedar Promise', 'held@invoice.example')
  await api('contact.add', { customer: original, name: 'Billing team', email: 'billing@invoice.example', role: 'billing' })
  await api('contact.add', { customer: original, name: 'Accounts copy', email: 'copy@invoice.example', role: 'billing_cc' })
  await api('contact.add', { customer: original, name: 'Account manager', email: 'sales@invoice.example', role: 'sales' })
  await api('contact.add', { customer: other, name: 'Other copy', email: 'other-copy@invoice.example', role: 'billing_cc' })
  const off = await issue(original, 'Issued while delivery was off')
  // A bill that was never emailed still reaches its customer: a person downloads it and sends it.
  assert.match(await h.page(`/app/invoices/${off.id}`, owner), new RegExp(`href="/app/invoices/${off.id}\\.pdf"`))
  for (const path of [`/app/invoices/${off.id}.pdf`, `/api/nectar/invoices/${off.id}/pdf`]) {
    const file = await h.raw(path, { cookie: owner }), text = Buffer.from(await file.arrayBuffer()).toString('latin1')
    assert.deepEqual([file.status, file.headers.get('content-type'), file.headers.get('content-disposition')], [200, 'application/pdf', `attachment; filename="${off.number}.pdf"`])
    assert.ok(text.startsWith('%PDF') && text.includes(Buffer.from(off.number).toString('hex')))
  }
  assert.equal((await h.raw(`/app/invoices/${off.id}.pdf`, { headers: { accept: 'application/json' } })).headers.get('content-type')?.includes('pdf') ?? false, false, 'No one signed out can download it')
  await tick()
  assert.deepEqual(invoiceMails(), [])
  assert.deepEqual(off.emailDeliveries, [])

  const settings = (await api('billing-notices')).settings.find(row => row.kind === 'invoice_issued')
  assert.equal(settings.sender, 'off')
  assert.match(await h.page('/app/billing', owner), /Archive BCC/)
  const enable = { kind: 'invoice_issued', sender: 'nectar', archive_email: archive, revision: settings.revision, confirm: 'yes' }
  await h.api('billing.notice.configure', finance, enable, 403)
  const proposal = await api('billing.notice.configure', enable)
  assert.equal(proposal.status, 'pending')
  assert.equal((await api('billing-notices')).settings.find(row => row.kind === 'invoice_issued').sender, 'off')
  const decision = { request: proposal.request, decision: 'approved' }
  await api('policy.decide', { ...decision, confirm_single: true }, 409)
  await h.api('policy.decide', support, decision, 403)
  assert.match(await h.page('/app/settings', finance), /Archive BCC archive@invoice.example/)
  const saved = await h.submit('policy.decide', finance, decision, '/app/settings#policy-changes')
  assert.equal(saved.searchParams.get('notice'), 'Saved.', saved.searchParams.get('error') ?? saved.pathname)
  const issued = await issue(original, 'Servicios de octubre')
  const unconfirmed = await issue(other, 'Separate customer service')
  const heldInvoice = await issue(held, 'Service on hold')
  await api('cadence.promise', { invoice: heldInvoice.id, pay_date: '2026-10-20', note: 'Customer promised payment' })
  assert.equal(issued.emailDeliveries[0].status, 'pending')
  assert.deepEqual(invoiceMails(), [], 'Issuance saves the job before it makes any provider call')

  h.mailResponses.push({ to: 'other@invoice.example', status: 200, body: {} })
  await Promise.all([tick(), tick()])
  await tick()
  assert.equal(invoiceMails().length, 2, 'Concurrent and repeated ticks submit each eligible invoice once')
  assert.deepEqual((await api(`invoices/${off.id}`)).emailDeliveries, [], 'Enabling delivery never backfills prior issues')
  const [onHold] = (await api(`invoices/${heldInvoice.id}`)).emailDeliveries
  const afterHold = '2026-10-21T07:00:00Z'
  assert.equal(onHold.status, 'pending')
  assert.equal(onHold.next_attempt_at, Date.parse(afterHold))
  const [first] = (await api(`invoices/${issued.id}`)).emailDeliveries
  assert.equal((await h.api(`invoices/${issued.id}`, support)).emailDeliveries, undefined)
  const [uncertain] = (await api(`invoices/${unconfirmed.id}`)).emailDeliveries
  assert.equal(first.status, 'accepted')
  assert.equal(uncertain.status, 'uncertain')
  const failedBill = (await h.page('/app', owner)).split('<a ').find(link => link.includes(`href="/app/invoices/${unconfirmed.id}#invoice-email"`))
  assert.ok(failedBill?.split('</a>')[0].includes(unconfirmed.number), 'Home links the uncertain invoice number to its delivery status')
  await h.api('invoice.delivery.prepare', finance, { invoice: unconfirmed.id, recipient: 'unknown-corrected@invoice.example' }, 409)
  const mail = invoiceMails().find(mail => mail.to.includes(recipient))
  assert.deepEqual(mail.to, ['primary@invoice.example', 'billing@invoice.example'])
  assert.deepEqual(mail.cc, ['copy@invoice.example'])
  assert.deepEqual(mail.bcc, [archive])
  assert.match(mail.subject, new RegExp(issued.number))
  assert.match(mail.subject, /Cedar Billing Subsidiary/)
  assert.doesNotMatch(mail.subject, /Cedar Software Inc/)
  assert.match(mail.html, /lang="es-US"/)
  assert.match(mail.text, /USD 1,234\.56.*14 de noviembre de 2026/)
  assert.equal(mail.attachments.length, 1)
  assert.equal(mail.attachments[0].content_type, 'application/pdf')
  const attachment = Buffer.from(mail.attachments[0].content, 'base64')
  assert.equal(attachment.subarray(0, 8).toString(), '%PDF-1.4')
  const link = new URL(mail.html.match(/href="([^"]+)"/)[1])
  const relative = url => url.pathname + url.search
  const document = await h.page(relative(link))
  assert.match(document, /lang="es-US"/)
  assert.doesNotMatch(document, /Separate customer service/)
  assert.match(document, /Servicios de octubre/)
  assert.match(document, /Cedar Billing Subsidiary/)
  assert.doesNotMatch(document, /Cedar Software Inc/)
  assert.match(attachment.toString(), new RegExp(Buffer.from('Cedar Billing Subsidiary').toString('hex')))
  assert.match(document, /USD 1,234\.56/)
  const pdf = new URL(link)
  pdf.searchParams.set('format', 'pdf')
  assert.deepEqual(Buffer.from(await (await h.raw(relative(pdf))).arrayBuffer()), attachment, 'Email and signed-out download use the same customer PDF')
  const foreign = new URL(link)
  foreign.pathname = `/invoice-delivery/${uncertain.id}`
  assert.equal((await h.raw(relative(foreign))).status, 404)
  assert.equal((await h.raw(link.pathname)).status, 404)
  await h.assertStorageExcludes([link.searchParams.get('key')])

  async function event(type, to = recipient, { ref = first.provider_ref, valid = true } = {}) {
    const body = { type, created_at: instant, data: { email_id: ref, to: [to] } }
    const id = `msg_${randomUUID()}`, seconds = String(timestamp / 1000)
    const signature = createHmac('sha256', valid ? signingKey : randomBytes(32)).update(`${id}.${seconds}.${JSON.stringify(body)}`).digest('base64')
    return (await h.raw('/api/nectar/mail/resend-events', { body, headers: {
      'svix-id': id, 'svix-timestamp': seconds, 'svix-signature': `v1,${signature}`,
    } })).status
  }
  assert.equal(await event('email.bounced', recipient, { valid: false }), 401)
  assert.equal(await event('email.bounced', 'other@invoice.example'), 204)
  assert.equal((await api('tasks')).length, 0)
  assert.equal(await event('email.delivered'), 204)
  assert.equal(await event('email.opened'), 204)
  assert.deepEqual(await Promise.all([event('email.bounced'), event('email.bounced')]), [204, 204])
  await tick()
  const [bounced] = (await api(`invoices/${issued.id}`)).emailDeliveries
  assert.deepEqual([bounced.delivered_at, bounced.opened_at, bounced.bounced_at], [timestamp, timestamp, timestamp])
  assert.equal((await h.raw(relative(link))).status, 404, 'A bounced link is revoked')
  const tasks = async () => (await api('tasks')).filter(task => task.invoice_id === issued.id)
  assert.equal((await tasks()).length, 1)
  assert.equal((await tasks())[0].status, 'open')
  assert.match(await h.page('/app/receivables', finance), /Fix bounced invoice billing contact/)

  const back = `/app/invoices/${issued.id}`, correct = 'corrected@invoice.example'
  const request = { invoice: issued.id, recipient: correct }
  await h.api('invoice.delivery.prepare', undefined, request, 401)
  await h.api('invoice.delivery.prepare', support, request, 403)
  await h.api('invoice.delivery.prepare', finance, { ...request, recipient }, 409)
  const reviewed = await h.submit('invoice.delivery.prepare', finance, request, back)
  assert.equal(reviewed.searchParams.get('notice'), 'Saved.')
  const [, resend] = (await api(`invoices/${issued.id}`)).emailDeliveries
  assert.match(await h.page(back, finance), /Approve and send/)
  assert.equal(resend.status, 'prepared')
  assert.equal(invoiceMails().length, 2)
  const approval = { notice: resend.id, basis_hash: resend.basis_hash, confirm: 'yes' }
  await h.api('invoice.delivery.approve', finance, { ...approval, basis_hash: 'wrong' }, 409)
  await h.api('invoice.delivery.approve', support, approval, 403)
  const source = await api(`customers/${original}`)
  await api('customer.update', { customer: original, revision: source.revision, name: source.name, billing_email: correct, language: source.language })
  assert.equal((await h.api('invoice.delivery.approve', finance, approval, 409)).error, 'invoice_delivery_source_changed')
  const refreshed = await h.api('invoice.delivery.prepare', finance, request)
  assert.equal(refreshed.id, resend.id)
  assert.notEqual(refreshed.basis, resend.basis_hash)
  await h.api('invoice.delivery.approve', finance, approval, 409)
  const freshApproval = { ...approval, basis_hash: refreshed.basis }
  assert.equal((await h.submit('invoice.delivery.approve', finance, freshApproval, back)).searchParams.get('notice'), 'Saved.')
  await h.api('invoice.delivery.approve', finance, freshApproval, 409)
  await h.api('invoice.delivery.prepare', finance, request, 409)
  await tick()
  assert.equal(invoiceMails().length, 3)
  const corrected = invoiceMails().at(-1)
  assert.deepEqual(corrected.to, [correct])
  assert.equal(corrected.cc, undefined)
  assert.deepEqual(corrected.bcc, [archive])
  assert.deepEqual(corrected.attachments, mail.attachments)
  const [before, after] = (await api(`invoices/${issued.id}`)).emailDeliveries
  assert.equal(after.status, 'accepted')
  assert.notEqual(before.provider_ref, after.provider_ref)
  const correctedLink = new URL(corrected.html.match(/href="([^"]+)"/)[1])
  assert.match(await h.page(relative(correctedLink)), /Servicios de octubre/)
  assert.equal(await event('email.bounced', correct, { ref: after.provider_ref }), 204)
  assert.equal((await tasks()).length, 1, 'A second bounce for this invoice keeps one follow-up task')
  assert.equal((await h.raw(relative(correctedLink))).status, 404)

  await h.advanceClock(afterHold)
  await Promise.all([tick(Date.parse(afterHold)), tick(Date.parse(afterHold))])
  assert.equal(invoiceMails().length, 4, 'The promise pauses delivery through its date, then the invoice sends once')
  assert.deepEqual(invoiceMails().at(-1).to, ['held@invoice.example'])
  const [released] = (await api(`invoices/${heldInvoice.id}`)).emailDeliveries
  assert.equal(released.status, 'accepted')
  assert.equal(released.next_attempt_at, null)
  await relayDelivery(h, owner, finance, () => tick(Date.parse(afterHold)))
  await billStaysOpen(h, owner, finance, support, () => tick(Date.parse(afterHold)))
}

/** INV-002 and INV-005: a customer who owes can open the bill they were sent, it keeps saying what it said, and a
 * corrected one reaches the same address. */
async function billStaysOpen(h, owner, finance, support, tick) {
  const api = (path, body, status) => h.api(path, owner, body, status), email = 'accounts@fern.example'
  const { id: customer } = await api('customer.create', { external_id: 'fern', name: 'Fern', billing_email: email, address: '1 Old Road', language: 'en' })
  const change = async fields => { const { name, billing_email, address, language, revision } = await api(`customers/${customer}`); await api('customer.update', { customer, name, billing_email, address, language, revision, ...fields }) }
  const mails = () => h.mails.filter(mail => mail.to?.[0] === email), linkOf = mail => { const url = new URL(mail.html.match(/href="([^"]+)"/)[1]); return url.pathname + url.search }
  const pdfOf = async link => Buffer.from(await (await h.raw(`${link}&format=pdf`)).arrayBuffer()), says = (pdf, words) => pdf.toString().includes(Buffer.from(words).toString('hex'))
  await api('payment.record', { customer, amount: '72.50', received_on: '2026-10-15', method: 'bank_transfer', reference: 'fern-early' })
  const bill = await issueDeliveryInvoice(h, owner, customer, 'Fern service'), screen = `/app/invoices/${bill.id}`
  // While the bill is queued a new postal address holds nothing back. A corrected billing email does.
  const { id: moss } = await api('customer.create', { external_id: 'moss', name: 'Moss', billing_email: 'wrong@moss.example', address: '1 Old Road', language: 'en' })
  const mossBill = await issueDeliveryInvoice(h, owner, moss, 'Moss service'), { revision } = await api(`customers/${moss}`)
  await api('customer.update', { customer: moss, revision, name: 'Moss', address: '1 Old Road', language: 'en', billing_email: 'right@moss.example' })
  await change({ address: '1b Old Road' })
  await tick()
  const waiting = await api(`invoices/${bill.id}`)
  assert.deepEqual([mails().length, waiting.delivery.status, waiting.delivery.sends[0].reason], [0, 'waiting', 'invoice_money_held'])
  const apart = { invoice: bill.id, held: waiting.heldMoney.basis }
  await h.api('balance.keep_apart', support, apart, 403)
  await h.api('balance.keep_apart', finance, apart)
  assert.equal((await api('balance.apply', apart, 409)).error, 'held_money_changed', 'Another approver kept the payment separate since this page was read')
  await h.advanceClock(new Date(Date.parse(h.vars.NECTAR_LOCAL_TIME) + 16 * 60000).toISOString())
  await tick()
  assert.equal(mails().length, 1)
  assert.deepEqual([(await api(`invoices/${mossBill.id}`)).emailDeliveries.map(row => [row.status, row.outcomes[0].code]), h.mails.filter(mail => /moss/.test(mail.to?.[0])).length], [[['blocked', 'invoice_delivery_source_changed']], 0])
  const link = linkOf(mails()[0]), issued = await pdfOf(link)
  // The customer's own money is named wherever the full amount is, and spent by nobody.
  assert.match(mails()[0].text, /issued invoice \S+ to Fern for USD 1,234\.56.*holds USD 72\.50 for you\. It is kept apart/s)
  assert.match(await h.page(link), /holds USD 72\.50 for you\. It is kept apart/)
  const separated = await api(`invoices/${bill.id}`)
  assert.equal(separated.heldMoney.undecided, false)
  const reviewed = await h.page(screen, finance)
  assert.ok(reviewed.includes('action="/app/do/balance.apply"') && !reviewed.includes('action="/app/do/balance.keep_apart"'), 'A member can still use the credit after keeping it apart')
  assert.equal((await api(`invoices/${bill.id}`)).balanceCents, 123456)

  // An ordinary change leaves the link and the issued bill as they are.
  await change({ name: 'Fern Holdings Limited', address: '2 New Street' })
  const page = await h.page(link)
  assert.match(page, /Fern\b(?! Holdings)[\s\S]*1 Old Road/); assert.doesNotMatch(page, /Fern Holdings|2 New Street/)
  assert.deepEqual(await pdfOf(link), issued, 'Two PDFs with one number are the same document')

  // A person corrects the name in one step, and the bill says so. Nothing else moves.
  const terms = { invoice: bill.id, name: 'Fern Holdings Limited', address: '2 New Street', reason: 'The customer asked for its full name' }
  await h.api('invoice.correct', support, { ...terms, confirm: true }, 403)
  assert.equal((await h.submit('invoice.correct', finance, { ...terms, confirm: 'yes' }, screen)).searchParams.get('notice'), 'Saved.')
  assert.equal((await h.api('invoice.correct', finance, { ...terms, confirm: true }, 409)).error, 'invoice_details_unchanged')
  const facts = ({ number, subtotal_cents, tax_cents, total_cents, balanceCents, issue_date, due_date }) => [number, subtotal_cents, tax_cents, total_cents, balanceCents, issue_date, due_date]
  assert.deepEqual(facts(await api(`invoices/${bill.id}`)), facts(bill))
  assert.match(await h.page(link), /Fern Holdings Limited[\s\S]*2 New Street[\s\S]*corrected on October 2\d, 2026[\s\S]*first issued to Fern\./)
  const pdf = await pdfOf(link)
  assert.ok(says(pdf, 'Fern Holdings Limited') && !says(issued, 'Fern Holdings Limited'))
  assert.match(await h.page(screen, finance), /Corrected on Oct 2\d, 2026 by[\s\S]*Reason: The customer asked for its full name/)

  // The corrected bill goes to the same address, once for each deliberate press.
  await h.api('invoice.delivery.prepare', finance, { invoice: bill.id, recipient: email }, 409)
  assert.match(await h.page(screen, finance), /Send it again/)
  const again = async () => { const { id, basis } = await h.api('invoice.delivery.prepare', finance, { invoice: bill.id, recipient: email, again: true }); return { notice: id, basis_hash: basis, confirm: true } }
  const first = await again(), second = await again()
  assert.equal(second.notice, first.notice, 'A double press reviews one mail')
  const press = () => h.raw('/api/nectar/invoice.delivery.approve', { cookie: finance, body: second })
  assert.deepEqual((await Promise.all([press(), press()])).map(answer => answer.status).toSorted(), [200, 409])
  await tick()
  assert.equal(mails().length, 2, 'A double press and a retry send one mail')
  assert.match(mails()[1].text, /to Fern Holdings Limited for .*name and address were corrected on/s, 'The mail names the customer as the bill prints it')
  assert.deepEqual(Buffer.from(mails()[1].attachments[0].content, 'base64'), pdf)
  await h.api('invoice.delivery.approve', finance, await again())
  assert.equal(mails().length, 3)
  assert.equal((await h.raw(link)).status, 200, 'The first link still opens')

  // Somebody who said stop is refused however the send is asked for.
  const { id: closed } = await api('customer.create', { external_id: 'closed', name: 'Closed', billing_email: 'ap@relay-out.example' })
  await h.api('invoice.delivery.prepare', finance, { invoice: bill.id, recipient: 'ap@relay-out.example', again: true }, 409)
  assert.ok(closed)

  // A link ends when the address it went to was wrong, and then shows nothing of the bill.
  await change({ billing_email: 'right@fern.example' })
  const over = await h.page(link, undefined, 404)
  assert.match(over, /no longer opens an invoice[\s\S]*Ask /)
  for (const fact of [bill.number, 'Fern', '1,234.56', '72.50']) assert.ok(!over.includes(fact), `An ended link shows ${fact}`)
  await change({ billing_email: email })

  // It outlives the old thirty days while money is owed, and leaves time to fetch the receipt.
  await h.advanceClock('2027-02-01T12:00:00Z')
  assert.equal((await h.raw(link)).status, 200, 'Money is still owed')
  // The payment stays apart from this bill until somebody with approval reads that decision and changes it.
  assert.equal((await api('balance.apply', { invoice: bill.id }, 409)).error, 'held_money_kept_apart')
  assert.equal((await api(`invoices/${bill.id}`)).balanceCents, 123456)
  await api('balance.apply', { invoice: bill.id, held: separated.heldMoney.basis })
  const { payment } = await api('payment.record', { customer, amount: '1162.06', received_on: '2027-02-01', method: 'bank_transfer', reference: 'fern-rest' })
  await api('payment.allocate', { payment, invoice: bill.id, amount: '1162.06' })
  await h.advanceClock('2027-04-20T12:00:00Z')
  assert.equal((await h.raw(link)).status, 200)
  await h.advanceClock('2027-05-20T12:00:00Z')
  assert.equal((await h.raw(link)).status, 404)
}

/** At the relay's limit the bill waits and goes once, to the address still without it, with what is owed by then. */
async function sendingLimit({ api, issue, tick, check, to, page, database, advanceClock }) {
  const [first, second] = ['ap@relay-full.example', 'second@relay-full.example']
  relayAnswers.set(first, { status: 429, body: { error: 'business_mail_recipient_limit' }, headers: { 'retry-after': '3600' } })
  const full = await issue('relay-full', first, [[second, 'billing']])
  await Promise.all([tick(), tick()])
  await tick()
  assert.deepEqual([to(first).length, to(second).length], [1, 1], 'Nothing goes before the relay allows it')
  const waiting = await check(full.id)
  assert.deepEqual([waiting.status, waiting.sends.map(row => row.status)], ['waiting', ['waiting', 'accepted', 'accepted']])
  assert.match(waiting.next, /sending limit.*by itself/)
  const { payment } = await api('payment.record', { customer: (await api(`invoices/${full.id}`)).customer_id, amount: '234.56', received_on: instant.slice(0, 10), method: 'bank_transfer', reference: 'part of the waiting bill' })
  await api('payment.allocate', { payment, invoice: full.id, amount: '234.56' })
  assert.equal((await page(to(second)[0])).status, 200, 'The one who has the bill can open it while the other waits')
  // The Worker is cut off before it closes the send: who was put off still gets the bill, and nobody else does.
  await database.prepare("UPDATE nc_billing_notices SET status='sending' WHERE invoice_id=?").bind(full.id).run()
  await advanceClock('2026-10-21T08:00:00Z')
  await Promise.all([tick(), tick()])
  await tick()
  assert.deepEqual([to(first).length, to(second).length, (await check(full.id)).status], [2, 1, 'accepted'])
  assert.match(to(first)[1].text, /USD 1,000\.00 is still owed/)
}

/** INV-002 through the Business relay, which refuses attachments, copies and some recipients. */
async function relayDelivery(h, owner, finance, tick) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  const agent = await pairedAgent(h, owner)
  await h.setBindings({ MAIL_PROVIDER: 'rer', MAIL_RELAY_URL: 'https://relay.example.test/api/managed-mail/send', MAIL_API_KEY: 'synthetic-relay-key' })
  const business = await api('business')
  const { request } = await api('business.configure', { revision: business.revision, legal_name: business.legal_name, invoice_prefix: business.invoice_prefix,
    timezone: business.timezone, payment_terms_days: business.payment_terms_days, invoice_branding: { remitTo: 'Wire to Synthetic Bank\nReference: the invoice number' } })
  assert.equal(request, undefined)
  const issue = async (name, billing_email, contacts = []) => {
    const { id } = await api('customer.create', { external_id: name, name, billing_email, language: 'en' })
    for (const [email, role] of contacts) await api('contact.add', { customer: id, name: email, email, role })
    return issueDeliveryInvoice(h, owner, id, `${name} service`)
  }
  const to = email => relayed.filter(mail => mail.to === email)
  const token = await accessToken(agent, { scope: 'read.invoice_delivery' })
  const check = async invoice => {
    const answer = await agent.tool('nectar.invoice.delivery', { invoice }, { token })
    const result = answer.result.structuredContent
    assert.deepEqual(schemaErrors((await agent.mcp('tools/list', {}, { token })).result.tools[0].outputSchema, result), [])
    assert.doesNotMatch(JSON.stringify(result), /@/, 'The agent door names roles, never addresses')
    return result
  }
  const page = async (mail, format) => {
    const url = new URL(mail.text.match(/https?:\/\/\S+/)[0])
    if (format) url.searchParams.set('format', format)
    return h.raw(url.pathname + url.search)
  }

  // The archive address is refused; the customer's two people are not affected by that.
  const outsideOff = { status: 403, body: { error: 'business_mail_recipient_forbidden', reason: 'outside_mail_off', message: 'private relay text' } }
  relayAnswers.set(archive, outsideOff)
  const sent = await issue('relay-sent', 'ap@relay-sent.example', [['cc@relay-sent.example', 'billing_cc']])
  assert.equal((await check(sent.id)).status, 'waiting')
  await Promise.all([tick(), tick()])
  await tick()
  const [mail, ...repeats] = to('ap@relay-sent.example')
  assert.deepEqual(repeats, [], 'One mail per invoice and recipient across repeated jobs')
  assert.equal(to('cc@relay-sent.example').length, 1)
  assert.match(mail.text, /How to pay\nWire to Synthetic Bank\nReference: the invoice number/)
  assert.doesNotMatch(mail.text, /attached/)
  assert.match(mail.text, /issued invoice \S+ to relay-sent for/, 'One reader of two companies sees which one a bill is for')
  assert.match(await (await page(mail)).text(), /relay-sent service/)
  assert.equal(Buffer.from(await (await page(mail, 'pdf')).arrayBuffer()).subarray(0, 8).toString(), '%PDF-1.4')
  const accepted = await check(sent.id)
  assert.deepEqual(accepted.sends.map(({ role, status, reason }) => [role, status, reason]),
    [['billing', 'accepted', null], ['copy', 'accepted', null], ['archive', 'not_sent', 'business_mail_recipient_forbidden']])
  assert.equal(accepted.status, 'accepted')
  assert.match(accepted.next, /does not show it arrived or was read/)

  // Refused is not sent, so a person may try the same address again. Nothing else may repeat.
  relayAnswers.set('ap@relay-refused.example', outsideOff)
  relayAnswers.set('ap@relay-out.example', { status: 403, body: { error: 'business_mail_recipient_opted_out' } })
  relayAnswers.set('ap@relay-lost.example', { status: 502, body: { messageId: '<lost@mail.relay.example>' } })
  const refused = await issue('relay-refused', 'ap@relay-refused.example', [['second@relay-refused.example', 'billing']])
  const optedOut = await issue('relay-out', 'ap@relay-out.example'), lost = await issue('relay-lost', 'ap@relay-lost.example')
  await tick()
  await tick()
  // Someone who opted out may still get a bill they owe, never the refused one again by itself. Someone who never asked gets nothing more.
  relayAnswers.set('ap@relay-unasked.example', { status: 403, body: { error: 'business_mail_recipient_did_not_ask' } })
  relayAnswers.set('ap@relay-new.example', { status: 403, body: { error: 'business_mail_something_new' } })
  const unasked = await issue('relay-unasked', 'ap@relay-unasked.example'), novel = await issue('relay-new', 'ap@relay-new.example')
  await tick()
  const tasks = async invoice => (await api('tasks')).filter(row => row.invoice_id === invoice.id && row.status === 'open').map(row => row.title)
  for (const [invoice, address, code, words, open] of [[optedOut, 'ap@relay-out.example', 'business_mail_recipient_opted_out', /no news and no offers.*Only a bill they owe/, true],
    [unasked, 'ap@relay-unasked.example', 'business_mail_recipient_did_not_ask', /did not ask.*Send them nothing more, bills included.*no resend/, false]]) {
    const { status, next, sends } = await check(invoice.id)
    assert.deepEqual([status, sends[0].reason], ['refused', code])
    assert.match(next, words)
    const later = await issueDeliveryInvoice(h, owner, (await api(`invoices/${invoice.id}`)).customer_id, 'Later service')
    await tick()
    assert.equal(to(address).length, open ? 2 : 1, 'The refused bill is not sent again by itself')
    const { status: now, sends: [first] } = await check(later.id)
    assert.deepEqual([now, first.reason], open ? ['accepted', null] : ['refused', code])
    assert.equal((await tasks(invoice)).length, open ? 0 : 1, 'The company is told to find who else should receive the bill')
    assert.equal((await h.page(`/app/invoices/${invoice.id}`, finance)).includes(`value="${address}"`), open, 'A person is offered another try only where one may go')
    if (open) await h.api('invoice.delivery.prepare', finance, { invoice: invoice.id, recipient: address })
    else for (const id of [invoice.id, refused.id]) await h.api('invoice.delivery.prepare', finance, { invoice: id, recipient: address }, 409)
  }
  await sendingLimit({ api, issue, tick, check, to, page, database: h.database, advanceClock: h.advanceClock })
  assert.deepEqual([(await check(novel.id)).status, (await check(novel.id)).sends[0].reason], ['refused', 'business_mail_something_new'])
  assert.equal((await check(lost.id)).status, 'unknown')
  assert.equal(to('ap@relay-lost.example').length, 1, 'A lost answer never sends again')
  await h.api('invoice.delivery.prepare', finance, { invoice: lost.id, recipient: 'ap@relay-lost.example' }, 409)
  const before = await check(refused.id)
  assert.equal(before.status, 'not_sent', 'Mail to customers is off, so this waits for the owner')
  assert.equal(before.sends[0].reason, 'business_mail_recipient_forbidden')
  assert.match(before.next, /owner has not turned on mail to customers/)
  const screen = await h.page(`/app/invoices/${refused.id}`, finance)
  assert.match(screen, /Not sent/)
  assert.match(screen, /business mail recipient forbidden/)
  await h.assertStorageExcludes(['private relay text'])
  await h.api('invoice.delivery.prepare', finance, { invoice: refused.id, recipient: 'second@relay-refused.example' }, 409)
  const review = await h.api('invoice.delivery.prepare', finance, { invoice: refused.id, recipient: 'ap@relay-refused.example' })
  assert.deepEqual(review.payment, ['Wire to Synthetic Bank\nReference: the invoice number'])
  assert.deepEqual(review.bcc, [], 'Trying again does not send the archive a second copy')
  await h.api('invoice.delivery.approve', finance, { notice: review.id, basis_hash: review.basis, confirm: true })
  assert.equal((await check(refused.id)).status, 'accepted')
  assert.equal((await page(to('ap@relay-refused.example')[1])).status, 200)
  assert.equal((await page(to('ap@relay-refused.example')[0])).status, 200, 'The first notice still serves its accepted recipient')
  assert.equal((await page(to('second@relay-refused.example')[0])).status, 200)
  await h.api('invoice.delivery.prepare', finance, { invoice: refused.id, recipient: 'ap@relay-refused.example' }, 409)

  // Reads alone never send, and no other grant opens this one.
  assert.equal((await agent.tool('nectar.invoice.delivery', { invoice: sent.id }, { token: await accessToken(agent, { scope: 'read.reminder_delivery' }) })).status, 403)
  await h.database.prepare('UPDATE bs_settings SET stopped=1').run()
  const stopped = await issue('relay-stopped', 'ap@relay-stopped.example')
  await tick()
  assert.deepEqual(to('ap@relay-stopped.example'), [], 'A Business Stop holds relay mail')
  await h.database.prepare('UPDATE bs_settings SET stopped=0').run()
  // Settings and policy that name different installations count as stopped too, until they match again.
  const { document } = await h.database.prepare('SELECT document FROM bs_settings').first()
  await h.database.prepare("UPDATE bs_settings SET document=json_set(document,'$.sub','another-installation')").run()
  await tick()
  assert.deepEqual(to('ap@relay-stopped.example'), [], 'A mismatched pair holds relay mail')
  await h.database.prepare('UPDATE bs_settings SET document=?').bind(document).run()
  await tick()
  assert.equal(to('ap@relay-stopped.example').length, 1)
  assert.equal((await check(stopped.id)).status, 'accepted')

  // A Stop between two recipients holds the second, and a person may send to it later.
  const stop = value => h.database.prepare('UPDATE bs_settings SET stopped=?').bind(value).run()
  relayAnswers.set('ap@relay-midway.example', { status: 202, body: { messageId: '<midway@mail.relay.example>' }, first: () => stop(1) })
  const midway = await issue('relay-midway', 'ap@relay-midway.example', [['late@relay-midway.example', 'billing']])
  await tick()
  await stop(0)
  await tick()
  assert.deepEqual([to('ap@relay-midway.example').length, to('late@relay-midway.example').length], [1, 0])
  const part = await check(midway.id)
  assert.deepEqual([part.status, part.sends.map(({ role, status, reason }) => [role, status, reason]).slice(0, 2)],
    ['not_sent', [['billing', 'accepted', null], ['billing', 'not_sent', 'invoice_delivery_stopped']]])
  const resend = await h.api('invoice.delivery.prepare', finance, { invoice: midway.id, recipient: 'late@relay-midway.example' })
  await h.api('invoice.delivery.approve', finance, { notice: resend.id, basis_hash: resend.basis, confirm: true })
  assert.deepEqual([to('ap@relay-midway.example').length, to('late@relay-midway.example').length], [1, 1])

  // The refreshed door names a wrong argument and says which ones a read left out.
  const wrong = await agent.tool('nectar.invoice.delivery', { invoice: 'INV-1' }, { token })
  assert.equal(errorCode(wrong), 'invalid_arguments')
  assert.match(JSON.stringify(wrong.result ?? wrong.error), /invoice must be a UUID/)
  const extra = await agent.tool('nectar.invoice.delivery', { invoice: sent.id, resend: true, recipient: 'private@example.test' }, { token })
  assert.deepEqual(extra.result.structuredContent, await check(sent.id))
  assert.match(extra.result.content[1].text, /does not take recipient, resend\./)
  assert.equal(to('private@example.test').length, 0)

  // The person who did not ask stays closed when the company changes its mail service.
  await h.setBindings({ MAIL_PROVIDER: 'resend' })
  const start = h.mails.length
  const only = await issueDeliveryInvoice(h, owner, (await api(`invoices/${unasked.id}`)).customer_id, 'After the change')
  const copied = await issue('changed', 'ap@changed.example', [['ap@relay-unasked.example', 'billing_cc']])
  await tick()
  const mails = h.mails.slice(start)
  assert.deepEqual(mails.map(mail => [mail.to, mail.cc]), [[['ap@changed.example'], undefined]])
  assert.deepEqual((await check(only.id)).sends.map(({ role, status, reason }) => [role, status, reason]),
    [['billing', 'refused', 'business_mail_recipient_did_not_ask'], ['archive', 'not_sent', 'invoice_delivery_recipient_closed']])
  assert.deepEqual((await check(copied.id)).sends.map(({ role, status }) => [role, status]), [['billing', 'accepted'], ['copy', 'refused'], ['archive', 'accepted']])
}
