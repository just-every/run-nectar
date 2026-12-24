// Stripe Billing still charges a subscription that moved here. The follow-up task must be safe to act on: one direction at a
// time while a bank decides, a plan is taken back, or money comes in here after somebody closed it.
// Part of the move-edges journey, on its own installation.
import assert from 'node:assert/strict'
import { collectionCapture } from '../fixtures/stripe-collection-edge.mjs'
import { file } from './harness.mjs'
import { nativeCollectionEdge } from './native-collection.mjs'
import { importedCashEdge } from './processor-cash-imported.mjs'

const ACCOUNT = 'synthetic-nectar-account', NOW = '2026-10-28T10:00:00Z', noon = date => Date.parse(`${date}T19:00:00Z`) / 1000
let edge
const disputes = new Map()
export const harnessOptions = () => {
  edge = importedCashEdge()
  // The customer's saved card, and what is charged to it here.
  const cards = nativeCollectionEdge()
  cards.accounts.set(1, ACCOUNT); cards.customers.set('synthetic-nectar-1', { account: 1, method: 'synthetic-nectar-method' }); cards.capturedAt(NOW)
  const stripeFetch = async request => {
    const url = new URL(request.url), id = url.pathname.split('/').at(-1)
    if (id === 'disputes') return Response.json({ object: 'list', has_more: false, data: [...disputes.values()].filter(row => row.charge === url.searchParams.get('charge')) })
    if (id === 'customers' || request.method === 'POST' && id === 'payment_intents' || url.href.includes('-native-')) return cards.fetch(request)
    return disputes.has(id) ? Response.json(disputes.get(id)) : edge.fetch(request)
  }
  return { localTime: NOW, stripeFetch, stripeSecret: 'synthetic-nectar-1' }
}

export async function bothSidesFlow(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  const files = Object.fromEntries(Object.entries(collectionCapture()).map(([name, value]) => [name, file(`${name}.json`, JSON.stringify(value), 'application/json')]))
  await api('import.apply', { ...files, fingerprint: (await api('import.preview', files)).fingerprint })
  const [sub] = await api('shadow'), [{ id: customer }] = await api('customers')
  assert.equal(sub.earliestCutover, '2026-07-01')
  await api('subscription.adopt', { subscription: sub.id, cutover_start: sub.earliestCutover, acknowledge_unreconciled: true })
  const consume = event_ref => api('processor.event.consume', { account_ref: ACCOUNT, event_ref })
  /** One paid Stripe Billing invoice with a line of USD 55 or 110 for each period. */
  const chargedThere = async (name, ...periods) => {
    const events = edge.billsItself(name, sub.provider_ref, `${periods[0][0]}T19:00:00Z`, `${periods[0][1]}T19:00:00Z`)
    edge.imported.invoices.get(name).lines.data = periods.map(([from, to]) => ({ amount: 11000 / periods.length, period: { start: noon(from), end: noon(to) } }))
    for (const event of events) await consume(event)
  }
  const dispute = async (name, status) => {
    const charge = edge.imported.charges.get(`${name}-charge`), id = `${name}-dispute`, event = `${id}-${status}`
    charge.disputed = true
    disputes.set(id, { object: 'dispute', id, charge: charge.id, payment_intent: charge.payment_intent, status, amount: charge.amount, currency: 'usd', created: charge.created, livemode: false, reason: 'duplicate', balance_transactions: [] })
    edge.cashEvents.set(event, { object: 'event', id: event, type: status === 'needs_response' ? 'charge.dispute.created' : 'charge.dispute.closed', created: charge.created, livemode: false, data: { object: disputes.get(id) } })
    await consume(event)
  }
  const task = async name => (await api('tasks')).find(row => row.title.includes(name)), state = async name => { const row = await task(name); return [row.status, row.bothSides?.state] }
  const issued = async month => {
    const run = await api('billrun.prepare', { period: month }), bill = (await api(`runs/${run.id}`)).invoices.find(row => row.subscription_id === sub.id)
    await api('invoice.approve', { invoice: bill.id, acknowledge: true }); await api('invoice.finalise', { invoice: bill.id })
    return bill
  }
  const paidHere = async month => {
    const bill = await issued(month), amount = (bill.total_cents / 100).toFixed(2)
    const { payment } = await api('payment.record', { customer, amount, received_on: `${month}-05`, method: 'bank_transfer', reference: `SYNTHETIC-${month}` })
    await api('payment.allocate', { payment, invoice: bill.id, amount })
    return bill.id
  }
  const daily = async () => assert.equal((await h.raw(`/cdn-cgi/local/scheduled?time=${Date.parse(NOW)}&cron=${encodeURIComponent('0 14 * * *')}`)).status, 200)

  // Stripe charged July and September. August, billed and paid here only, is no second payment.
  await chargedThere('stripe-gap', ['2026-07-01', '2026-08-01'], ['2026-09-01', '2026-10-01'])
  await paidHere('2026-08')
  assert.deepEqual([await state('stripe-gap'), (await task('stripe-gap')).bothSides.here], [['open', 'not_billed_here'], []])

  // Closed before those days were paid here. Once they are, it comes back one time and says what it was closed with.
  await api('task.complete', { task: (await task('stripe-gap')).id, outcome: 'Nothing billed here yet' })
  await daily()
  assert.deepEqual(await state('stripe-gap'), ['done', undefined])
  const july = await paidHere('2026-07')
  await daily(); await daily()
  const again = await task('stripe-gap')
  assert.deepEqual([again.status, again.bothSides.state, again.bothSides.here.map(bill => bill.invoice)], ['open', 'both_paid', [july]])
  assert.equal(again.outcome, 'Nothing billed here yet')
  const reopened = await h.page('/app/receivables', owner)
  assert.ok(reopened.includes(again.outcome) && reopened.includes(`/app/invoices/${july}`))

  // Until the bank decides, nobody is told to give money back as well. What it took back is no longer held in Stripe.
  await dispute('stripe-gap', 'needs_response')
  const waits = (await task('stripe-gap')).bothSides
  assert.deepEqual([waits.state, waits.stripe.dispute, waits.here.map(bill => bill.invoice)], ['disputed', 'open', [july]])
  assert.ok(waits.next && waits.next !== again.bothSides.next)
  assert.ok((await h.page('/app/receivables', owner)).includes(waits.next))
  // Another Stripe invoice for the same days waits with it, so the two tasks never point in different directions.
  await chargedThere('stripe-extra', ['2026-07-01', '2026-08-01'])
  assert.deepEqual(await state('stripe-extra'), ['open', 'disputed'])
  await dispute('stripe-gap', 'lost')
  assert.deepEqual(await state('stripe-gap'), ['open', 'returned_there'])
  await dispute('stripe-gap', 'won')
  assert.deepEqual([await state('stripe-gap'), await state('stripe-extra')], [['open', 'both_paid'], ['open', 'both_paid']])

  // Closed with both payments in view, it stays closed, also when Stripe repeats itself.
  await api('task.complete', { task: again.id, outcome: 'Two different services' })
  for (const type of ['payment_intent.succeeded', 'charge.succeeded']) await consume(edge.billsEvent('stripe-gap', type))
  await daily()
  assert.deepEqual(await state('stripe-gap'), ['done', undefined])

  // October's card charge was ticked before Stripe told of its own payment: that tick is refused. The bill is then never ticked
  // by itself, also once its task is closed, and only the owner's own fresh choice charges it.
  await api('collection.customer.bind', { customer, account_ref: ACCOUNT, stripe_customer_ref: 'synthetic-nectar-1', confirm: true })
  await api('business.configure', { ...await api('business'), payment_terms_days: 0 })
  const october = await issued('2026-10'), listed = async () => (await api('card-charges')).ready.find(row => row.invoice === october.id)
  const ticked = async () => new RegExp(`value="${october.id}[^>]* checked`).test(await h.page('/app/card-charges', owner)), press = async charge => (await api('collection.charge', { charges: [charge], confirm: true })).results[0]
  const early = await listed()
  assert.equal(await ticked(), true)
  await chargedThere('stripe-october', ['2026-10-01', '2026-11-01'])
  assert.deepEqual([(await press(early.charge)).status, await ticked()], ['refused', false])
  await api('task.complete', { task: (await task('stripe-october')).id, outcome: 'Looked fine' })
  const after = await listed()
  assert.deepEqual([after.compareWithStripe, after.comparedWithStripe, await ticked(), (await press(early.charge)).status], [false, true, false, 'refused'])
  assert.deepEqual([(await press(after.charge)).status, (await press(after.charge)).status], ['collected', 'refused'])

  // The move is taken back before November: no bill run will bill it, and a refund in Stripe still reaches the task.
  await chargedThere('stripe-after', ['2026-11-01', '2026-12-01'])
  assert.deepEqual(await state('stripe-after'), ['open', 'not_billed_here'])
  await api('subscription.end', { subscription: sub.id, end_date: '2026-11-01' })
  assert.deepEqual(await state('stripe-after'), ['open', 'not_running_here'])
  edge.imported.charges.get('stripe-after-charge').amount_refunded = 11000
  await consume(edge.billsEvent('stripe-after', 'charge.refunded'))
  assert.deepEqual(await state('stripe-after'), ['open', 'returned_there'])
  console.log('Charged on both sides: a gap between periods, a dispute, an early closure, a dismissal and a move taken back passed')
}
