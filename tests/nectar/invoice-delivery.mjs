// INV-002 uses the real Worker, D1, sign-in, invoice forms and scheduler.
// The harness substitutes only the Resend transport and its signed callbacks.
import assert from 'node:assert/strict'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { totp } from './mfa.mjs'

const instant = '2026-10-15T18:00:00Z'
const timestamp = Date.parse(instant)
const signingKey = randomBytes(32)
const archive = 'archive@invoice.example'
const recipient = 'primary@invoice.example'
export const harnessOptions = () => ({
  localTime: instant,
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
}
