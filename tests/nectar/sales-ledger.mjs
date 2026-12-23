// BOOK-001 against the real Nectar Worker and D1: a British company with 20% VAT
// sends its sales to a synthetic Pantry that keeps the sales-ledger contract, and
// checks the month. The edge records before it loses an answer.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { accessToken, autonomousPolicy, heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { listedDoor } from '../../src/modules/agent-door/conformance/discovery.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { schemaErrors } from '../../src/modules/agent-door/conformance/schema.mjs'
import { pairedAgent } from './billing-summary.mjs'
import { applyPolicy } from './policy-helper.mjs'
import { totp } from './mfa.mjs'
import { prepaidRefundEdge } from './prepaid-refunds.mjs'
import { deliverProcessorEvent, webhookSecret } from './processor-events.mjs'
import { britishMonth } from './sales-ledger-month.mjs'
import { booksLongWait } from './books-wait.mjs'
import { salesTaxMonth, taxRefusal } from './books-sales-tax.mjs'

const origin = 'https://pantry.example.test', prefix = '/api/pantry/integration/v1/sales-ledger'
const month = { from: '2026-11-01', to: '2026-11-30' }
const effect = entry => ({ invoice: entry.total, credit: -entry.total, payment: -entry.amount, bad_debt: -entry.amount, application: 0 })[entry.kind] ?? entry.amount
const names = entry => [...(entry.applied ?? []).map(row => row.invoice), entry.of, entry.invoice].filter(Boolean)
const sum = (rows, value) => rows.reduce((total, row) => total + value(row), 0)
let edge, stripe

export function pantryEdge(credential) {
  const book = new Map(), posts = []
  const state = { currency: 'GBP', booksStart: '2026-11-01', taxCodes: [], incomeAccounts: [{ id: 'sales', code: '4000', name: 'Sales' }],
    bankAccounts: [{ id: 'bank', code: '1000', name: 'Bank' }, { id: 'payouts', code: '1050', name: 'Stripe payouts', clearing: true }], badDebtAccounts: [{ id: 'bad', code: '6000', name: 'Bad debts' }] }
  let lose = false, turnAway = false, onRecord = null
  const status = entry => !book.has(entry.id) ? 'missing' : JSON.stringify(book.get(entry.id)) === JSON.stringify(entry) ? 'recorded' : 'changed'
  const record = (entry, accounts) => {
    const refused = (code, message) => ({ id: entry.id, status: 'refused', code, message, next: 'Read the message.' })
    // An older Pantry has no exchange accounts and takes nothing in another currency.
    if (entry.currency !== state.currency && !state.exchangeAccounts) return refused('other_currency', 'Another currency.')
    if (entry.currency !== state.currency && entry.kind !== 'credit') assert.ok(entry.kind === 'invoice' ? /^\d{1,4}(\.\d{1,8})?$/.test(entry.books.rate) && entry.books.source : Number.isInteger(entry.books.amount), 'what it is worth in the books')
    else assert.equal(entry.books, undefined)
    const now = status(entry)
    if (now !== 'missing') return now === 'recorded' ? { id: entry.id, status: 'already' } : refused('changed', 'Different figures.')
    if (entry.date < state.booksStart) return refused('before_books', 'This is from before the books start.')
    const wait = names(entry).find(id => !book.has(id))
    if (wait) return refused('waits_for', `Send ${wait} first.`)
    if (entry.lines) {
      assert.equal(sum(entry.lines, line => line.net + (line.tax?.amount ?? 0)), entry.total, 'lines add up to the total')
    }
    const tax = taxRefusal(entry, accounts, state.taxCodes)
    if (tax) return refused('choose_account', tax)
    book.set(entry.id, entry)
    return { id: entry.id, status: 'recorded' }
  }
  const measures = (rows, from) => {
    const inPeriod = rows.filter(row => row.date >= from), sign = row => row.kind === 'invoice' ? 1 : -1, taxed = inPeriod.filter(row => row.lines)
    return { customersOwe: sum(rows, effect), taxOnSales: sum(taxed, row => sign(row) * sum(row.lines, line => line.tax?.amount ?? 0)),
      sales: sum(taxed, row => sign(row) * sum(row.lines, line => line.net)),
      money: sum(inPeriod, row => row.kind === 'payment' ? row.amount : row.kind === 'refund' ? -row.amount : 0) }
  }
  // Invoices and payments in another currency, at what each was worth in the books.
  const abroad = (rows, currency) => {
    const own = rows.filter(row => row.currency === currency), rate = id => Number(own.find(row => row.id === id).books.rate), paid = own.filter(row => row.kind === 'payment')
    const billed = sum(own.filter(row => row.kind === 'invoice'), row => Math.round(row.total * rate(row.id))), money = sum(paid, row => row.books.amount)
    const settled = sum(paid, row => sum(row.applied, part => Math.round(part.amount * rate(part.invoice))))
    return { owe: sum(own, effect), billed, money, open: billed - settled, gain: money - settled }
  }
  return {
    book, posts, state, loseNext: () => { lose = true }, turnNextAway: () => { turnAway = true }, onRecord: work => { onRecord = work },
    async fetch(request) {
      assert.equal(request.headers.get('authorization'), `Bearer ${credential}`)
      const url = new URL(request.url)
      if (url.pathname === '/api/pantry/integration/v1/state') return Response.json({ accounts: state.incomeAccounts, bankAccounts: state.bankAccounts, taxCodes: [] })
      assert.ok(url.pathname.startsWith(prefix))
      if (request.method === 'GET') return Response.json({ ...state, closedMonths: [] })
      const body = await request.json()
      assert.deepEqual([body.shape, body.source], ['sales-ledger/1', 'nectar'])
      assert.equal(new Set(body.entries.map(entry => entry.id)).size, body.entries.length)
      if (url.pathname === prefix) {
        assert.ok(body.entries.length <= 20)
        if (turnAway) { turnAway = false; return Response.json({ error: 'The books are paused.' }, { status: 409 }) }
        const results = body.entries.map(entry => record(entry, body.accounts))
        posts.push(body)
        await onRecord?.()
        if (lose) { lose = false; return new Response(null, { status: 503 }) }
        return Response.json({ results })
      }
      if (!body.from) return Response.json({ results: body.entries.map(entry => ({ id: entry.id, status: status(entry) })) })
      const own = body.entries.filter(entry => entry.currency === state.currency)
      const tool = { ...measures(own.filter(entry => entry.kind !== 'other'), body.from), customersOwe: body.figures.customersOwe - body.figures.customersOweBefore }
      const kept = [...book.values()].filter(entry => entry.date <= body.to), pantry = measures(kept.filter(entry => entry.currency === state.currency), body.from)
      const compared = (tool, held) => ({ tool, pantry: held, difference: tool - held })
      const currencies = (body.figures.currencies ?? []).map(row => {
        const theirs = abroad(body.entries, row.currency), ours = abroad(kept, row.currency)
        return { currency: row.currency, customersOwe: compared(row.customersOwe - row.customersOweBefore, ours.owe),
          inBooks: { currency: state.currency, billed: compared(theirs.billed, ours.billed), money: compared(theirs.money, ours.money), customersOwe: ours.open, fees: 0, exchangeGain: ours.gain } }
      })
      const describe = (entry, problem) => ({ problem, id: entry.id, kind: entry.kind, date: entry.date, number: entry.number ?? null, customer: entry.customer, amount: effect(entry), message: problem })
      const differences = body.entries.filter(entry => entry.date >= body.from).flatMap(entry => entry.kind === 'other' ? [describe(entry, 'not_sent')]
        : entry.currency !== state.currency && !state.exchangeAccounts ? [describe(entry, 'other_currency')] : status(entry) === 'recorded' ? [] : [describe(entry, status(entry))])
      if (sum(own, effect) !== tool.customersOwe) differences.push({ problem: 'figures_differ', message: 'The figure is not what the entries add up to.' })
      const figures = Object.fromEntries(Object.keys(tool).map(name => [name, { tool: tool[name], pantry: pantry[name], elsewhere: 0, difference: tool[name] - pantry[name] }]))
      return Response.json({ agrees: !differences.length && [...Object.values(figures), ...currencies.map(row => row.customersOwe)].every(row => !row.difference), figures, ...(state.exchangeAccounts ? { currencies } : {}), differences, elsewhere: [], elsewhereCount: 0 })
    },
  }
}

/** Stripe's card and refund calls, and the events it later signs. */
function cardEdge() {
  const card = prepaidRefundEdge(), events = new Map()
  const fetch = async request => {
    const { pathname } = new URL(request.url)
    return pathname.startsWith('/v1/events/') ? Response.json(events.get(pathname.split('/').at(-1))) : card.fetch(request)
  }
  return { ...card, fetch, events }
}

export function harnessOptions() {
  const credential = randomUUID()
  edge = pantryEdge(credential)
  stripe = cardEdge()
  const persistence = mkdtempSync(join(tmpdir(), 'nectar-sales-ledger-'))
  process.once('exit', () => rmSync(persistence, { recursive: true, force: true }))
  return { persistence, localTime: '2026-11-02T09:00:00Z', settings: { PANTRY_ORIGIN: origin, PANTRY_INTEGRATION_TOKEN: credential }, pantryFetch: edge.fetch,
    stripeFetch: stripe.fetch, stripeSecret: 'synthetic-nectar-1', stripeWebhookSecret: webhookSecret, movableClock: true }
}

/** January is closed, and two transfers of 30 January turn up: 12.00 of a paid bill and the 5.00 held. Both count
 * in February, the credit note on the same day, and January stays as it was. */
async function lateReturns(h, { api, customer, paidBill, paid, finance }, call) {
  const ivys = async (from, to) => content(await call('entries', { from, to })).entries.filter(entry => entry.customer.name === 'Ivy')
  const january = ['2027-01-01', '2027-01-31'], before = await ivys(...january)
  for (const period of ['2026-11', '2026-12', '2027-01']) await api('revenue.close', { period })
  const back = { payment: paid, returned_on: '2027-01-30' }
  await api('balance.return', { ...back, customer, amount: '5', reason: 'Paid too much', reference: 'IVY-BACK-1' })
  // Two people type the other one at the same moment. It is one return with one credit note.
  const typed = await Promise.all([undefined, finance].map(who => (who ? (path, body) => h.api(path, who, body) : api)('payment.return', { ...back, amount: '12', reason: 'Visit missed', reference: 'IVY-BACK-2' })))
  assert.deepEqual([new Set(typed.map(row => row.id)).size, typed.filter(row => row.replayed).length, typed.find(row => !row.replayed).creditDate], [1, 1, '2027-02-03'])
  assert.deepEqual((await api(`invoices/${paidBill}`)).credits.map(row => row.amount_cents), [1200])
  assert.deepEqual((await ivys('2027-02-01', '2027-02-03')).map(entry => [entry.date, entry.kind, effect(entry), entry.reason]), [
    ['2027-02-03', 'refund', 1200, 'Visit missed (sent back on 2027-01-30)'], ['2027-02-03', 'credit', -1200, 'Payment returned'], ['2027-02-03', 'refund', 500, 'Paid too much (sent back on 2027-01-30)']])
  assert.deepEqual(await ivys(...january), before)
  await call('send')
  const checked = content(await call('check', { from: january[0], to: january[1] }))
  assert.deepEqual([...checked.differences, ...checked.outsideBooks].filter(row => row.customer === 'Ivy'), [])
}

/** A card refund that Nectar sends and Stripe later fails, then the same money refunded in Stripe. */
async function failedCardRefund(h, { api, customer, invoice, payment, allocate, finance }, call) {
  const day = '2027-01-20', at = `${day}T18:00:00Z`, account = 'synthetic-nectar-native-account-1'
  await h.advanceClock(at)
  stripe.at(at)
  // Ivy pays 5.00 more than the bill. What goes back of it is in lateReturns.
  const who = await customer('Ivy', 'USD'), ivy = { customer: who, paidBill: await invoice(who, day, ['100', false]), paid: await payment(who, day, '105', 'IVY-1') }
  await allocate(ivy.paid, ivy.paidBill, '100')
  const holly = await customer('Holly', 'USD'), bill = await invoice(holly, day, ['100', false])
  const factor = await api('mfa.totp.start', {})
  await api('mfa.totp.confirm', { factor: factor.factor, code: totp(factor.secret, Date.parse(at)) })
  await api('collection.customer.bind', { customer: holly, account_ref: account, stripe_customer_ref: 'synthetic-nectar-native-customer-1', confirm: true })
  assert.equal((await api('collection.confirm', (await api('collection.prepare', { invoice: bill })).instructions.confirm)).status, 'collected')
  const request = { invoice: bill, amount: '30', destination: 'original' }
  const sent = await api('invoice.refund.execute', { ...request, basis: (await api('invoice.refund.preview', request)).basis, reason: 'Synthetic return', confirm: true })
  assert.equal(sent.status, 'completed')

  const signed = async (id, type, refund) => {
    stripe.refunds.set(refund.id, { account: 1, value: refund })
    stripe.events.set(id, { object: 'event', id, type, livemode: false, created: Date.parse(at) / 1000, data: { object: structuredClone(refund) } })
    await deliverProcessorEvent(h, stripe.events.get(id), { delta: (Date.parse(at) - Date.parse('2026-10-22T12:00:00Z')) / 1000 })
  }
  const books = async () => content(await call('entries', { from: day, to: day })).entries.filter(entry => entry.customer.name === 'Holly')
  const kinds = async () => (await books()).map(entry => [entry.kind, effect(entry)])
  const paidOut = () => [...edge.book.values()].filter(entry => entry.customer.name === 'Holly' && entry.kind === 'refund').map(entry => [entry.id, entry.amount])
  // The books hear of the refund while Stripe still has it as sent. The $70.00 left of it lies with Stripe until the
  // payout, so none of it stands in the bank on the day of the sale.
  assert.ok(content(await call('send')).recorded >= 4)
  assert.deepEqual(paidOut(), [[`refund:${sent.id}`, 3000]])
  const standsIn = (name, who) => sum(edge.posts.filter(post => (post.accounts.bank ?? 'bank') === name).flatMap(post => post.entries).filter(entry => entry.customer.name === who),
    entry => ({ payment: entry.amount, refund: -entry.amount })[entry.kind] ?? 0)
  assert.deepEqual([standsIn('payouts', 'Holly'), standsIn('bank', 'Holly'), standsIn('payouts', 'Elm'), standsIn('bank', 'Elm')], [7000, 0, 0, 56000])
  const first = stripe.refunds.get(sent.refundRef).value
  await signed('synthetic-refund-failed', 'refund.updated', { ...first, status: 'failed' })
  assert.equal((await api(`invoices/${bill}`)).refunds[0].delivery, 'failed')
  assert.deepEqual(await kinds(), [['invoice', 10000], ['credit', -3000], ['payment', -10000], ['other', 3000]], 'money that never went back is not sent as paid out')
  const listed = content(await call('send'))
  assert.deepEqual([listed.recorded, listed.other.filter(row => row.customer === 'Holly').map(row => [row.number, row.amount])], [0, [[sent.refundRef, 3000]]], 'and it is named')

  const second = { ...first, id: 'synthetic-refund-again', balance_transaction: 'synthetic-refund-again-debit', metadata: {} }
  stripe.transactions.set(second.balance_transaction, { account: 1, value: { object: 'balance_transaction', id: second.balance_transaction, type: 'refund', amount: -3000, fee: 0, net: -3000, currency: 'usd', source: second.id, status: 'available', created: second.created, available_on: second.created } })
  await signed('synthetic-refund-again-made', 'refund.created', second)
  assert.deepEqual(await kinds(), [['invoice', 10000], ['payment', -10000], ['refund', 3000], ['credit', -3000]], 'one payment out, and its credit')
  assert.equal((await books())[2].id, `refund:${sent.id}`, 'it takes the failed refund’s place in the books')
  assert.equal(content(await call('send')).recorded, 0)
  assert.deepEqual(paidOut(), [[`refund:${sent.id}`, 3000]], 'the books never hold the money out twice')

  // Another 20.00 goes back in Stripe, and its credit note comes after January is closed. January then says that it is issued, and never asks for another.
  const third = { ...second, id: 'synthetic-refund-late-credit', amount: 2000, balance_transaction: 'synthetic-refund-late-credit-debit' }
  stripe.transactions.set(third.balance_transaction, { account: 1, value: { object: 'balance_transaction', id: third.balance_transaction, type: 'refund', amount: -2000, fee: 0, net: -2000, currency: 'usd', source: third.id, status: 'available', created: third.created, available_on: third.created } })
  await signed('synthetic-refund-late-credit-made', 'refund.created', third)
  const said = async () => content(await call('check', { from: day, to: day }))
  assert.match((await said()).differences.find(row => row.id === `unpaired:${third.id}`).message, /not_sent/)
  await h.advanceClock('2027-02-03T18:00:00Z')
  await lateReturns(h, { api, ...ivy, finance }, call)
  const { number } = await api('credit.issue', { invoice: bill, amount: '20.00', reason: 'Synthetic late credit' })
  const settled = await said(), row = settled.outsideBooks.find(entry => entry.id === `unpaired:${third.id}`)
  assert.deepEqual([row.amount, settled.differences.filter(entry => entry.id?.endsWith(third.id))], [-2000, []])
  assert.match(row.message, new RegExp(`^Credit note ${number} for this refund is issued and dated 2027-02-03`))
  assert.match(row.next, /issue no credit and post nothing by hand/)
  assert.deepEqual(await kinds(), [['invoice', 10000], ['payment', -10000], ['refund', 3000], ['credit', -3000], ['refund', 2000]])
}

/** A British company in pounds with 20% VAT. */
export async function britishCompany(h, owner) {
  const api = (action, body, status) => h.api(action, owner, body, status)
  await api('business.configure', { revision: (await api('business')).revision, legal_name: 'Synthetic Heron Studio Ltd', address: '1 Test Lane, Leeds', address_country: 'GB', currency: 'GBP',
    timezone: 'Europe/London', invoice_prefix: 'HER', payment_terms_days: 14 })
  await applyPolicy(h, owner, 'tax.declare', { tax_country: 'GB', tax_mode: 'vat', tax_rate: '20', tax_registration: 'GB123456789', tax_note: 'Synthetic standard rate' })
  await api('tax.review', { revision: (await api('business')).revision })
  return studio(h, owner)
}

const content = answer => { assert.equal(errorCode(answer), null, JSON.stringify(answer.result ?? answer.body)); return answer.result.structuredContent }
async function booksAgent(h, owner) {
  const agent = await pairedAgent(h, owner)
  await listedDoor(agent)
  const call = async (name, args = {}, options = {}) => {
    const input = name === 'send' ? { ...args, idempotency_key: options.key ?? randomUUID() } : args
    const answer = await agent.tool(`nectar.books.${name}`, input, { token: await accessToken(agent, { scope: `books:${name}`, ...options.claims }), requestState: options.requestState })
    if (errorCode(answer) === null && answer.result?.structuredContent) assert.equal(answer.result._meta['com.runeditrun/untrusted'], true, 'An answer that names customers says that it carries words from outside')
    if (errorCode(answer) === null && answer.result?.structuredContent?.currency) assert.deepEqual(schemaErrors(agent.listed.get(`nectar.books.${name}`).outputSchema, answer.result.structuredContent), [])
    return answer
  }
  return { agent, call }
}

/** Acts on a day through Nectar's real doors, in the customer's currency. */
export function studio(h, owner) {
  const api = (action, body, status) => h.api(action, owner, body, status)
  const customer = async (name, currency = 'GBP') => (await api('customer.create', { external_id: name.toLowerCase(), name, billing_email: `${name.toLowerCase()}@example.test`, currency })).id
  const invoice = async (id, date, ...lines) => {
    const charges = []
    for (const [amount, taxable = true] of lines) charges.push((await api('charge.add', { customer: id, amount, description: 'Synthetic design work', taxable, effective_date: date })).charge)
    const draft = (await api('invoice.manual', { customer: id, charges, service_date: date })).id
    await api('invoice.approve', { invoice: draft, acknowledge: true })
    await api('invoice.finalise', { invoice: draft, issue_date: date })
    return draft
  }
  const payment = async (id, date, amount, reference) => (await api('payment.record', { customer: id, amount, received_on: date, method: 'bank_transfer', reference })).payment
  const allocate = (paid, bill, amount) => api('payment.allocate', { payment: paid, invoice: bill, amount })
  return { api, customer, invoice, payment, allocate, on: date => h.advanceClock(`${date}T18:00:00Z`) }
}

export async function salesLedgerFlow(h, owner) {
  const { api, customer, invoice, payment, allocate, on } = await britishCompany(h, owner)
  const birch = await customer('Birch'), wren = await customer('Wren'), dollar = await customer('Dollar', 'USD')
  const first = await invoice(birch, '2026-11-02', ['1000']), second = await invoice(birch, '2026-11-02', ['400'], ['120', false])
  const unpaid = await invoice(wren, '2026-11-02', ['200']), foreign = await invoice(dollar, '2026-11-02', ['100'])
  for (let count = 0; count < 12; count += 1) await invoice(wren, '2026-11-02', ['10.03'])

  await on('2026-11-05')
  const deposit = await payment(birch, '2026-11-05', '700', 'BIRCH-1')
  await allocate(deposit, first, '700')
  await api('credit.issue', { invoice: second, amount: '120', reason: 'Synthetic smaller job' })
  await on('2026-11-10')
  const over = await payment(birch, '2026-11-10', '600', 'BIRCH-2')
  await allocate(over, second, '480')
  await on('2026-11-15')
  await api('payment.return', { payment: deposit, amount: '240', returned_on: '2026-11-15', reason: 'Synthetic part refund', reference: 'BIRCH-REFUND' })
  // The overpaid part goes back, and a debt is written off with its VAT inside, all in pounds.
  await api('balance.return', { customer: birch, payment: over, amount: '120', reason: 'Synthetic overpayment', reference: 'BIRCH-BACK' })
  const { writeOff, taxCents } = await api('writeoff.issue', { invoice: unpaid, amount: '240', reason: 'Synthetic closed customer' })
  assert.equal(taxCents, 4000)
  await on('2026-11-17')
  const late = await payment(wren, '2026-11-17', '60', 'WREN-1')
  await api('writeoff.recover', { write_off: writeOff, payment: late, amount: '60' })
  const early = await payment(birch, '2026-11-17', '100', 'BIRCH-3')
  await on('2026-11-18')
  await allocate(early, first, '100')
  await on('2026-12-01')

  const { agent, call } = await booksAgent(h, owner)

  // The plain entries add up to Nectar's own figure, which Pantry's check compares below.
  const { entries: listed, cutTo: whole } = content(await call('entries', month))
  // Asked for the whole year on 1 December, the list is what stands today, and says so.
  const year = content(await call('entries', { from: '2026-11-01', to: '2026-12-31' }))
  assert.deepEqual([whole, year.to, year.cutTo, year.entries], [null, '2026-12-01', '2026-12-01', listed])
  assert.equal(errorCode(await call('entries', { from: '2026-12-02', to: '2026-12-31' })), 'books_period_ahead')
  const of = kind => listed.filter(entry => entry.kind === kind)
  assert.deepEqual(['invoice', 'credit', 'payment', 'application', 'refund', 'bad_debt', 'recovery', 'other'].map(kind => of(kind).length), [16, 2, 4, 2, 2, 1, 1, 0])
  const pounds = (entry, ...facts) => { assert.equal(entry.currency, 'GBP'); return [entry.date, ...facts.map(name => entry[name])] }
  const [debt] = of('bad_debt'), [regained] = of('recovery'), sentBack = of('refund').find(entry => entry.id.startsWith('return:'))
  assert.deepEqual(pounds(debt, 'id', 'invoice', 'amount'), ['2026-11-15', `write-off:${writeOff}`, `invoice:${unpaid}`, 24000], 'the whole debt, VAT included')
  assert.deepEqual(pounds(regained, 'invoice', 'amount'), ['2026-11-17', `invoice:${unpaid}`, 6000])
  assert.deepEqual(pounds(sentBack, 'of', 'amount', 'invoice'), ['2026-11-15', `payment:${over}`, 12000, undefined])
  assert.deepEqual(of('payment').find(entry => entry.id === `payment:${late}`).applied, [], 'money recovered is a receipt once')
  assert.deepEqual(of('application').find(entry => entry.of === `payment:${late}`).applied, [{ invoice: regained.id, amount: 6000 }])
  const mixed = listed.find(entry => entry.id === `invoice:${second}`)
  assert.deepEqual(mixed.lines.map(line => [line.net, line.tax && line.tax.amount]), [[40000, 8000], [12000, null]])
  const part = of('credit').find(entry => entry.invoice === mixed.id)
  assert.equal(part.total, 12000)
  assert.equal(sum(part.lines, line => line.net + (line.tax?.amount ?? 0)), 12000)
  assert.deepEqual(of('payment').find(entry => entry.id === `payment:${over}`).applied, [{ invoice: mixed.id, amount: 48000 }], 'the overpaid part stays on account')
  assert.deepEqual(of('payment').find(entry => entry.id === `payment:${early}`).applied, [], 'a later allocation is an application')
  const settled = of('application').find(entry => entry.of === `payment:${early}`)
  assert.deepEqual([settled.date, settled.matched], ['2026-11-17', '2026-11-18'], 'it counts from the day the money came')
  const back = of('refund').find(entry => entry.id.startsWith('refund:')), afterBack = of('credit').find(entry => entry.invoice === `invoice:${first}`)
  assert.deepEqual([back.of, back.amount, back.invoice], [`payment:${deposit}`, 24000, `invoice:${first}`])
  assert.ok(listed.indexOf(back) < listed.indexOf(afterBack), 'on a part-paid bill the refund opens it again before the credit closes that part')
  // What Nectar itself shows as owed on each invoice. It holds no money on account now.
  const balances = await Promise.all(of('invoice').filter(entry => entry.currency === 'GBP').map(async entry => (await api(entry.id.replace('invoice:', 'invoices/'))).balanceCents))
  assert.equal(sum(balances, value => value), sum(listed.filter(entry => entry.currency === 'GBP'), effect))

  // Before anything is sent, the check names all of it. The books hear of BIRCH-3 already matched, so two entries go as one,
  // and this Pantry takes no dollars.
  const unsent = content(await call('check', month)), sendable = listed.length - 2
  assert.equal(unsent.agrees, false)
  assert.equal(unsent.differences.filter(row => row.problem === 'missing').length, sendable)

  // Pause and withdrawn permission stop a send before Pantry hears of it.
  await agent.adopt(autonomousPolicy(), { paused: true })
  assert.equal(errorCode(await call('send')), 'agents_paused')
  await agent.adopt(autonomousPolicy())
  assert.equal(edge.posts.length, 0)

  // Pausing between two groups lets nothing more out.
  edge.onRecord(async () => { edge.onRecord(null); await agent.adopt(autonomousPolicy(), { paused: true }) })
  const interrupted = content(await call('send'))
  assert.deepEqual([interrupted.recorded, interrupted.stopped, edge.posts.length], [20, 'books_authority_ended', 1])
  await agent.adopt(autonomousPolicy())

  // Pantry recorded the rest, but its answer was lost. The same call again finds everything there.
  edge.loseNext()
  const key = randomUUID()
  assert.equal(errorCode(await call('send', {}, { key })), 'pantry_http_503')
  const held = edge.book.size
  assert.equal(held, sendable)
  assert.deepEqual(edge.book.get(`payment:${early}`).applied, [{ invoice: `invoice:${first}`, amount: 10000 }])
  const again = content(await call('send', {}, { key }))
  assert.deepEqual([again.recorded, again.already, again.more, again.stopped], [0, held, false, null])
  assert.deepEqual(again.attention.map(row => [row.id, row.customer, row.code]), [[`invoice:${foreign}`, 'Dollar', 'other_currency']])
  assert.deepEqual([edge.posts.length, edge.book.size], [2, held], 'sending twice records once')
  assert.ok(edge.posts.every(post => post.startedBy === 'agent'))

  const checked = content(await call('check', month))
  assert.deepEqual([checked.agrees, checked.differences], [true, []], 'what these books cannot hold is no difference')
  assert.deepEqual(checked.outsideBooks.map(row => [row.id, row.amount, row.currency]), [[`invoice:${foreign}`, 12000, 'USD']], 'it is named, and a dollar amount is never shown as pounds')
  for (const [name, figure] of Object.entries(checked.figures)) assert.equal(figure.difference, 0, name)
  assert.equal(checked.figures.customersOwe.tool, sum(balances, value => value))

  // Several banks need a choice, and an owner may hold a send for approval.
  await on('2026-12-02')
  await payment(birch, '2026-12-02', '50', 'BIRCH-4')
  // An account for payouts is no second bank only while Pantry marks it so. Its name alone decides nothing.
  const payouts = edge.state.bankAccounts[1]
  payouts.clearing = undefined
  const unmarked = await call('send')
  assert.equal(errorCode(unmarked), 'books_choose_account')
  assert.match(JSON.stringify(unmarked.result ?? unmarked.body), /bankAccountId.*1000 Bank.*1050 Stripe payouts/)
  payouts.clearing = true
  edge.state.bankAccounts.push({ id: 'savings', code: '1010', name: 'Savings' })
  const choose = await call('send')
  assert.equal(errorCode(choose), 'books_choose_account')
  await agent.adopt(heldPolicy())
  const approvalKey = randomUUID()
  const pending = await call('send', { bankAccountId: 'savings' }, { key: approvalKey })
  assert.equal(pending.result.structuredContent?.outcome ?? pending.result._meta?.['com.runeditrun/outcome'] ?? 'pending', 'pending')
  assert.equal(edge.book.size, held)
  assert.equal((await agent.decideApproval(pending)).body.approval.state, 'executed')
  assert.equal(edge.book.size, held + 1)
  assert.equal(edge.posts.at(-1).accounts.bank, 'savings')
  assert.equal(content(await call('send', { bankAccountId: 'savings' }, { key: approvalKey })).recorded, 1, 'a repeated key gives the first answer')
  await agent.adopt(autonomousPolicy())

  // A person sends and checks on the page.
  await payment(birch, '2026-12-02', '5', 'BIRCH-5')
  edge.state.bankAccounts.pop()
  const sent = await h.raw('/app/pantry/send', { cookie: owner, form: new URLSearchParams({}) })
  const html = await sent.text()
  assert.equal(sent.status, 200)
  assert.match(html, /1 recorded in Pantry/)
  assert.equal(edge.posts.at(-1).startedBy, 'person')
  assert.match(await h.page('/app/pantry?month=2026-12', owner), /Nectar and Pantry agree/)
  assert.match(await h.page('/app/pantry?month=2026-11', owner), /Nectar and Pantry agree[\s\S]*Not in these books[\s\S]*>\$120\.00<[\s\S]*records nothing in another currency/)

  // A bill from before the books is part of their opening balance. The money for it never waits for that bill.
  const older = await invoice(birch, '2026-10-20', ['1208.33']), olderNumber = (await api(`invoices/${older}`)).number
  const receipt = await payment(birch, '2026-12-02', '1450', 'BIRCH-OLD')
  await allocate(receipt, older, '1450')
  await api('payment.return', { payment: receipt, amount: '50', returned_on: '2026-12-02', reason: 'Synthetic part refund', reference: 'BIRCH-OLD-BACK' })
  const december = { from: '2026-12-01', to: '2026-12-02' }, posted = edge.posts.length, already = edge.book.size
  const byHand = content(await call('send'))
  assert.deepEqual([byHand.recorded, byHand.attention.map(row => row.code), byHand.other.map(row => [row.id.split(':')[0], row.amount])],
    [0, ['other_currency'], [['payment', -145000], ['refund', 5000], ['credit', -5000]]], JSON.stringify(byHand))
  assert.deepEqual([edge.posts.length, edge.book.size], [posted, already], 'nothing leaves that the books would refuse')
  assert.match(byHand.other[0].reason, new RegExp(`${olderNumber} is from before the books start on 2026-11-01`))
  assert.match(byHand.other[0].next, new RegExp(`GBP 1450\\.00 into the bank on 2026-12-02, against the opening receivable of Birch \\(GBP 1450\\.00 for ${olderNumber}\\)`))
  assert.match(byHand.other[1].next, /refund of GBP 50\.00 on 2026-12-02/)
  const named = content(await call('check', december))
  assert.deepEqual([named.agrees, named.differences, named.outsideBooks.map(row => [row.id, row.amount, row.next]), named.outsideBefore],
    [true, [], byHand.other.map(row => [row.id, row.amount, row.next]), 1], 'and November’s dollar bill is only counted: its own month named it')
  assert.match(await h.page('/app/pantry?month=2026-12', owner), /Nectar and Pantry agree[\s\S]*Not in these books[\s\S]*opening receivable of Birch/)

  // Goodwill in pounds has no kind in the ledger. It is named with its amount and never sent.
  await api('balance.goodwill', { customer: birch, amount: '10', reason: 'Synthetic apology' })
  const given = content(await call('send'))
  given.other = given.other.filter(row => row.id.startsWith('goodwill:'))
  assert.deepEqual([given.recorded, given.other.map(row => [row.customer, row.amount, row.currency, row.date])], [0, [['Birch', -1000, 'GBP', '2026-12-02']]])
  const short = content(await call('check', { from: '2026-12-01', to: '2026-12-02' }))
  assert.deepEqual([short.agrees, short.differences.map(row => [row.id, row.problem, row.currency]), short.figures.customersOwe.difference],
    [false, [[given.other[0].id, 'not_sent', 'GBP']], -1000])

  await britishMonth(h, owner, { api, customer, invoice, payment, allocate, on }, edge, { call, content, effect })
  await booksLongWait(h, { agent, call }, studio, edge)

  await h.setBindings({ PANTRY_ORIGIN: '' })
  const missing = await call('send')
  assert.equal(errorCode(missing), 'pantry_connection_missing')
  assert.match(JSON.stringify(missing.result ?? missing.body), /PANTRY_INTEGRATION_TOKEN.*private settings/)
}

/** A US dollar company with no sales tax: the earlier one-invoice link, write-offs, goodwill and a plan upgrade. */
export async function dollarSalesFlow(h, owner) {
  Object.assign(edge.state, { currency: 'USD' })
  const { api, customer, invoice, payment, allocate, on } = studio(h, owner)
  const elm = await customer('Elm', 'USD')
  await on('2026-11-02')
  const bill = await invoice(elm, '2026-11-02', ['500']), bad = await invoice(elm, '2026-11-02', ['240'])
  await on('2026-11-05')
  const paid = await payment(elm, '2026-11-05', '620', 'ELM-1')
  await allocate(paid, bill, '200')
  await allocate(paid, bill, '300')
  // The earlier link already posted the first allocation.
  const allocations = (await h.database.prepare('SELECT id,amount_cents FROM nc_allocations WHERE payment_id=? ORDER BY amount_cents').bind(paid).all()).results
  const old = `nectar-payment-${allocations[0].id}`
  await h.database.prepare("INSERT INTO nc_pantry_postings(id,invoice_id,kind,body_json,credential_hash,remote_id) VALUES(?,?,'payment','{}','old','pantry-1')").bind(old, bill).run()
  await on('2026-11-16')
  const { writeOff } = await api('writeoff.issue', { invoice: bad, amount: '240', reason: 'Synthetic closed customer' })
  await on('2026-11-20')
  const late = await payment(elm, '2026-11-20', '60', 'ELM-2')
  await api('writeoff.recover', { write_off: writeOff, payment: late, amount: '60' })
  await on('2026-12-01')
  // Sent back on 12 November and typed in on 1 December: the money left in November.
  const back = { customer: elm, payment: paid, amount: '120', reason: 'Synthetic overpayment', reference: 'ELM-BACK' }
  for (const day of ['2026-11-04', '2026-12-02']) assert.equal((await api('balance.return', { ...back, returned_on: day }, 400)).error, 'invalid_returned_on')
  await api('balance.return', { ...back, returned_on: '2026-11-12' })

  const { call } = await booksAgent(h, owner)
  const { entries } = content(await call('entries', month))
  const of = kind => entries.filter(entry => entry.kind === kind)
  assert.deepEqual(of('payment').filter(entry => entry.date === '2026-11-05').map(entry => [entry.id, entry.reference, entry.amount, entry.applied]).toSorted((a, b) => a[2] - b[2]), [
    [old, old, 20000, [{ invoice: `invoice:${bill}`, amount: 20000 }]],
    [`payment:${paid}`, 'ELM-1', 42000, [{ invoice: `invoice:${bill}`, amount: 30000 }]],
  ], 'the payment the earlier link posted keeps its own reference')
  assert.deepEqual(of('refund').map(entry => [entry.of, entry.amount, entry.invoice, entry.date]), [[`payment:${paid}`, 12000, undefined, '2026-11-12']])
  assert.deepEqual(of('bad_debt').map(entry => [entry.invoice, entry.amount]), [[`invoice:${bad}`, 24000]])
  assert.deepEqual(of('application').map(entry => [entry.of, entry.applied]), [[`payment:${late}`, [{ invoice: of('recovery')[0].id, amount: 6000 }]]])
  assert.equal(entries[0].lines[0].tax, null, 'a company that charges no tax says so')

  const sent = content(await call('send'))
  assert.deepEqual([sent.recorded, sent.refused, sent.more], [entries.length, 0, false])
  const month1 = content(await call('check', month))
  assert.deepEqual([month1.agrees, month1.differences, month1.figures.customersOwe.tool], [true, [], 0])

  // Goodwill has no kind in the ledger. It is named with its amount and never sent.
  await on('2026-12-02')
  await api('balance.goodwill', { customer: elm, amount: '10', reason: 'Synthetic apology' })
  const again = content(await call('send'))
  assert.deepEqual([again.recorded, again.other.map(row => [row.customer, row.amount])], [0, [['Elm', -1000]]])
  assert.match(again.message, /^Nothing is new/)
  const page = await h.page('/app/pantry?month=2026-12', owner)
  assert.match(page, /do not agree[\s\S]*Goodwill|do not agree[\s\S]*Never sent/)
  // The invoice list no longer calls an invoice matched when a write-off never went through that link.
  await h.database.prepare('INSERT INTO nc_pantry_balances(invoice_id,open_cents,checked_at) VALUES(?,0,1)').bind(bad).run()
  assert.match(await h.page('/app/pantry', owner), /Not compared: this link never sent its credits, refunds or write-offs/)
  assert.equal((await api('pantry.sync', { invoice: bill }, 409)).error, 'pantry_use_send')

  // A plan raised in the middle of the month bills the difference. It is a sale like any other, taxed or not.
  await api('access.give', { email: 'finance@example.test', name: 'Synthetic Finance', role: 'finance' })
  const finance = await h.signIn('finance@example.test', { requested: true })
  const policy = await api('lifecycle.policy', { credit_unused: true, reactivation_days: 30, proration_policy: 'invoice_now' })
  await h.api('policy.decide', finance, { request: policy.request, decision: 'approved' })
  const monthly = async (code, amount) => (await api('price.create', { product: (await api('product.create', { code, name: `Plan ${code}` })).id, kind: 'flat', unit_amount: amount, interval_unit: 'month', billing_timing: 'advance' })).id
  const small = await monthly('small', '31.00'), large = await monthly('large', '62.00')
  await on('2027-01-01')
  const subscription = (await api('subscription.create', { customer: elm, start_date: '2027-01-01', price: [small] })).id
  const run = await api(`runs/${(await api('billrun.prepare', { period: '2027-01' })).id}`), [draft] = run.invoices.filter(row => row.subscription_id === subscription)
  await api('invoice.approve', { invoice: draft.id, acknowledge: true })
  await api('invoice.finalise', { invoice: draft.id, issue_date: '2027-01-01' })
  await on('2027-01-16')
  const { change } = await api('plan.change.prepare', { subscription, item: (await api(`subscriptions/${subscription}`)).items[0].id, price: large, mode: 'immediate' })
  const { invoice: extra } = await h.api('plan.change.decide', finance, { change, decision: 'approved' })
  const upgraded = content(await call('entries', { from: '2027-01-16', to: '2027-01-16' })).entries
  assert.deepEqual(upgraded.map(entry => [entry.id, entry.kind, entry.total, entry.lines?.map(line => [line.net, line.tax])]), [[`invoice:${extra}`, 'invoice', 1600, [[1600, null]]]])

  await failedCardRefund(h, { api, customer, invoice, payment, allocate, finance }, call)
  await salesTaxMonth(h, owner, { api, customer, invoice, on }, edge, { call, content })
}
