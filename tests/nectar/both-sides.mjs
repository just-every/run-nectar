// Stripe Billing still charges a subscription that moved here. The follow-up task must be safe to act on: one direction at a
// time while a bank decides, a plan is taken back, or money comes in here after somebody closed it.
// Part of the move-edges journey, on its own installation.
import assert from 'node:assert/strict'
import { collectionCapture } from '../fixtures/stripe-collection-edge.mjs'
import { file } from './harness.mjs'
import { nativeCollectionEdge } from './native-collection.mjs'
import { totp } from './mfa.mjs'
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
    if (id === 'customers') return Response.json({ object: 'list', has_more: false, data: [{ object: 'customer', id: 'synthetic-nectar-1', livemode: false, invoice_settings: { default_payment_method: { object: 'payment_method', id: 'synthetic-nectar-method', customer: 'synthetic-nectar-1', type: 'card', livemode: false, card: { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2035 } } } }] })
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
  const { secret, factor } = await api('mfa.totp.start', {})
  await api('mfa.totp.confirm', { factor, code: totp(secret, Date.parse(NOW)) })
  await api('collection.customer.bind', { customer, account_ref: ACCOUNT, stripe_customer_ref: 'synthetic-nectar-1', confirm: true })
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
  const billHere = async month => {
    const run = await api('billrun.prepare', { period: month }), bill = (await api(`runs/${run.id}`)).invoices.find(row => row.subscription_id === sub.id)
    await api('invoice.approve', { invoice: bill.id, acknowledge: true }); await api('invoice.finalise', { invoice: bill.id })
    return { id: bill.id, cents: bill.total_cents }
  }
  const pay = async (invoice, cents, reference) => {
    const amount = (cents / 100).toFixed(2), { payment } = await api('payment.record', { customer, amount, received_on: '2026-10-05', method: 'bank_transfer', reference })
    await api('payment.allocate', { payment, invoice, amount })
  }
  const close = async (name, outcome) => api('task.complete', { task: (await task(name)).id, outcome })
  const daily = async () => assert.equal((await h.raw(`/cdn-cgi/local/scheduled?time=${Date.parse(NOW)}&cron=${encodeURIComponent('0 14 * * *')}`)).status, 200)

  // Stripe charged July and September. August, billed and paid here only, is no second payment.
  await chargedThere('stripe-gap', ['2026-07-01', '2026-08-01'], ['2026-09-01', '2026-10-01'])
  const august = await billHere('2026-08'); await pay(august.id, august.cents, 'SYNTHETIC-08')
  assert.deepEqual([await state('stripe-gap'), (await task('stripe-gap')).bothSides.here], [['open', 'not_billed_here'], []])

  // Closed before those days were billed here. The bill that comes then still has to be compared, so nobody is led to collect it.
  await close('stripe-gap', 'Nothing billed here yet')
  const { id: july, cents } = await billHere('2026-07')
  await daily()
  const early = await task('stripe-gap')
  assert.deepEqual([early.status, early.sinceClosed.state, early.sinceClosed.opensAgain], ['done', 'unpaid_here', false])
  assert.equal((await api('card-charges')).ready.find(row => row.invoice === july).compareWithStripe, true)
  // A small part opens it, once. Closing it again settles that part and no more: the rest opens it again, and every outcome stays.
  await pay(july, 100, 'SYNTHETIC-07-1')
  await daily(); await daily()
  assert.deepEqual(await state('stripe-gap'), ['open', 'both_paid'])
  await close('stripe-gap', 'Only one dollar here'); await daily()
  assert.deepEqual(await state('stripe-gap'), ['done', undefined])
  await pay(july, cents - 100, 'SYNTHETIC-07-2')
  assert.equal((await task('stripe-gap')).sinceClosed.opensAgain, true)
  await daily()
  const again = await task('stripe-gap'), outcomes = ['Nothing billed here yet', 'Only one dollar here']
  assert.deepEqual([again.status, again.bothSides.state, again.bothSides.here.map(bill => bill.invoice), again.closes.map(row => row.outcome)], ['open', 'both_paid', [july], outcomes])
  const reopened = await h.page('/app/receivables', owner)
  assert.ok([...outcomes, `/app/invoices/${july}`].every(text => reopened.includes(text)))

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

  // Both are closed, and then Stripe has its money again. One task that cannot be opened is told as a failure and hides neither
  // the other nor the jobs after it. The next run opens it.
  await close('stripe-gap', 'The bank took it back'); await close('stripe-extra', 'Two different services')
  await dispute('stripe-gap', 'won'); await dispute('stripe-extra', 'lost'); await dispute('stripe-extra', 'won')
  await h.database.prepare(`CREATE TRIGGER synthetic_nectar_one_task BEFORE INSERT ON nc_audit WHEN NEW.action = 'task.reopen' AND NEW.subject = '${again.id}' BEGIN SELECT RAISE(ABORT, 'synthetic-nectar-storage'); END`).run()
  await daily()
  const { jobs } = (await api('job-runs')).runs.find(run => run.cron === '0 14 * * *'), job = jobs.findIndex(row => row.job === 'paid-on-both-sides')
  assert.deepEqual([jobs[job].status, jobs[job].error_code, [...new Set(jobs.slice(job + 1).map(row => row.status))]], ['failed', 'job_reported_failure', ['completed']])
  assert.deepEqual([await state('stripe-gap'), await state('stripe-extra')], [['done', undefined], ['open', 'both_paid']])
  await h.database.prepare('DROP TRIGGER synthetic_nectar_one_task').run()
  await daily()
  assert.deepEqual([await state('stripe-gap'), await state('stripe-extra')], [['open', 'both_paid'], ['open', 'both_paid']])

  // Closed with both payments in view, it stays closed, also when Stripe repeats itself. A page read before more money came in cannot close it.
  await api('task.complete', { task: again.id, outcome: 'Read too early', basis: again.bothSides.basis }, 409)
  await close('stripe-gap', 'Two different services')
  for (const type of ['payment_intent.succeeded', 'charge.succeeded']) await consume(edge.billsEvent('stripe-gap', type))
  await daily()
  assert.deepEqual(await state('stripe-gap'), ['done', undefined])

  // October's card charge was ticked before Stripe told of its own payment: that tick is refused. The bill is then never ticked
  // by itself, also once its task is closed, and only the owner's own fresh choice charges it.
  await api('business.configure', { ...await api('business'), payment_terms_days: 0 })
  const october = await billHere('2026-10'), listed = async () => (await api('card-charges')).ready.find(row => row.invoice === october.id)
  const ticked = async () => new RegExp(`value="${october.id}[^>]* checked`).test(await h.page('/app/card-charges', owner)), press = async charge => (await api('collection.charge', { charges: [charge], confirm: true })).results[0]
  const first = await listed()
  assert.equal(await ticked(), true)
  await chargedThere('stripe-october', ['2026-10-01', '2026-11-01'])
  assert.deepEqual([(await press(first.charge)).status, await ticked()], ['refused', false])
  await api('task.complete', { task: (await task('stripe-october')).id, outcome: 'Looked fine' })
  const after = await listed()
  assert.deepEqual([after.compareWithStripe, after.comparedWithStripe, await ticked(), (await press(first.charge)).status], [true, true, false, 'refused'])
  assert.deepEqual([(await press(after.charge)).status, (await press(after.charge)).status], ['collected', 'refused'])

  // The move is taken back before November: no bill run will bill it, and a refund in Stripe still reaches the task.
  await chargedThere('stripe-after', ['2026-11-01', '2026-12-01'])
  assert.deepEqual(await state('stripe-after'), ['open', 'not_billed_here'])
  await api('subscription.end', { subscription: sub.id, end_date: '2026-11-01' })
  assert.deepEqual(await state('stripe-after'), ['open', 'not_running_here'])
  edge.imported.charges.get('stripe-after-charge').amount_refunded = 11000
  await consume(edge.billsEvent('stripe-after', 'charge.refunded'))
  assert.deepEqual(await state('stripe-after'), ['open', 'returned_there'])
  console.log('Charged on both sides: a gap between periods, a dispute, closures before and between payments, money that comes back, one failed reopening, a dismissal and a move taken back passed')
}
