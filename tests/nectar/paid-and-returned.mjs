// After the first sale: a buyer asks for the invoice they paid, and another is
// refunded and leaves. The agent proposes, one person approves, and neither
// asks for money twice nor gives it back twice. Runs inside the first-customer
// journey, with its card edge.
import assert from 'node:assert/strict'
import { applyPolicy } from './policy-helper.mjs'
import { totp } from './mfa.mjs'

const now = '2026-10-27T17:00:00Z'

export async function paidAndReturnedFlow(h, owner, { agent, edge, link, visit, factor }) {
  const own = (path, body, status) => h.api(path, owner, body, status)
  const propose = (title, payload, status) => agent('proposal.create', { kind: 'amendment', title, payload }, status)
  const approve = (proposal, status) => own('proposal.decide', { proposal, decision: 'approved' }, status)
  const tick = async (at = now) => assert.equal((await h.raw(`/cdn-cgi/local/scheduled?time=${Date.parse(at)}&cron=${encodeURIComponent('* * * * *')}`)).status, 200)
  const mailed = () => h.mails.filter(mail => mail.attachments?.some(file => file.filename === 'invoice.pdf'))
  const invoiceMail = async sender => applyPolicy(h, owner, 'billing.notice.configure', { kind: 'invoice_issued', sender, archive_email: '', confirm: 'yes',
    revision: (await own('billing-notices')).settings.find(row => row.kind === 'invoice_issued').revision })

  const buyers = {}
  for (const name of ['copy', 'leaver', 'stayer']) {
    // Each buyer ticks the default-card box, so the owner can later charge the saved card.
    const buyer = await visit(link, `${name}@example.test`, { make_default: true })
    edge.complete(buyer.attempt)
    buyers[name] = await buyer.finish()
  }
  await h.advanceClock(now)
  await own('mfa.verify', { code: totp(factor.secret, Date.parse(now)) })
  await invoiceMail('nectar')
  const run = await own('billrun.prepare', { period: '2026-10' }), drafts = (await own(`runs/${run.id}`)).invoices
  for (const buyer of Object.values(buyers)) {
    buyer.invoice = drafts.find(row => row.subscription_id === buyer.subscription).id
    await own('invoice.approve', { invoice: buyer.invoice, acknowledge: true })
    await own('invoice.finalise', { invoice: buyer.invoice, issue_date: '2026-10-27' })
  }
  const collect = async ({ invoice }) => own('collection.confirm', (await own('collection.prepare', { invoice })).instructions.confirm)
  const { copy, leaver, stayer } = buyers

  // One buyer's card is charged before the invoice email leaves; the email that goes out is a paid invoice.
  await collect(stayer)
  await tick()
  const first = to => mailed().find(mail => mail.to.includes(to))
  assert.equal(mailed().length, 3)
  assert.match(first('stayer@example.test').text, /It is paid, and you owe nothing/)
  assert.match(first('copy@example.test').text, /, due /)
  assert.equal((await propose('Too early', { invoice_copy: true, invoice: copy.invoice }, 409)).error, 'paid_invoice_required')
  await collect(copy); await collect(leaver)

  const asked = await propose('Copy of a paid invoice', { invoice_copy: true, invoice: copy.invoice })
  assert.deepEqual([asked.impact.copy.recipient, asked.impact.copy.owedCents, asked.impact.copy.addressOnRecord], ['copy@example.test', 0, true])
  assert.match(await h.page(`/app/proposals/${asked.id}`, owner), /asks for no payment and starts no reminder/)
  const elsewhere = await propose('Copy for a bookkeeper', { invoice_copy: true, invoice: copy.invoice, recipient: 'books@example.test' })
  assert.match(await h.page(`/app/proposals/${elsewhere.id}`, owner), /not on the customer’s record/)
  assert.equal(mailed().length, 3, 'A proposal mails nobody')
  await agent('proposal.decide', { proposal: asked.id, decision: 'approved' }, 403)
  const answers = await Promise.all([0, 1].map(() => h.raw('/api/nectar/proposal.decide', { cookie: owner, body: { proposal: asked.id, decision: 'approved' } })))
  assert.equal(answers.filter(answer => answer.status === 200).length, 1)
  assert.equal(mailed().length, 4, 'One approval is one email')
  const sent = mailed().at(-1)
  assert.deepEqual([sent.to, /^Paid invoice /.test(sent.subject)], [['copy@example.test'], true])
  assert.doesNotMatch(sent.text, /How to pay|, due |\/pay-links\//)
  const page = await h.page(sent.text.match(/https?:\/\/[^/\s]+(\/invoice-delivery\/\S+)/)[1])
  assert.match(page, /Paid\. Nothing is owed on this invoice\./)
  assert.equal((await agent(`proposals/${asked.id}`)).delivery.status, 'accepted', 'The agent reads what the mail service answered')
  assert.equal((await approve(elsewhere.id, 409)).error, 'proposal_stale', 'Another send came first, so the second copy is asked for again')
  assert.equal((await propose('Again', { invoice_copy: true, invoice: copy.invoice }, 409)).error, 'invoice_delivery_recipient_unchanged')

  // Money back, then the plan ends. Only a settled, whole return ends it with nothing more to credit.
  const refund = async ({ invoice }, amount) => {
    const [line] = (await agent(`invoices/${invoice}`)).lines
    const asked = await propose(`Refund ${amount}`, { invoice_refund: true, invoice, amount, destination: 'original', reason: 'Asked for the money back', explanation: 'As agreed.', subject: 'Your refund', body: `We refunded USD ${amount}.`,
      citations: [{ line_id: line.id, source: `/app/invoices/${invoice}/lines/${line.id}`, quote: line.description }] })
    return approve(asked.id)
  }
  const end = ({ subscription }, status) => propose('End now', { subscription_cancel: true, subscription, mode: 'immediate', reason: 'Refunded and leaving' }, status)
  edge.loseNextRefund()
  const unsure = await refund(leaver, '49.00')
  assert.equal(unsure.refundStatus, 'uncertain')
  assert.equal((await end(leaver, 409)).error, 'cancellation_source_already_adjusted', 'A refund without an answer is not a full refund, and earns no second credit')
  await own('invoice.refund.reconcile', { refund: unsure.refund })
  // The row that a signed processor event leaves for a card dispute.
  const dispute = status => h.database.prepare(`INSERT INTO nc_processor_objects(account_ref,object_ref,kind,customer_id,invoice_id,status,amount_cents,currency,observed_at)
    VALUES('acct_link_test','dp_synthetic','dispute',?,?,?,4900,'USD',?) ON CONFLICT DO UPDATE SET status=excluded.status`).bind(leaver.customer, leaver.invoice, status, Date.parse(now)).run()
  await dispute('needs_response')
  assert.equal((await end(leaver, 409)).error, 'cancellation_source_already_adjusted', 'An open dispute is not a full refund')
  await dispute('won')
  const ending = await end(leaver), { cancellation } = ending.impact
  assert.deepEqual([cancellation.endDate, cancellation.items.length, cancellation.returned.map(row => [row.invoice, row.totalCents, row.refunds.map(item => item.amountCents)])],
    ['2026-10-27', 1, [[leaver.invoice, 4900, [4900]]]])
  const review = await h.page(`/app/proposals/${ending.id}`, owner)
  assert.match(review, /Already returned/); assert.match(review, /sends no further refund and issues no credit/)
  await dispute('under_review')
  assert.equal((await approve(ending.id, 409)).error, 'proposal_stale', 'A dispute that opens before approval stops it')
  await dispute('won')
  await approve(ending.id)

  await refund(stayer, '20.00')
  const refused = await end(stayer, 409)
  assert.equal(refused.error, 'cancellation_source_already_adjusted'); assert.match(refused.next, /term_end/)

  const left = await own(`invoices/${leaver.invoice}`)
  assert.deepEqual([left.balanceCents, left.credits.map(note => note.amount_cents), left.refunds.map(row => row.delivery)], [0, [4900], ['sent']], 'Ending adds no credit and keeps the history')
  const renews = async ({ subscription }) => (await h.database.prepare("SELECT COUNT(*) n FROM nc_renewal_terms WHERE subscription_id=? AND status='active' AND cancelled_at IS NULL").bind(subscription).first()).n
  assert.deepEqual(await Promise.all([copy, leaver, stayer].map(renews)), [1, 0, 1], 'Only the plan that ended stops renewing')
  assert.equal((await own(`subscriptions/${leaver.subscription}`)).end_date, '2026-10-27')
  const count = h.mails.length
  await tick()
  assert.equal(h.mails.length, count, 'No reminder follows')
  await invoiceMail('off')
  console.log('After the sale: paid invoice copy, full refund and immediate end, part refund kept, no second charge, credit or mail passed')
}
