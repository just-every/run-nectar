// One month with a customer who already exists: a saved card the customer never
// allowed to be charged, extra work, and a one-time purchase. Each is one
// customer, one bill and one payment. Runs inside the first-customer journey.
import assert from 'node:assert/strict'

const oneOff = (customer, reference, amount) => ({ one_off_invoice: true, reference, customer, lines: [{ description: `Synthetic ${reference}`, amount, taxable: false }], due_date: '2026-11-30' })

/** Opens an invoice pay page as the public does: nobody signs in or types who they are. */
async function openPage(h, link, label = {}) {
  const shown = await (await h.raw(`/pay-links/${link}`, { headers: { accept: 'application/json' } })).json()
  const terms = { language: 'en', offer_hash: shown.offerHash, attempt_token: shown.attemptToken, confirm: true, ...label }
  const response = await h.raw(`/pay-links/${link}/start`, { body: terms }), body = await response.json()
  assert.equal(response.status, 201, JSON.stringify(body))
  const cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  return { id: body.id, url: body.url, cookie, finish: () => h.raw(`/pay-links/attempts/${body.id}/finish`, { cookie, body: { confirm: true } }).then(async done => ({ code: done.status, ...await done.json() })) }
}

async function billed(api, decide, customer, reference, amount) {
  const proposal = await api('proposal.create', { kind: 'amendment', title: reference, payload: oneOff(customer, reference, amount) })
  await decide(proposal.id)
  return (await api(`proposals/${proposal.id}`)).invoiceState.id
}
const pagePayload = invoice => ({ kind: 'amendment', title: 'Pay page', payload: { payment_link: true, invoice } })

export async function existingCustomerFlow(h, owner, { api, decide, read, edge, plan, offer, visit, now }) {
  const own = (path, body, code) => h.api(path, owner, body, code), count = async table => (await h.database.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first()).n
  const takeCard = page => { edge.sessions.get(page.id).charge.created = Date.parse(now) / 1000; edge.complete(page.id) }
  // The box is optional and says what it permits. The customer leaves it empty.
  assert.match(await (await h.raw(`/pay-links/${plan}`)).text(), /name="make_default"> Optional: the business may charge this saved card for my later invoices/)
  const joining = await visit(plan, 'club@example.test'); edge.complete(joining.attempt)
  const { customer } = await joining.finish()

  // The agent reads this before it promises a charge, and the refusal says the same.
  const card = await read('nectar.customer.card', { customer })
  assert.deepEqual([card.state, card.last4], ['saved_not_chosen', null]); assert.match(card.next, /Do not promise a charge/)
  assert.equal((await api(`customers/${customer}/saved-card`)).state, 'saved_not_chosen')
  const work = await billed(api, decide, customer, 'EXTRA-WORK', '120.00'), writes = edge.writes.length
  const refused = await own('collection.prepare', { invoice: work }, 409)
  assert.deepEqual([refused.error, refused.detail], ['stripe_saved_card_required', { card: 'saved_not_chosen' }])
  assert.match(refused.next, /"payment_link":true,"invoice":"INVOICE_ID"/)

  // The way it names works: a page for that invoice, approved by the owner, paid once by the customer.
  assert.equal((await api('proposal.create', { ...pagePayload(work), payload: { ...pagePayload(work).payload, amount: '1.00' } }, 400)).error, 'unexpected_input')
  const page = await api('proposal.create', pagePayload(work))
  assert.equal(page.impact.offer.terms.totalCents, 12000)
  await api('proposal.decide', { proposal: page.id, decision: 'approved' }, 403)
  const { link } = await decide(page.id), before = [await count('nc_customers'), await count('nc_payments')]
  const html = await (await h.raw(`/pay-links/${link}`)).text(), json = await (await h.raw(`/pay-links/${link}`, { headers: { accept: 'application/json' } })).text()
  assert.match(html, /USD 120\.00/); assert.doesNotMatch(html, /name="billing_email"|name="make_default"/)
  for (const shown of [html, json]) assert.doesNotMatch(shown, new RegExp(`club@example\\.test|${customer}|Buyer`), 'The public page never says whose invoice it is')
  // The page keeps the source the link was sent with, and still takes nothing about who pays.
  assert.match(await (await h.raw(`/pay-links/${link}?utm_source=ads.example&utm_campaign=search&note=x`)).text(), /name="attempt_token"[^>]*><input type="hidden" name="utm_source" value="ads\.example"><input type="hidden" name="utm_campaign" value="search">\s*<p>/)
  const paying = await openPage(h, link, { utm_source: 'ads.example', utm_campaign: 'search' }), late = await openPage(h, link)
  const kept = async id => (await h.database.prepare('SELECT join_source_json AS label FROM nc_payment_link_attempts WHERE id=?').bind(id).first()).label
  assert.deepEqual([JSON.parse(await kept(paying.id)), await kept(late.id)], [{ source: 'ads.example', medium: null, campaign: 'search' }, null])
  const waiting = await (await h.raw(`/pay-links/attempts/${paying.id}`, { cookie: paying.cookie })).text()
  assert.match(waiting, /Your payment is not confirmed yet/); assert.doesNotMatch(waiting, /signup/i, 'Somebody paying a bill signs up for nothing')
  takeCard(paying)
  const paid = await paying.finish()
  assert.deepEqual([paid.code, paid.status, paid.customer, paid.invoice], [200, 'complete', null, work], JSON.stringify(paid))
  assert.equal((await paying.finish()).payment, paid.payment, 'A repeated return finds the same payment')
  assert.doesNotMatch(await (await h.raw(`/pay-links/attempts/${paying.id}`, { cookie: paying.cookie })).text(), /club@example\.test|Buyer/)
  const state = (await api(`proposals/${page.id}`)).paymentLink
  assert.deepEqual([state.status, state.signups.find(row => row.payment).customer], ['paid', customer])
  assert.equal((await h.raw(`/pay-links/${link}`, { headers: { accept: 'application/json' } })).status, 409, 'A paid invoice takes no second payment')
  assert.notEqual((await late.finish()).status, 'complete')
  assert.equal((await api('proposal.create', pagePayload(work), 409)).error, 'native_collectible_balance_required')
  const estimate = await api('invoice.refund.preview', { invoice: work, amount: '20.00', destination: 'original' })
  assert.deepEqual([estimate.amountCents, estimate.stripe.refundableCents], [2000, 12000], 'Money paid on the page can go back like any card payment')

  // The same customer buys once. The agent is told before it sends a link that would create a second customer.
  const seat = await api('proposal.create', { kind: 'amendment', title: 'Seat', payload: { payment_link: true, name: 'Seat', kind: 'one_time', amount: '50.00', description: 'Seat', taxable: false } })
  assert.match(seat.impact.offer.existingCustomer, /always creates a new customer.*one_off_invoice/)
  const bought = await billed(api, decide, customer, 'SEAT', '50.00'), sale = await openPage(h, (await decide((await api('proposal.create', pagePayload(bought))).id)).link)
  takeCard(sale)
  assert.equal((await sale.finish()).status, 'complete')
  assert.deepEqual([await count('nc_customers'), await count('nc_payments')], [before[0], before[1] + 2], 'No second customer, and one payment for each bill')
  const { ledger } = await own(`customers/${customer}`)
  assert.deepEqual([ledger.payments.length, ledger.paidCents, ledger.balanceCents], [2, 17000, 0])
  assert.equal(edge.writes.length, writes, 'The saved card was never charged')
  assert.equal((await read('nectar.customer.card', { customer })).state, 'saved_not_chosen', 'Paying a bill chooses no card')

  // A customer who was here before Nectar has a card in Stripe that Nectar cannot know of. The agent learns
  // who connects the two and where, so that nobody charges the card in Stripe and leaves the bill open here.
  const longtime = (await own('customer.create', { external_id: 'longtime', name: 'Longtime Club', billing_email: 'longtime@example.test' })).id
  const unconnected = await read('nectar.customer.card', { customer: longtime })
  assert.equal(unconnected.state, 'none'); assert.match(unconnected.next, /not connected to this customer in Stripe.*next issued bill/s)
  const open = await billed(api, decide, longtime, 'LONGTIME', '80.00')
  const { next } = await read('nectar.customer.card', { customer: longtime }), path = next.match(/https?:\/\/[^/]+(\/app\/invoices\/[\w-]+)#collection/)?.[1]
  assert.equal(path, `/app/invoices/${open}`, next)
  assert.match(await h.page(path, owner), /id="collection".*\/app\/do\/collection\.customer\.bind/s)
  await own('invoice.void', { invoice: open, basis: (await own(`invoices/${open}`)).source_fingerprint, reason: 'Raised in error', confirm: true })

  // A second signup is refused in public without a reason. Only the agent that prepared the link reads whose address it was.
  const second = await visit(plan, 'club@example.test'); edge.complete(second.attempt)
  await second.finish(409)
  const entry = (await api(`proposals/${offer}`)).paymentLink.signups.find(row => row.id === second.attempt)
  assert.deepEqual([entry.refused, entry.existingCustomer], ['existing_customer', customer]); assert.match(entry.next, /one_off_invoice/)
}

/** Live pages hold the money first, so two people paying one invoice at the same moment are charged once. */
export async function sharedInvoicePageFlow(h, { api, decide, customer, pay, sweep, intents }) {
  const invoice = await billed(api, decide, customer, 'LIVE-WORK', '60.00')
  const { link } = await decide((await api('proposal.create', pagePayload(invoice))).id), pages = [await openPage(h, link), await openPage(h, link)]
  for (const page of pages) pay(page.url)
  const answers = await Promise.all([...pages.map(page => page.finish()), sweep()]); await sweep()
  assert.deepEqual(intents(pages.map(page => page.url)), [['canceled', 0], ['succeeded', 6000]], JSON.stringify(answers))
  assert.deepEqual([(await api(`invoices/${invoice}`)).balanceCents, (await h.database.prepare('SELECT COUNT(*) AS n FROM nc_allocations WHERE invoice_id=?').bind(invoice).first()).n], [0, 1])
}
