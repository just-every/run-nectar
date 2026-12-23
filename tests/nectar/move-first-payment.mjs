// How each moved-in customer pays the first bill here: named before the switch
// and again in the hand-over check, for the owner and for the company's agent.
// Stripe is a fake at the network edge that holds the captured customers' cards.
import assert from 'node:assert/strict'
import { accessToken } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { schemaErrors } from '../../src/modules/agent-door/conformance/schema.mjs'
import { stripeCompany } from '../fixtures/stripe-company.mjs'
import { totp } from './mfa.mjs'

const account = 'acct_Tr_live', scope = 'read.move_check', tool = 'nectar.move.check'

/** Answers a live key with the company's own customers and their default cards, 100 at a time as Stripe does. */
export function cardsEdge(people = stripeCompany().files.customers.data) {
  const customers = [...new Map(people.map(row => [row.id, row])).values()], expired = new Set(), none = new Set(), reads = []
  const method = row => ({ object: 'payment_method', id: row.invoice_settings.default_payment_method, type: 'card', customer: row.id, livemode: true, card: { brand: 'visa', last4: '4242', exp_month: 12, exp_year: expired.has(row.id) ? 2025 : 2030 } })
  const shown = (row, expand) => ({ ...row, invoice_settings: { ...row.invoice_settings, default_payment_method: none.has(row.id) || !row.invoice_settings.default_payment_method ? null : expand ? method(row) : row.invoice_settings.default_payment_method } })
  const edge = { expired, none, reads, silent: false, async fetch(request) {
    const url = new URL(request.url), [, , kind, id] = url.pathname.split('/')
    assert.equal(request.method, 'GET', 'Reading how customers pay writes nothing in Stripe')
    reads.push(kind)
    if (edge.silent) return Response.json({ error: { message: 'Synthetic outage' } }, { status: 500 })
    if (kind === 'account') return Response.json({ object: 'account', id: account, business_profile: { name: 'Tidewell Rota' }, charges_enabled: true, payouts_enabled: true })
    if (kind === 'balance') return Response.json({ object: 'balance', livemode: true, available: [], pending: [] })
    if (kind === 'customers' && !id) {
      const from = customers.findIndex(row => row.id === url.searchParams.get('starting_after')) + 1, limit = Number(url.searchParams.get('limit'))
      return Response.json({ object: 'list', has_more: from + limit < customers.length, data: customers.slice(from, from + limit).map(row => shown(row, url.searchParams.has('expand[]'))) })
    }
    const row = customers.find(row => row.id === id || row.invoice_settings.default_payment_method === id)
    return row ? Response.json(kind === 'customers' ? shown(row) : method(row)) : Response.json({ error: { message: 'No such object' } }, { status: 404 })
  } }
  return edge
}

/** Runs between the check and the switch, with the company's own agent. Returns the look after it. */
export async function firstPaymentFlow(h, owner, { check, edge, instant, agent }) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  const ways = pay => [pay.savedCard.customers, pay.payPage.customers, pay.bankTransfer.customers, pay.withoutAWay], looked = async () => (await api('shadow/check')).howCustomersPay
  const billed = new Map(check.ready.filter(row => row.firstInvoice?.totalCents > 0).map(row => [row.customerId, row])), all = billed.size, stripeOf = new Map((await api('customers')).map(row => [row.id, row]))
  assert.ok(all > 30)

  // Nothing is connected or saved: every customer who owes is named, and the check still lets the owner go on.
  assert.deepEqual([ways(check.howCustomersPay), check.howCustomersPay.withAWay, check.howCustomersPay.nothingDue], [[0, 0, 0, all], 0, 2])
  assert.deepEqual(new Set(check.howCustomersPay.noWay.map(row => row.customerId)), new Set(billed.keys()))
  assert.match(check.howCustomersPay.savedCard.how, /No Stripe account is connected/); assert.equal(edge.reads.length, 0)

  // The company's own live Stripe: its cards are there, and none is chargeable here before the owner links it.
  const noEmail = [...billed.keys()].filter(id => !stripeOf.get(id).billing_email), reached = [...billed.keys()].filter(id => stripeOf.get(id).billing_email)
  assert.equal(noEmail.length, 1)
  const [linked, lapsed, bare] = reached, ref = id => stripeOf.get(id).external_id
  edge.expired.add(ref(lapsed)); edge.none.add(ref(bare))
  await h.setBindings({ STRIPE_BILLING_SECRET: 'sk_live_fakeMove' })
  const connected = await looked()
  assert.deepEqual([ways(connected), connected.cardsToLink.customers], [[0, 0, 0, all], all - 2])
  assert.ok(edge.reads.length < 10, 'A book of cards is read by the page')
  const why = (pay, id) => pay.noWay.find(row => row.customerId === id)
  assert.match(why(connected, lapsed).why, /expired/); assert.match(why(connected, bare).why, /no default card/); assert.match(why(connected, linked).do, /links their Stripe card/)
  const { how, list } = connected.cardsToLink; assert.match(how, /Linking charges nothing/)
  // Who pays Stripe's bills by transfer today may have an old card there: the page shows it, and leaves its box empty.
  const { subscriptions } = stripeCompany().files, byTransfer = id => { const theirs = subscriptions.data.filter(row => row.customer === ref(id)); return theirs.length > 0 && theirs.every(row => row.collection_method === 'send_invoice') }
  const boxes = await h.page('/app/import?check=yes', owner), boxed = [true, false].map(pays => list.filter(row => row.paysByInvoice === pays))
  assert.deepEqual(boxed.map(rows => rows.every(row => byTransfer(row.customerId) === row.paysByInvoice)), [true, true])
  assert.ok(boxed.every(rows => rows.length), 'Both kinds are in this book')
  for (const row of list) assert.equal(new RegExp(`value="${row.customerId} [^"]+" checked`).test(boxes), !row.paysByInvoice, row.customer)
  const { customer: _name, customerId, paysByInvoice: _pays, ...match } = list.find(row => row.customerId === linked)
  await api('collection.customer.bind', { customer: customerId, ...match, confirm: true })
  assert.deepEqual(ways(await looked()), [1, 0, 0, all - 1])

  // Payment details reach everyone with a billing email; pay pages need the owner's live switch too.
  await api('business.configure', { ...await api('business'), invoice_branding: { remitTo: 'Pay by bank transfer to Synthetic Bank\nQuote the invoice number' } })
  assert.deepEqual(ways(await looked()), [1, 0, all - 1, 1])
  const factor = await api('mfa.totp.start', {})
  await api('mfa.totp.confirm', { factor: factor.factor, code: totp(factor.secret, instant) })
  await api('payment_link.live.enable', { account_ref: account, confirm: true })
  const ready = await api('shadow/check'), pay = ready.howCustomersPay
  assert.deepEqual([ways(pay), pay.withAWay], [[1, all - 1, all - 1, 1], all - 1])
  assert.deepEqual(ready.ready.find(row => row.customerId === linked).payBy, ['saved_card', 'pay_page', 'bank_transfer'])
  assert.deepEqual(ready.ready.find(row => row.customerId === lapsed).payBy, ['pay_page', 'bank_transfer'])
  const [left] = pay.noWay
  assert.deepEqual([left.customerId, pay.invoiceEmail.withoutAddress], [noEmail[0], 1]); assert.match(left.why, /no valid billing email/); assert.match(left.do, /links their Stripe card here\. Or add their billing email\./)
  // Who bills is the owner's decision; how it is paid can change on any day, so the plan stays the same.
  assert.equal(ready.plan, check.plan)

  // Stripe out of reach is "not known", never a quiet no, and it does not stop the check.
  edge.silent = true
  const unread = await looked()
  assert.deepEqual(ways(unread), [0, all - 1, all - 1, 1]); assert.match(unread.savedCard.how, /did not answer for/); assert.match(unread.noWay[0].why, /Stripe did not say/)
  edge.silent = false
  const page = await h.page('/app/import?check=yes', owner)
  assert.match(page, /How they pay the first bill here/); assert.match(page, new RegExp(`${all - 1} customer\\(s\\) have at least one way that works today and 1 have none`)); assert.match(page, /No way to pay yet/)

  // The company's agent reads the same through its own door. The person's door stays a person's.
  const { key } = await api('credential.issue', { name: 'Preparing agent', scopes: ['prepare'] })
  assert.equal((await h.raw('/api/nectar/shadow/check', { bearer: key })).status, 403)
  const token = await accessToken(agent, { scope })
  const offered = (await agent.mcp('tools/list', {}, { token })).result.tools
  assert.deepEqual(offered.map(row => row.name), [tool])
  const read = async args => {
    const response = await agent.tool(tool, args, { token })
    assert.equal(errorCode(response), null)
    assert.deepEqual(schemaErrors(offered[0].outputSchema, response.result.structuredContent), [])
    return response.result.structuredContent
  }
  const first = await read({})
  assert.deepEqual([first.summary, ways(first.howCustomersPay)], [{ ready: ready.ready.length, held: ready.held.length, endingThere: ready.ending.length, started: 0 }, ways(pay)])
  assert.deepEqual([first.names.list, first.names.total, first.names.nextPage, first.names.rows], ['no_way', 1, null, [left]])
  assert.match(first.next, /Only the owner starts/); assert.ok(JSON.stringify(first).length < 6000)
  const every = async list => {
    const rows = []
    for (let page = 1; page;) { const { names } = await read({ list, page }); assert.ok(names.rows.length <= 50); rows.push(...names.rows); page = names.nextPage; if (!page) assert.equal(rows.length, names.total) }
    return rows
  }
  assert.deepEqual((await every('ready')).map(row => [row.subscription, row.payBy, row.totalCents]), ready.ready.map(row => [row.subscription, row.payBy, row.firstInvoice?.totalCents ?? null]))
  assert.deepEqual((await read({ list: 'held' })).names.rows.map(row => row.reasons), ready.held.map(row => row.reasons))
  for (const [name, total] of [['cards_to_link', all - 3], ['ending', ready.ending.length], ['started', 0], ['open_invoices', ready.staysInStripe.openInvoices.length], ['open_disputes', ready.staysInStripe.openDisputes.length]]) assert.equal((await read({ list: name })).names.total, total, name)

  /** After the switch the same customers wait for the same first bill. */
  return async (handover, emptied) => {
    assert.deepEqual(ways(handover.howCustomersPay), ways(pay)); assert.deepEqual(handover.howCustomersPay.noWay, [left])
    const later = await read({ list: 'started' })
    assert.deepEqual([later.summary.ready, later.summary.started, later.names.total, ways(later.howCustomersPay)], [0, ready.ready.length, ready.ready.length, ways(pay)])
    assert.match(later.next, /cannot see whether Stripe has stopped/)
    assert.deepEqual(new Map((await every('started')).map(row => [row.subscription, [row.due, row.totalCents, row.payBy]])), new Map(ready.ready.map(row => [row.subscription, [row.firstInvoice?.due ?? null, row.firstInvoice?.totalCents ?? null, row.payBy]])))
    // A list that leaves them out before their cutover proves nothing about who bills them.
    assert.equal(emptied.clear, false); assert.ok(emptied.billedByNeither.some(row => /status=all/.test(row.do) && row.cutover))
    console.log(`First payment named for ${all} moving customers: saved card, pay page, bank transfer and none, before and after the switch, to owner and agent passed`)
  }
}
