import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chromium } from '@playwright/test'
import { file } from './harness.mjs'

async function issueInvoice(h, owner, name, language) {
  const date = '2026-09-01'
  const customer = (await h.api('customer.create', owner, {
    external_id: `ar003-${name}`, name, billing_email: `${name}@example.test`, language,
  })).id
  const charges = []
  for (const [amount, description] of [['100.00', 'Implementation'], ['50.00', 'Training']]) {
    charges.push((await h.api('charge.add', owner, { customer, amount, description, taxable: false, effective_date: date })).charge)
  }
  const { id } = await h.api('invoice.manual', owner, { customer, charges, service_date: date })
  await h.api('invoice.approve', owner, { invoice: id, acknowledge: true })
  await h.api('invoice.finalise', owner, { invoice: id, issue_date: date })
  return { customer, invoice: await h.api(`invoices/${id}`, owner) }
}

export async function portalDisputesFlow(h, owner) {
  await h.advanceClock('2026-09-02T12:00:00Z')
  const first = await issueInvoice(h, owner, 'cedar', 'en')
  const second = await issueInvoice(h, owner, 'elm', 'es-US')
  await h.advanceClock('2026-10-02T12:00:00Z')
  const { id, lines } = first.invoice
  const invoicePath = `/portal/invoices/${id}`
  const operatorPath = `/app/cadences?invoice=${id}`
  const financeEmail = 'dispute-finance@example.test'
  const accountantEmail = 'dispute-accountant@example.test'
  await h.api('access.give', owner, { email: financeEmail, name: 'Dispute reviewer', role: 'finance' })
  const { id: accountantId } = await h.api('access.give', owner, { email: accountantEmail, name: 'Dispute reader', role: 'accountant' })
  const collectionsEmail = 'dispute-collections@example.test'
  await h.api('access.give', owner, { email: collectionsEmail, name: 'Collections', role: 'collections' })
  const finance = await h.signIn(financeEmail, { requested: true })
  const accountant = await h.signIn(accountantEmail, { requested: true })
  const collections = await h.signIn(collectionsEmail, { requested: true })
  assert.equal((await h.api('notifications', owner)).preferences.disputes, false, 'Dispute alerts default off')
  for (const who of [finance, accountant, collections]) await h.api('notification.preferences', who, { disputes: true, mentions: true })
  await h.api('portal.configure', owner, { hosts: [h.origin], parents: [] })
  const issueSession = customer => h.api('portal.session.issue', owner, { customer, origin: h.origin, audience: 'hosted' })
  const firstSession = await issueSession(first.customer)
  const secondSession = await issueSession(second.customer)
  const portalPath = (path, session = firstSession) => `${path}?session=${encodeURIComponent(session.token)}`
  const action = `${invoicePath}/disputes`
  const reason = 'The implementation hours differ from the signed order.'
  const outcome = 'We verified the hours and sent a copy of the signed order.'
  const body = { line: lines[0].id, amount_cents: 4000, reason }

  assert.match(await h.page(portalPath(invoicePath)), /Submit line dispute/)
  assert.match(await h.page(portalPath(`/portal/invoices/${second.invoice.id}`, secondSession)), /Enviar disputa de línea/)
  assert.equal((await h.raw(action, { body })).status, 401)
  assert.equal((await h.raw(portalPath(action), { body, headers: { origin: 'https://elsewhere.example' } })).status, 403)
  assert.equal((await h.raw(portalPath(action, secondSession), { body })).status, 404)
  assert.equal((await h.raw(portalPath(action), { body: { ...body, line: second.invoice.lines[0].id } })).status, 404)
  assert.equal((await h.raw(portalPath(action), { body: { ...body, amount_cents: 10001 } })).status, 409)

  const start = h.mails.length
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
  const browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox'] })
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    await page.goto(h.origin + portalPath(invoicePath))
    await page.getByLabel('Invoice line').selectOption(body.line)
    await page.getByLabel('Disputed amount (USD)').fill('40.00')
    await page.getByLabel('Reason for dispute').fill(reason)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    const [submitted] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === action),
      page.getByRole('button', { name: 'Submit line dispute' }).click(),
    ])
    assert.equal(submitted.status(), 303)
    assert.ok(submitted.headers().location === portalPath(invoicePath), 'The form returns to the same signed invoice')
    await page.getByText('Awaiting finance review').waitFor()
  } finally { await browser.close() }
  assert.equal((await h.raw(portalPath(action), { body })).status, 409, 'A replay creates no duplicate request')
  assert.match(await h.page(portalPath(invoicePath)), /Awaiting finance review/)
  assert.doesNotMatch(await h.page(portalPath(invoicePath, secondSession), undefined, 404), /Implementation|Awaiting finance review/)

  const report = () => h.api('cadences', finance)
  const balances = async () => {
    const row = (await report()).invoices.find(row => row.id === id)
    return [row.balanceCents, row.disputedCents, row.collectibleCents]
  }
  const pending = (await report()).disputeRequests
  assert.equal(pending.length, 1)
  assert.deepEqual([pending[0].invoice_id, pending[0].line_id, pending[0].amount_cents, pending[0].reason], [id, body.line, 4000, reason])
  const dispute = pending[0].id
  const disputeHref = `/app/invoices/${id}#dispute-${dispute}`
  const emails = h.mails.slice(start)
  assert.deepEqual(emails.flatMap(mail => [mail.to].flat()), [financeEmail], 'Only the opted-in reviewer is emailed')
  assert.match(emails[0].text, /Customer invoice dispute opened/)
  assert.ok(emails[0].text.includes(disputeHref))
  assert.ok(!emails[0].text.includes(reason))
  const delivery = (await h.api('notifications', finance)).deliveries.find(row => row.event === 'disputes' && row.subject === dispute)
  assert.deepEqual([delivery.href, delivery.status, delivery.provider_ref], [disputeHref, 'accepted', `test-${start + 1}`])
  assert.equal((await h.raw(`/app/invoices/${id}`)).status, 303)
  assert.match(await h.page(`/app/invoices/${id}`, finance), new RegExp(`id="dispute-${dispute}"`))
  assert.deepEqual(await balances(), [15000, 0, 15000])
  assert.match(await h.page(operatorPath, finance), /Hold disputed amount/)
  await h.api('cadence.dispute.hold', accountant, { dispute }, 403)
  await h.api('cadence.dispute.hold', collections, { dispute }, 403)
  await h.api('cadence.resolve', collections, { dispute, outcome }, 403)

  const noteStart = h.mails.length
  const internal = 'Finance compared the signed contract with the hours in the usage log.'
  const fields = { kind: 'dispute', record: dispute }
  await h.api('note.add', accountant, { ...fields, body: internal }, 403)
  const editor = await h.submit('note.add', finance, { ...fields, body: internal, mention: [accountantId, accountantId] }, disputeHref)
  assert.equal(editor.searchParams.get('error'), null)
  assert.equal(editor.hash, `#dispute-${dispute}`)
  const mentionMails = h.mails.slice(noteStart)
  assert.deepEqual(mentionMails.flatMap(mail => [mail.to].flat()), [accountantEmail])
  assert.ok(mentionMails[0].text.includes(internal) && mentionMails[0].text.includes(disputeHref))
  const savedNotes = await h.api(`notes/dispute/${dispute}`, accountant)
  assert.deepEqual(savedNotes.map(note => [note.record_id, note.author, note.body, note.mentions[0].status]), [[dispute, financeEmail, internal, 'accepted']])
  assert.ok(Number.isSafeInteger(savedNotes[0].created_at))
  await h.api('note.add', finance, { ...fields, body: 'Editing is refused', id: savedNotes[0].id }, 400)
  const followUp = 'Finance attached the review to the customer record.'
  await h.api('note.add', finance, { ...fields, body: followUp })
  assert.deepEqual((await h.api(`notes/dispute/${dispute}`, accountant)).map(note => note.body), [internal, followUp])
  const customer = await h.api(`customers/${first.customer}`, accountant)
  assert.equal(customer.billingRecord.invoiceDisputes[0].id, dispute)
  assert.deepEqual(customer.notes.map(note => note.body), [internal, followUp])
  assert.match(await h.page(`/app/customers/${first.customer}`, accountant), /Customer invoice disputes/)
  const exportFile = await h.raw('/app/exports/customers.csv', { cookie: accountant })
  assert.equal(exportFile.status, 200)
  const customerCsv = await exportFile.text()
  assert.ok(customerCsv.includes('invoice_disputes_json') && customerCsv.includes(dispute) && customerCsv.includes(internal))
  const held = await h.submit('cadence.dispute.hold', finance, { dispute }, operatorPath)
  assert.equal(held.searchParams.get('error'), null)
  assert.deepEqual(await balances(), [15000, 4000, 11000])
  const { notice } = await h.api('reminder.prepare', finance, { customer: first.customer })
  assert.equal((await h.api('notices', finance)).find(row => row.id === notice).balance_cents, 11000)
  assert.match(await h.page(portalPath(invoicePath)), /Disputed amount on hold/)
  await h.api('cadence.dispute.hold', finance, { dispute }, 409)

  const reviewed = await h.submit('cadence.resolve', finance, { dispute, outcome }, operatorPath)
  assert.equal(reviewed.searchParams.get('error'), null)
  assert.deepEqual(await balances(), [15000, 0, 15000])
  const resolvedPage = await h.page(portalPath(invoicePath))
  assert.match(resolvedPage, /Resolved/)
  assert.ok(resolvedPage.includes(outcome))
  assert.ok(!resolvedPage.includes(financeEmail))
  assert.ok(!resolvedPage.includes(internal))
  assert.ok(!(await h.page(portalPath(invoicePath, secondSession), undefined, 404)).includes(outcome))

  const duplicateBody = { ...body, line: lines[1].id }
  const requests = await Promise.all([h.raw(portalPath(action), { body: duplicateBody }), h.raw(portalPath(action), { body: duplicateBody })])
  assert.deepEqual(requests.map(response => response.status).sort(), [200, 409])
  const another = requests.find(response => response.ok)
  const { id: closed } = await another.json()
  await h.api('cadence.resolve', finance, { dispute: closed, outcome: 'Closed after reviewing the training receipt.' })
  assert.deepEqual(await balances(), [15000, 0, 15000])
  assert.match(await h.page(portalPath(invoicePath)), /Closed after reviewing the training receipt/)

  const audit = (await h.api('audit', owner)).filter(row => row.subject === id)
  const trail = audit.filter(row => JSON.parse(row.detail).dispute === dispute)
  assert.deepEqual(Object.fromEntries(trail.map(row => [row.action, row.actor])), {
    'cadence.dispute.request': `customer:${first.customer}`,
    'cadence.dispute.open': financeEmail,
    'cadence.dispute.resolve': financeEmail,
  })

  const settled = second.invoice.id, settledLine = second.invoice.lines[0].id
  const privateDispute = await h.api('cadence.dispute', finance, { invoice: settled, line: settledLine, amount_cents: 100, reason: 'Internal-only discrepancy' })
  await h.api('cadence.resolve', finance, { dispute: privateDispute.dispute, outcome: 'Internal-only review' })
  const { payment } = await h.api('payment.record', finance, { customer: second.customer, amount: '150.00', received_on: '2026-10-02', method: 'bank_transfer', reference: 'AR003-SETTLED' })
  await h.api('payment.allocate', finance, { payment, invoice: settled, amount: '150.00' })
  const settledPath = `/portal/invoices/${settled}`
  const settledReason = 'El recibo de capacitación tiene un importe distinto.'
  const settledOutcome = 'Revisamos el importe y confirmamos el pago.'
  const settledRequest = await h.raw(portalPath(`${settledPath}/disputes`, secondSession), { body: { ...body, line: settledLine, reason: settledReason } })
  assert.equal(settledRequest.status, 200)
  const { id: settledDispute } = await settledRequest.json()
  await h.api('cadence.dispute.hold', finance, { dispute: settledDispute }, 409)
  await h.api('cadence.resolve', finance, { dispute: settledDispute, outcome: settledOutcome })
  const settledPage = await h.page(portalPath(settledPath, secondSession))
  assert.match(settledPage, /Revisamos el importe y confirmamos el pago/)
  assert.doesNotMatch(settledPage, /Internal-only/)
  const erasedNote = 'Private dispute note on the settled invoice.'
  await h.api('note.add', finance, { kind: 'dispute', record: settledDispute, body: erasedNote })
  const erasure = await h.api('erasure.request', owner, { customer: second.customer })
  await h.api('erasure.verify', owner, { request: erasure.id, reason: 'Owner verified the dispute customer', evidence: file('identity.txt', 'Synthetic identity evidence', 'text/plain') })
  await h.api('erasure.approve', owner, { request: erasure.id, confirm: true })
  await h.page(portalPath(settledPath, secondSession), undefined, 401)
  await h.api(`notes/dispute/${settledDispute}`, finance, undefined, 404)
  await h.assertStorageExcludes([settledReason, settledOutcome, erasedNote])
  assert.match(await h.page(portalPath(invoicePath)), /Resolved/, 'The other customer retains their dispute history')
}
