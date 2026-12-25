// An agent keeps an invented company's bills. It mails a bill, later a reminder, and Nectar knows what went out. The owner
// says yes once to each kind of mail and can take it back. The built Worker, its store and its agent door are real; only
// the mail service is a stand-in. Part of the first-customer journey, on its own installation.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { accessToken, autonomousPolicy, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { schemaErrors } from '../../src/modules/agent-door/conformance/schema.mjs'
import { agentMailAtLimit } from './agent-mail-limit.mjs'
import { pairedAgent } from './billing-summary.mjs'
import { harness } from './harness.mjs'
import { totp } from './mfa.mjs'

const BILL = 'nectar.invoice.send', REMINDER = 'nectar.reminder.send'

export async function agentMailFlow(say = () => {}) {
  const h = await harness({ localTime: '2026-12-01T09:00:00Z' })
  try {
    await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Synthetic Owner' } })
    const owner = await h.signIn(h.vars.OWNER_EMAIL), api = (path, body, status) => h.api(path, owner, body, status)
    await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
    await api('business.configure', { legal_name: 'Invented Joinery Ltd', address: '1 Sample Yard\nLeeds LS1 1AA', timezone: 'Europe/London', currency: 'GBP', address_country: 'GB', address_region: '', invoice_prefix: 'INV', payment_terms_days: 14, invoice_branding: { remitTo: 'Invented Bank 00-00-00 12345678' } })
    await h.submit('tax.declare', owner, { tax_country: 'GB', tax_mode: 'no_tax', tax_rate: '', tax_registration: '', tax_note: 'Synthetic' }, '/app/settings')
    const settle = async () => { const [{ id: request }] = await api('policies'); await h.submit('policy.decide', owner, { request, decision: 'approved', confirm_single: 'yes', tax_reviewed: 'yes' }, '/app/settings') }
    assert.match(await h.page('/app', owner), /href="\/app\/settings#policy-changes">.*?1 policy change waiting for confirmation</s, 'the first page names what waits for the owner')
    await settle()
    assert.doesNotMatch(await h.page('/app', owner), /waiting for confirmation/)

    const agent = await pairedAgent(h, owner), scope = agent.resourceScopes.join(' ')
    const { tools } = (await agent.mcp('tools/list', {}, { token: await accessToken(agent, { scope }) })).result
    const call = async (name, args, options = {}) => agent.tool(name, { ...args, ...(options.read ? {} : { idempotency_key: options.key ?? randomUUID() }) }, { ...options, token: await accessToken(agent, { scope }) })
    const read = async (name, args = {}) => (await call(name, args, { read: true })).result.structuredContent
    const sent = async (name, args, options) => {
      const answer = await call(name, args, options)
      assert.equal(errorCode(answer), null, JSON.stringify(answer.body))
      assert.deepEqual(schemaErrors(tools.find(row => row.name === name).outputSchema, answer.result.structuredContent), [])
      say(`AGENT ${name}:`, answer.result.structuredContent)
      return answer.result.structuredContent
    }
    const refused = async (name, args, code) => {
      const answer = await call(name, args)
      say(`AGENT ${name}, refused:`, answer.result?.structuredContent ?? answer.body)
      assert.equal(errorCode(answer), code, JSON.stringify(answer.body))
      return JSON.stringify(answer.body)
    }
    const mailsTo = address => h.mails.filter(mail => JSON.stringify([mail.to, mail.cc, mail.bcc]).includes(address))
    let bills = 0, due = '2026-12-15'
    const bill = async (name, email = `${name.toLowerCase()}@customer.example`) => {
      const reference = `JOB-${++bills}`, offer = { reference, source: { agreement: reference, revision: 1, title: 'Oak doors', signed_on: '2026-12-01' },
        customer: { external_id: reference, name: `${name} Invented`, billing_email: email, address: '2 Example Street\nYork YO1 1AA' }, currency: 'GBP', lines: [{ description: 'Oak doors', amount: '92.00', taxable: false }], total: '92.00', due_date: due }
      const made = await sent('nectar.bills.propose', offer)
      await api('proposal.decide', { proposal: made.proposal, decision: 'approved' })
      const { invoice } = await sent('nectar.bills.propose', offer)
      return { invoice: invoice.id, number: invoice.number, email, customer: (await api('customers')).find(row => row.name === `${name} Invented`).id }
    }
    const pay = async ({ customer, invoice }, amount) => {
      const { payment } = await api('payment.record', { customer, amount, received_on: '2026-12-01', method: 'bank_transfer', reference: randomUUID() })
      await api('payment.allocate', { invoice, payment, amount })
    }

    // The invented Business: it reads a waiting request with the ids the agent carries, and the lasting yeses.
    const { signer } = agent
    const pull = async (path, type, claims) => {
      const iat = seconds(), body = { pull: await signJws(signer.privateKey, signer.kid, type, { v: 1, iss: signer.issuer, aud: h.origin, sub: signer.installationId, business: agent.business, owner: agent.person.sub, jti: randomUUID(), iat, exp: iat + 60, ...claims }) }
      const response = await h.raw(path, { body, headers: { 'Rer-Native-Approval-Owner-Authority': 'v1', 'Rer-Native-Approval-Policy-Change': 'v1', 'Rer-Business-Today': 'v1' } })
      return { status: response.status, ...await response.json() }
    }
    const today = ({ id, decision, actor }) => pull('/api/rer/native-approval-read', 'rer-native-approval-read+jwt', { manager: actor, approval: id, decision })
    const lasting = async () => (await pull('/api/rer/standing-approvals-read', 'rer-standing-approvals-read+jwt', {})).standing
    const held = async (name, args, key = randomUUID()) => {
      const before = h.mails.length, answer = await call(name, args, { key })
      assert.equal(answer.result?.resultType, 'input_required', JSON.stringify(answer.body))
      const carried = answer.result._meta['com.runeditrun/business-request']
      assert.equal(carried.tool, 'native_approval.reference')
      assert.doesNotMatch(JSON.stringify(carried), /customer\.example|Invented/, 'The agent carries ids only')
      assert.equal(h.mails.length, before, 'Nothing goes out while the owner is asked')
      const shown = await today(carried.arguments)
      say(`HELD ${name}. The owner's Today shows:`, { state: shown.state, standing: shown.standing, ask: shown.ask })
      return { ...carried.arguments, key, answer, shown }
    }
    // Here the test takes the owner's part, on the tool's own page.
    const decide = async ({ id }, action, yes) => {
      const page = async (path, body) => (await h.raw(path, { cookie: owner, ...(body ? { body } : {}) })).json()
      const { approval: { revision, summary_sha256 } } = await page(`/agents/api/approvals/${id}`)
      const { approval } = await page(`/agents/api/approvals/${id}/${action}`, { revision, summary_sha256, ...(yes ? { yes } : {}) })
      say(`I PLAY THE OWNER: ${action}${yes ? `, ${yes}` : ''}:`, { state: approval.state, code: approval.code })
      return approval
    }
    const takeBack = async surface => {
      const { id } = (await lasting()).find(row => row.surface === surface)
      const response = await h.raw(`/agents/api/standing/${id}/take-back`, { cookie: owner, body: {} })
      assert.equal(response.status, 200)
      say(`I PLAY THE OWNER: take back the lasting yes to ${surface}`)
    }

    // Issuing alone mails nothing. The first bill waits for the owner: No, asked again, yes. Then it goes once.
    const ada = await bill('Ada')
    assert.equal(mailsTo(ada.email).length, 0)
    assert.match((await read('nectar.invoice.delivery', { invoice: ada.invoice })).next, /nectar\.invoice\.send/)
    const no = await held(BILL, { invoice: ada.invoice })
    assert.deepEqual([no.shown.state, no.shown.standing, no.shown.ask.title, no.shown.ask.to, no.tool], ['pending', true, 'Mail a bill to the customer', [ada.email], BILL])
    await decide(no, 'reject')
    assert.equal((await today(no)).state, 'rejected')
    const yes = await held(BILL, { invoice: ada.invoice })
    assert.match(await h.page('/app', owner), /href="\/agents">.*?Your agent asks for 1 decision</s)
    assert.equal((await decide(yes, 'approve', 'standing')).state, 'executed')
    assert.doesNotMatch(await h.page('/app', owner), /Your agent asks/)
    const [mail, ...more] = mailsTo(ada.email)
    assert.deepEqual([more.length, mail.attachments[0].filename], [0, 'invoice.pdf'])
    assert.match(mail.text, /, due 15 December 2026\./, 'The mail writes its dates as the bill does')
    // Whoever answers the customer's call opens the very document the customer holds.
    const copy = await h.raw(`/app/invoices/${ada.invoice}.pdf`, { cookie: owner })
    assert.deepEqual([copy.status, copy.headers.get('content-type'), Buffer.from(await copy.arrayBuffer()).toString('base64')], [200, 'application/pdf', mail.attachments[0].content])
    assert.match(await h.page(`/app/invoices/${ada.invoice}`, owner), new RegExp(`href="/app/invoices/${ada.invoice}\\.pdf"`))
    assert.ok(mail.text.startsWith(yes.shown.ask.text.slice(mail.subject.length + 2)) && yes.shown.ask.text.startsWith(`${mail.subject}\n\n`), 'The owner read the exact words that went out')
    assert.deepEqual([(await today(yes)).state, (await lasting()).map(row => row.surface)], ['executed', [BILL]])
    const answer = await sent(BILL, { invoice: ada.invoice }, { key: yes.key, requestState: yes.answer.result.requestState })
    assert.deepEqual([answer.status, (await read('nectar.invoice.delivery', { invoice: ada.invoice })).status], ['accepted', 'accepted'])
    await refused(BILL, { invoice: ada.invoice }, 'invoice_already_mailed')
    assert.equal(mailsTo(ada.email).length, 1)

    // Later bills go without asking. One paid in part says what is still owed. A copy says that it is one, and goes once.
    const ben = await bill('Ben')
    await pay(ben, '46.00')
    const key = randomUUID()
    assert.deepEqual(await sent(BILL, { invoice: ben.invoice }, { key }), await sent(BILL, { invoice: ben.invoice }, { key }))
    assert.equal(mailsTo(ben.email).length, 1, 'The same call twice sends one mail')
    assert.match(mailsTo(ben.email)[0].text, /You have paid GBP 46\.00 of this invoice\. GBP 46\.00 is still owed\./)
    await sent(BILL, { invoice: ben.invoice, copy: true })
    await refused(BILL, { invoice: ben.invoice, copy: true }, 'invoice_copy_just_sent')
    assert.deepEqual(mailsTo(ben.email).map(item => /^Copy of invoice/.test(item.subject) && /not a new charge/.test(item.text)), [false, true])

    // A Māori name is on the bill as it is written, and never stops it.
    const kakapo = await bill('Kākāpō', 'books@customer.example')
    assert.equal((await api('invoice.delivery.prepare', { invoice: kakapo.invoice, recipient: kakapo.email }, 409)).error, 'invoice_never_mailed', 'no earlier email is blamed for a bill nobody sent')
    assert.equal((await sent(BILL, { invoice: kakapo.invoice })).status, 'accepted')
    const printed = Buffer.from(mailsTo(kakapo.email)[0].attachments[0].content, 'base64').toString('latin1'), words = [...printed.matchAll(/<([0-9a-f]+)> Tj/g)].map(([, line]) => Buffer.from(line, 'hex').toString('latin1'))
    assert.equal(printed.match(/ActualText <FEFF0(101|14d)>/g).length, 3)
    // The customer's bookkeeper sees that it is an invoice, its number, who bills and who is billed, and a British company's dates.
    assert.deepEqual(words.slice(0, 4), [`Invoice: ${kakapo.number}`, 'Invented Joinery Ltd', '1 Sample Yard', 'Leeds LS1 1AA'])
    // A name the PDF cannot print is on the page in full, and the bill still goes out.
    const kabushiki = await bill('株式会社サンプル')
    assert.equal((await sent(BILL, { invoice: kabushiki.invoice })).status, 'accepted')
    const [arrived] = mailsTo(kabushiki.email), document = Buffer.from(arrived.attachments[0].content, 'base64').toString('latin1')
    assert.match([...document.matchAll(/<([0-9a-f]+)> Tj/g)].map(([, line]) => Buffer.from(line, 'hex').toString('latin1')).join(' '), /This file cannot show every letter of your name\./)
    assert.match(await h.page(`/app/invoices/${kabushiki.invoice}`, owner), /株式会社サンプル/)
    for (const line of ['2 Example Street', 'York YO1 1AA', 'Issued: 1 December 2026', 'Due: 15 December 2026']) assert.ok(words.includes(line), line)
    assert.equal(words[words.indexOf('Invented Bank 00-00-00 12345678') + 1], `Invoice: ${kakapo.number}`, 'the number to quote is beside the bank details')

    // The service took this copy, and saving that failed. No later call sends another, also not on another day.
    await h.rejectAudit('invoice.delivery.outcome')
    assert.equal((await call(BILL, { invoice: kakapo.invoice, copy: true })).body.error.data.code, 'execution_failed')
    await h.rejectAudit(null)
    assert.match(await refused(BILL, { invoice: kakapo.invoice, copy: true }, 'invoice_copy_unclear'), /uncertain\\*":true/)

    // The mail service can refuse for a while, or give no answer. Neither is called sent, and only a refusal is tried again.
    const cy = await bill('Cy')
    h.mailResponses.push({ to: cy.email, status: 429, body: {} })
    const limited = await sent(BILL, { invoice: cy.invoice })
    assert.deepEqual([limited.status, (await lasting()).length], ['refused', 1], 'The owner’s yes outlives a full mail service')
    h.mailResponses.push({ to: cy.email, status: 200, body: {} })
    assert.equal((await sent(BILL, { invoice: cy.invoice })).status, 'unknown')
    await refused(BILL, { invoice: cy.invoice }, 'invoice_mail_unclear')
    assert.equal(mailsTo(cy.email).length, 2)

    // A bill tried while the installation sends no mail was never mailed. Once mail works it goes, as the bill and not a copy.
    const di = await bill('Di'), real = h.vars.MAIL_PROVIDER
    await h.setBindings({ MAIL_PROVIDER: 'development' })
    assert.equal((await sent(BILL, { invoice: di.invoice })).status, 'suppressed')
    await h.setBindings({ MAIL_PROVIDER: real })
    assert.equal((await sent(BILL, { invoice: di.invoice })).status, 'accepted')
    assert.deepEqual(mailsTo(di.email).map(item => /not a new charge/.test(item.text)), [false])
    await refused(BILL, { invoice: di.invoice }, 'invoice_already_mailed')

    // Reminders are a kind of their own. A payment between the yes and the send stops one, and the yes with it.
    const dee = await bill('Dee'), eve = await bill('Eve'), fay = await bill('Fay'), gil = await bill('Gil'), uma = await bill('Uma')
    for (const row of [dee, eve, gil, uma]) await sent(BILL, { invoice: row.invoice })
    await refused(REMINDER, { invoice: ada.invoice }, 'not_overdue')
    await h.advanceClock('2026-12-19T09:00:00Z')
    await refused(BILL, { invoice: kakapo.invoice, copy: true }, 'invoice_copy_unclear')
    assert.equal(mailsTo(kakapo.email).length, 2)
    const late = await held(REMINDER, { invoice: ada.invoice })
    assert.deepEqual([late.shown.ask.title, late.shown.ask.to], ['Mail a payment reminder', [ada.email]])
    assert.match(late.shown.ask.text, /^Reminder: invoice INV-000001 .*was due 15 December 2026\. GBP 92\.00 is still owed\.\n\nHow to pay\nInvented Bank/s)
    await pay(ada, '92.00')
    say('I PLAY THE CUSTOMER: Ada pays')
    assert.equal((await today(late)).state, 'ended')
    const stopped = await decide(late, 'approve', 'standing')
    assert.deepEqual([stopped.state, stopped.code, mailsTo(ada.email).length], ['refused', 'invoice_paid', 1])
    assert.deepEqual((await lasting()).map(row => row.surface), [BILL])
    // Unassigned money stops the reminder until a person confirms it is for something else.
    await api('payment.record', { customer: ben.customer, amount: '20.00', received_on: '2026-12-01', method: 'bank_transfer', reference: 'BEN EXTRA' })
    const beforeReminder = mailsTo(ben.email).length
    await refused(REMINDER, { invoice: ben.invoice }, 'invoice_money_held')
    assert.equal(mailsTo(ben.email).length, beforeReminder)
    const { heldMoney } = await api('invoices/' + ben.invoice)
    await api('balance.keep_apart', { invoice: ben.invoice, held: heldMoney.basis })
    const reminder = await held(REMINDER, { invoice: ben.invoice })
    await decide(reminder, 'approve', 'standing')
    assert.match(mailsTo(ben.email).at(-1).text, /You have paid GBP 46\.00 of this invoice\. GBP 46\.00 is still owed\.\s+[^\n]* holds GBP 20\.00 for you\. It is kept apart from this invoice and does not pay it\./)
    assert.equal((await read('nectar.reminder.delivery', { invoice: ben.invoice, stage: 1 })).status, 'accepted')
    assert.match(await refused(REMINDER, { invoice: ben.invoice }, 'reminder_already_sent'), /2026-12-22/)
    // The person who also writes to late customers sees that this one was just reminded.
    assert.match(await h.page('/app/receivables', owner), new RegExp(`Mailed by Nectar, still owed.*?/app/invoices/${ben.invoice}">[^<]+</a>.*?1 days overdue.*?Provider accepted`, 's'))
    // Nobody is reminded of a bill they never had, have promised to pay, or dispute, nor when a schedule does it.
    await refused(REMINDER, { invoice: fay.invoice }, 'invoice_never_mailed')
    await api('cadence.promise', { invoice: dee.invoice, pay_date: '2026-12-20', note: 'Synthetic promise' })
    await refused(REMINDER, { invoice: dee.invoice }, 'payment_promised')
    const { lines } = await api(`invoices/${eve.invoice}`)
    await api('cadence.dispute', { invoice: eve.invoice, line: lines[0].id, amount: '10.00', reason: 'Synthetic dispute' })
    await refused(REMINDER, { invoice: eve.invoice }, 'invoice_disputed')
    await api('cadence.policy.prepare', { enabled: true, require_human: false, rules: [{ segment: 'all', minimum_cents: 0, subject: 'Invoice {invoice}', body: 'Please pay {balance}.' }] })
    const policy = (await api('cadences')).requests[0].id
    await api('cadence.policy.decide', { request: policy, decision: 'approved', confirm_single: true })
    await api('cadence.enroll', { invoice: gil.invoice, segment: 'all', transfer_terms: 'Synthetic 14 days' })
    await refused(REMINDER, { invoice: gil.invoice }, 'cadence_sends_it')
    assert.equal(h.mails.filter(item => /^Reminder/.test(item.subject)).length, 1)

    // Taken back, bills ask again while reminders still go. A bill sent another way is reminded on the caller's word.
    await takeBack(BILL)
    const again = await held(BILL, { invoice: fay.invoice })
    assert.equal((await sent(REMINDER, { invoice: fay.invoice, has_bill: true })).status, 'accepted')
    // With mail off nothing is asked, called sent, or lost: the waiting request can still go once mail works.
    const { MAIL_PROVIDER } = h.vars
    await h.setBindings({ MAIL_PROVIDER: 'none' })
    assert.match(await refused(BILL, { invoice: fay.invoice }, 'mail_off'), /owner/)
    assert.equal((await today(again)).status, 404)
    await h.setBindings({ MAIL_PROVIDER })
    assert.equal((await today(again)).state, 'pending')
    assert.equal((await decide(again, 'approve', 'once')).state, 'executed')
    assert.deepEqual([(await lasting()).map(row => row.surface), mailsTo(fay.email).length], [[REMINDER], 2])

    due = '2027-01-02'
    await agentMailAtLimit({ h, bill, pay, held, decide, sent, refused, read, mailsTo, overdue: [cy, uma], until: '2026-12-19T11:00:00Z' })

    // A rule about customer mail decides instead: one that asks each time keeps asking, one that lets it go is the yes.
    const rule = extra => ({ ...autonomousPolicy(), rules: [...autonomousPolicy().rules, { id: 'mail', class: 'external', ...extra }] })
    await agent.adopt(rule({ do: 'approval', approver: ['role:owner'], wait: 'PT1H' }))
    const hal = await bill('Hal'), ivy = await bill('Ivy')
    for (const row of [hal, ivy]) {
      const each = await held(BILL, { invoice: row.invoice })
      assert.equal(each.shown.standing, false)
      if (row === hal) assert.equal((await decide(each, 'approve')).state, 'executed')
    }
    assert.deepEqual([mailsTo(hal.email).length, mailsTo(ivy.email).length], [1, 0])
    await agent.adopt(rule({ do: 'autonomous' }))
    assert.equal((await sent(BILL, { invoice: ivy.invoice })).status, 'accepted')

    // Where the owner has Nectar mail bills at issue, that is the one mail. Turned off again, the agent is told who can change it.
    const atIssue = async sender => {
      const { revision } = (await api('billing-notices')).settings.find(row => row.kind === 'invoice_issued')
      const { request } = await api('billing.notice.configure', { kind: 'invoice_issued', sender, archive_email: '', revision, confirm: 'yes' })
      await h.submit('policy.decide', owner, { request, decision: 'approved', confirm_single: 'yes' }, '/app/settings#policy-changes')
    }
    const factor = await api('mfa.totp.start', {})
    await api('mfa.totp.confirm', { factor: factor.factor, code: totp(factor.secret, Date.parse('2026-12-19T11:00:00Z')) })
    await atIssue('nectar')
    const jo = await bill('Jo')
    await refused(BILL, { invoice: jo.invoice }, 'invoice_mail_queued')
    await h.raw(`/cdn-cgi/local/scheduled?time=${Date.parse('2026-12-19T11:01:00Z')}&cron=${encodeURIComponent('* * * * *')}`)
    await refused(BILL, { invoice: jo.invoice }, 'invoice_already_mailed')
    assert.equal(mailsTo(jo.email).length, 1)
    await atIssue('off')
    const kit = await bill('Kit')
    assert.match(await refused(BILL, { invoice: kit.invoice }, 'invoice_mail_turned_off'), /owner/)
    assert.equal(mailsTo(kit.email).length, 0)
    console.log('Agent mail passed: first bill held, No, yes, sent once; copies, part-paid words, reminders, payment in between, take-back, mail off, each-time policy and the owner’s Today reads')
  } finally { await h.close() }
}
