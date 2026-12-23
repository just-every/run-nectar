// Money is counted once where the invoice pay page meets the rest of the books: a
// bank statement, a void, a credit, a part payment, a refund, the processor's own
// events and payouts, Pantry, and a bill made from a signed offer.
import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import en from '../../src/nectar/locales/en.json' with { type: 'json' }
import { accessToken } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { pairedAgent } from './billing-summary.mjs'
import { firstCustomerEdge } from './first-customer.mjs'
import { totp } from './mfa.mjs'
import { pantryEdge } from './sales-ledger.mjs'

const start = '2026-11-02T18:00:00Z', at = Date.parse(start)
const signingSecret = 'whsec_page', pantryKey = 'synthetic-pantry-token'
/** What the box said before this release. */
const OLDER_WORDS = 'Also make this saved card my default payment method. This does not authorize a debit.'
let stripe, pantry

/** A payment page only holds the money until Nectar takes it, as the real one does. */
function heldPageEdge() {
  const links = firstCustomerEdge(() => at / 1000), events = new Map(), dashboard = new Map()
  let down = false
  const page = test => [...links.sessions.values()].find(test)
  const emit = (type, object) => {
    const row = { object: 'event', id: `evt_synthetic_${events.size + 1}`, type, livemode: false, created: at / 1000, data: { object: structuredClone(object) } }
    events.set(row.id, row); return row
  }
  const fetch = async request => {
    const url = new URL(request.url), path = url.pathname.slice(3)
    if (url.hostname !== 'api.stripe.com') return links.fetch(request)
    if (path.startsWith('/events/')) return Response.json(events.get(path.split('/').at(-1)))
    const made = dashboard.get(path.split('/').at(-1))
    if (request.method === 'GET' && made) return Response.json(made)
    if (request.method === 'GET' && path === '/refunds') {
      const data = [...dashboard.values()].filter(row => row.object === 'refund' && row.charge === url.searchParams.get('charge'))
      if (data.length) return Response.json({ object: 'list', has_more: false, data })
    }
    const move = request.method === 'POST' && path.match(/^\/(payment_intents|checkout\/sessions)\/([^/]+)\/(capture|cancel|expire)$/)
    if (!move) return links.fetch(request)
    const refused = () => Response.json({ error: { code: 'synthetic_unexpected_state' } }, { status: 400 })
    if (move[3] === 'expire') {
      const row = page(value => value.session.id === move[2])
      if (row.session.status !== 'open') return refused()
      Object.assign(row.session, { status: 'expired', payment_intent: null })
      return Response.json(row.session)
    }
    if (down) throw new Error('Synthetic processor outage')
    const { intent, charge } = page(value => value.intent?.id === move[2])
    if (intent.status !== 'requires_capture') return refused()
    if (move[3] === 'capture') { Object.assign(intent, { status: 'succeeded', amount_received: intent.amount }); Object.assign(charge, { captured: true, amount_captured: intent.amount }) }
    else Object.assign(intent, { status: 'canceled', amount_received: 0 })
    return Response.json(intent)
  }
  return {
    ...links, fetch,
    down: value => { down = value },
    /** The buyer gave a card on the page. Nothing is taken yet. */
    hold: id => {
      links.complete(id)
      const { session, intent, charge } = links.sessions.get(id)
      session.payment_status = 'unpaid'
      Object.assign(intent, { status: 'requires_capture', amount_received: 0, amount_capturable: intent.amount })
      Object.assign(charge, { captured: false, amount_captured: 0, created: at / 1000 })
    },
    taken: id => links.sessions.get(id).intent.amount_received,
    pageStatus: id => links.sessions.get(id).session.status,
    event: (type, id, object) => emit(type, links.sessions.get(id)[object]),
    /** A person sends the whole charge back from the processor's own screen. */
    refundThere: id => {
      const { intent, charge } = links.sessions.get(id)
      Object.assign(charge, { amount_refunded: charge.amount, refunded: true })
      const refund = { object: 'refund', id: 're_dashboard_1', charge: charge.id, payment_intent: intent.id, status: 'succeeded', amount: charge.amount, currency: 'usd', created: at / 1000, livemode: false, balance_transaction: 'txn_dashboard_1' }
      dashboard.set(refund.id, refund)
      dashboard.set(refund.balance_transaction, { object: 'balance_transaction', id: refund.balance_transaction, type: 'refund', source: refund.id, amount: -charge.amount, fee: 0, net: -charge.amount, currency: 'usd', status: 'available', created: at / 1000, available_on: at / 1000 })
      return emit('refund.created', refund)
    },
  }
}

export function harnessOptions() {
  stripe = heldPageEdge(); pantry = pantryEdge(pantryKey)
  pantry.state.currency = 'USD'
  return { localTime: start, stripeFetch: stripe.fetch, stripeSecret: 'synthetic-nectar-1', stripeWebhookSecret: signingSecret,
    pantryFetch: pantry.fetch, settings: { PANTRY_ORIGIN: 'https://pantry.example.test', PANTRY_INTEGRATION_TOKEN: pantryKey } }
}

export async function existingCustomerMoneyFlow(h, owner) {
  const own = (path, body, code) => h.api(path, owner, body, code)
  const factor = await own('mfa.totp.start', {})
  await own('mfa.totp.confirm', { factor: factor.factor, code: totp(factor.secret, at) })
  const key = (await own('credential.issue', { name: 'Existing customer agent', scopes: ['prepare'] })).key
  const api = (path, body, code) => h.api(path, { bearer: key }, body, code)
  const decide = (proposal, extra = {}) => own('proposal.decide', { proposal, decision: 'approved', ...extra })
  const sweep = async () => assert.equal((await h.raw(`/cdn-cgi/local/scheduled?time=${at}&cron=${encodeURIComponent('* * * * *')}`)).status, 200)
  const count = async (sql, ...values) => (await h.database.prepare(sql).bind(...values).first()).n
  const agent = await pairedAgent(h, owner)
  const structured = answer => { assert.equal(errorCode(answer), null, JSON.stringify(answer.body).slice(0, 900)); return answer.result.structuredContent }
  const statement = async (words, amount) => structured(await agent.tool('nectar.statement.record', { content: `Date,Description,Amount\n2026-11-02,${words},${amount}`, idempotency_key: randomUUID() }))

  // An invoice already sent to a customer who already exists.
  let customers = 0
  const bill = async () => {
    const n = ++customers, customer = (await own('customer.create', { external_id: `existing-${n}`, name: `Synthetic Buyer ${n}`, billing_email: `existing-${n}@example.test`, currency: 'USD' })).id
    const { charge } = await own('charge.add', { customer, amount: '100.00', description: 'Work', taxable: false, effective_date: '2026-11-01' })
    const { id } = await own('invoice.manual', { customer, charges: [charge], service_date: '2026-11-01' })
    await own('invoice.approve', { invoice: id, acknowledge: true })
    await own('invoice.finalise', { invoice: id, issue_date: '2026-11-02' })
    return { id, customer, number: (await own(`invoices/${id}`)).number }
  }
  const pageFor = async invoice => {
    const proposal = (await api('proposal.create', { kind: 'amendment', title: 'Pay page', payload: { payment_link: true, invoice } })).id
    return { proposal, link: (await decide(proposal)).link }
  }
  const shown = link => h.raw(`/pay-links/${link}`, { headers: { accept: 'application/json' } })
  const open = async (link, extra = {}) => {
    const offer = await (await shown(link)).json()
    const response = await h.raw(`/pay-links/${link}/start`, { body: { language: 'en', offer_hash: offer.offerHash, attempt_token: offer.attemptToken, confirm: true, ...extra } }), body = await response.json()
    assert.equal(response.status, 201, JSON.stringify(body))
    const cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
    return { id: body.id, finish: async () => { const done = await h.raw(`/pay-links/attempts/${body.id}/finish`, { cookie, body: { confirm: true } }); return { code: done.status, ...await done.json() } } }
  }
  const owed = async invoice => (await own(`invoices/${invoice.id}`)).balanceCents
  const applied = invoice => count('SELECT COUNT(*) AS n FROM nc_allocations WHERE invoice_id=?', invoice.id)
  const linkState = async proposal => (await api(`proposals/${proposal}`)).paymentLink.status
  const basis = async invoice => (await own(`invoices/${invoice.id}`)).source_fingerprint
  const voided = async (invoice, code) => own('invoice.void', { invoice: invoice.id, basis: await basis(invoice), reason: 'Raised in error', confirm: true }, code)
  const credit = invoice => own('credit.issue', { invoice: invoice.id, amount: '100.00', reason: 'Agreed not to charge' })
  const seen = {}

  // 1. Settled from the bank statement while one buyer is still on the page and another has given a card and left.
  const settled = await bill(), settledPage = await pageFor(settled.id), browsing = await open(settledPage.link), gone = await open(settledPage.link)
  stripe.hold(gone.id)
  seen.statementFirst = { recorded: (await statement(`ACH ${settled.number}`, '100.00')).recorded.length }
  await sweep()
  Object.assign(seen.statementFirst, { openPage: stripe.pageStatus(browsing.id), taken: stripe.taken(gone.id), buyer: (await gone.finish()).status === 'complete', owed: await owed(settled), applied: await applied(settled), page: (await shown(settledPage.link)).status })

  // 2. Part paid by bank before the page's money is taken.
  const part = await bill(), partPage = await pageFor(part.id), partBuyer = await open(partPage.link)
  stripe.hold(partBuyer.id)
  await statement(`ACH ${part.number}`, '40.00'); await sweep()
  seen.partPaid = { taken: stripe.taken(partBuyer.id), owed: await owed(part), applied: await applied(part), page: (await shown(partPage.link)).status }

  // 3. Voided with a card already given.
  const wrong = await bill(), wrongPage = await pageFor(wrong.id), wrongBuyer = await open(wrongPage.link)
  stripe.hold(wrongBuyer.id)
  await voided(wrong); await sweep()
  seen.voided = { taken: stripe.taken(wrongBuyer.id), page: (await shown(wrongPage.link)).status, link: await linkState(wrongPage.proposal) }

  // 4. Credited in full. Nobody paid it, and the books say so.
  const free = await bill(), freePage = await pageFor(free.id), freeBuyer = await open(freePage.link)
  stripe.hold(freeBuyer.id)
  const deskCounts = async () => (await (await h.raw('/app/receivables', { cookie: owner })).text()).match(/Dated in \w+: (\d+) invoices?, (\d+) paid, (\d+) open(?:, (\d+) closed without a payment)?/).slice(1).map(n => Number(n ?? 0))
  const counts = await deskCounts()
  await credit(free)
  assert.deepEqual(await deskCounts(), [counts[0], counts[1], counts[2] - 1, counts[3] + 1], 'The page never counts a credited bill as paid')
  seen.credited = { link: await linkState(freePage.proposal) }
  await sweep()
  Object.assign(seen.credited, { taken: stripe.taken(freeBuyer.id), owed: await owed(free), page: (await shown(freePage.link)).status })

  // 5. Nectar claimed the money, but the processor never got the instruction to take it.
  const stuck = []
  for (let n = 0; n < 3; n++) {
    const invoice = await bill(), page = await pageFor(invoice.id), buyer = await open(page.link)
    stripe.hold(buyer.id); stripe.down(true)
    assert.equal((await buyer.finish()).code, 409)
    stripe.down(false)
    stuck.push({ invoice, page, buyer })
  }
  const [waiting, forgiven, halved] = stuck
  assert.equal((await voided(waiting.invoice, 409)).error, 'invoice_collection_unresolved', 'A claimed bill cannot be voided')
  const asked = await statement(`ACH ${waiting.invoice.number}`, '100.00')
  seen.statementDuringClaim = { recorded: asked.recorded.length, why: /online payment/.test(JSON.stringify(asked.questions)) }
  await credit(forgiven.invoice)
  const { payment: cheque } = await own('payment.record', { customer: halved.invoice.customer, currency: 'USD', amount: '40.00', received_on: '2026-11-02', method: 'check', reference: 'cheque-40' })
  await own('payment.allocate', { payment: cheque, invoice: halved.invoice.id, amount: '40.00' })
  await sweep()
  seen.retried = { waiting: [stripe.taken(waiting.buyer.id), await owed(waiting.invoice), await count('SELECT COUNT(*) AS n FROM nc_payments WHERE customer_id=?', waiting.invoice.customer)],
    credited: [stripe.taken(forgiven.buyer.id), await owed(forgiven.invoice), await applied(forgiven.invoice)],
    partPaid: [stripe.taken(halved.buyer.id), await owed(halved.invoice), await applied(halved.invoice)] }

  // 6. A bill from a signed offer, paid on its page and read back by the offer tool.
  const { results: [offered] } = await api('bills.propose', { bills: [{ reference: 'OFFER-9/1/USD/0', source: { agreement: 'OFFER-9', revision: 1, stage: 'Deposit', title: 'Rebrand', signed_on: '2026-10-09' },
    customer: { external_id: 'crm-77', name: 'Synthetic Birch', billing_email: 'ap@example.test' }, currency: 'USD', lines: [{ description: 'Rebrand deposit', amount: '250.00', taxable: false }], total: '250.00', due_date: '2026-11-30' }] })
  await decide(offered.proposal)
  const read = since => api(`billed?since=${since}`)
  const approved = (await read(0)).billed[0]
  const offerPage = await pageFor(approved.invoice.id), offerBuyer = await open(offerPage.link)
  stripe.hold(offerBuyer.id)
  assert.equal((await offerBuyer.finish()).status, 'complete')
  const [record] = (await api('billed?reference=OFFER-9%2F1%2FUSD%2F0')).billed
  assert.deepEqual([record.status, record.balance_cents, record.payments.map(row => row.amount_cents)], ['issued', 0, [25000]], 'The offer tool reads the page payment once')
  await offerBuyer.finish(); await sweep()
  const all = await read(0), since = await read(all.next_since)
  assert.deepEqual([all.billed.map(row => row.payments.length), since.billed.length], [[1], 0])

  // 7. A page payment reaches the books once. Its payout and the processor's events record nothing more.
  const paid = await bill(), paidPage = await pageFor(paid.id), payer = await open(paidPage.link)
  stripe.hold(payer.id)
  const done = await payer.finish()
  assert.equal(done.status, 'complete', JSON.stringify(done))
  const payout = await statement('STRIPE TRANSFER ST-7Q2X', '100.00')
  assert.deepEqual([payout.recorded.length, payout.notCustomerMoney.length], [0, 1], 'A payout is not a second payment')
  const deliver = async event => {
    const body = JSON.stringify(event), time = at / 1000, signature = createHmac('sha256', signingSecret).update(`${time}.${body}`).digest('hex')
    const answer = await h.raw('/api/nectar/stripe/payment-events', { form: body, headers: { 'content-type': 'application/json', 'stripe-signature': `t=${time},v1=${signature}` } })
    assert.equal(answer.status, 200, await answer.text())
  }
  for (const [type, object] of [['payment_intent.succeeded', 'intent'], ['charge.succeeded', 'charge']]) {
    const event = stripe.event(type, payer.id, object)
    await deliver(event); await deliver(event)
  }
  assert.equal(await count('SELECT COUNT(*) AS n FROM nc_payments WHERE customer_id=?', paid.customer), 1)
  assert.equal(errorCode(await agent.tool('nectar.payment.move', { payment: done.payment, to: [{ number: waiting.invoice.number }], reason: 'Wrong bill', idempotency_key: randomUUID() })), 'payment_from_processor')
  const books = async (name, args) => structured(await agent.tool(`nectar.books.${name}`, args, { token: await accessToken(agent, { scope: `books:${name}` }) }))
  // The books hold card money apart from the bank until its payout, and nobody is asked which bank.
  const account = id => pantry.posts.find(post => post.entries.some(entry => entry.id === id)).accounts.bank ?? 'the bank'
  await books('send', { idempotency_key: randomUUID() })
  const transfer = [...pantry.book.values()].find(entry => entry.kind === 'payment' && !entry.reference.startsWith('pi_'))
  assert.deepEqual([account(`payment:${done.payment}`), account(transfer.id)], ['payouts', 'the bank'], transfer.reference)
  const month = await books('check', { from: '2026-11-01', to: '2026-11-02' })
  assert.equal(month.agrees, true, JSON.stringify(month.differences))
  const receipts = [...pantry.book.values()].filter(entry => entry.kind === 'payment')
  assert.equal(receipts.filter(entry => entry.id.includes(done.payment)).length, 1, JSON.stringify(receipts.map(entry => entry.id)))
  assert.equal(receipts.length, await count('SELECT COUNT(*) AS n FROM nc_payments'), 'One receipt in the books for each payment')

  // 8. The page has taken its one payment. Money sent back from the processor's own screen does not
  // make the bill owed again, so the old address never takes it a second time.
  await deliver(stripe.refundThere(payer.id))
  await books('send', { idempotency_key: randomUUID() })
  assert.equal(account([...pantry.book.values()].find(entry => entry.kind === 'refund').id), 'payouts', 'a card refund leaves where the card money lies')
  seen.sentBack = { owed: await owed(paid), oldPage: (await shown(paidPage.link)).status, link: await linkState(paidPage.proposal) }

  // 9. A box ticked under the older words. The card is still chargeable, and the agent is told what the customer read.
  const plan = (await decide((await api('proposal.create', { kind: 'amendment', title: 'Offer', payload: { payment_link: true, name: 'Pro signup', months: 1, auto_renew: true, notice_days: 7, uplift_percent: '0',
    new_product: { code: 'pro', name: 'Pro', description: 'Shared reports', kind: 'flat', unit_amount: '49.00', taxable: false, features: ['reports'], billing_timing: 'advance' } } })).id, { confirm_single: true })).link
  const joiner = await open(plan, { name: 'Synthetic Joiner', billing_email: 'joiner@example.test', address: '10 Synthetic Lane', make_default: true })
  stripe.complete(joiner.id)
  const { customer } = await joiner.finish()
  const card = async () => structured(await agent.tool('nectar.customer.card', { customer }))
  const current = await card()
  await h.database.prepare("UPDATE nc_payment_link_attempts SET consent_json=json_set(consent_json,'$.default',?) WHERE id=?").bind(OLDER_WORDS, joiner.id).run()
  const older = await card()
  seen.consent = { current: current.state, older: older.state, last4: older.last4, quoted: older.next.includes(OLDER_WORDS), rest: (await api(`customers/${customer}/saved-card`)).state }
  assert.notEqual(en['paymentLink.default'], OLDER_WORDS)
  // The latest recorded choice of this card decides, whichever of the three places took it.
  const chosen = await h.database.prepare("SELECT account_ref,customer_ref,json_extract(method_json,'$.methodRef') AS method FROM nc_payment_link_attributions WHERE id=?").bind(joiner.id).first()
  const olderSetup = 'Make the verified payment method my default. This does not authorize a charge.'
  await h.database.prepare(`INSERT INTO nc_hosted_setup_history(id,customer_id,method,method_json,status,consent_json,accepted_at,default_choice,account_ref,customer_ref)
    VALUES('setup-older',?,'card',?,'complete',?,?,1,?,?)`).bind(customer, JSON.stringify({ methodRef: chosen.method }), JSON.stringify({ language: 'en', default: olderSetup }), at + 1000, chosen.account_ref, chosen.customer_ref).run()
  const fromSetup = await card()
  await h.database.prepare(`INSERT INTO nc_portal_method_action_history(id,customer_id,setup_id,account_ref,customer_ref,method_ref,operation,status,created_at,accepted_at)
    VALUES('action-current',?,'setup-older',?,?,?,'default','complete',?,?)`).bind(customer, chosen.account_ref, chosen.customer_ref, chosen.method, at + 2000, at + 2000).run()
  await h.database.prepare("INSERT INTO nc_audit(at,actor,action,subject,detail) VALUES(?,'customer:portal','portal.method.claim','action-current',?)")
    .bind(at + 2000, JSON.stringify({ wording: { language: 'en', text: en['methods.confirm.default'] } })).run()
  assert.deepEqual([fromSetup.state, fromSetup.next.includes(olderSetup), (await card()).state], ['chosen_older_words', true, 'chosen'])

  assert.deepEqual(seen, {
    statementFirst: { recorded: 1, openPage: 'expired', taken: 0, buyer: false, owed: 0, applied: 1, page: 409 },
    partPaid: { taken: 0, owed: 6000, applied: 1, page: 409 },
    voided: { taken: 0, page: 409, link: 'terms_changed' },
    credited: { link: 'terms_changed', taken: 0, owed: 0, page: 409 },
    statementDuringClaim: { recorded: 0, why: true },
    retried: { waiting: [10000, 0, 1], credited: [0, 0, 0], partPaid: [0, 6000, 1] },
    sentBack: { owed: 0, oldPage: 409, link: 'paid' },
    consent: { current: 'chosen', older: 'chosen_older_words', last4: '4242', quoted: true, rest: 'chosen_older_words' },
  })
  console.log('Existing customer money: every crossing counted once.')
}
