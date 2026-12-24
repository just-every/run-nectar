// A lost card dispute, or a refund made in Stripe, ends no access and charges
// nobody. It puts one item before the people who approve, and an agent can read
// it. Real Worker and store; only Stripe's answers are synthetic.
import assert from 'node:assert/strict'
import { accessToken } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { pairedAgent } from './billing-summary.mjs'
import { applyPolicy } from './policy-helper.mjs'

const BASE = Date.parse('2026-10-22T12:00:00Z')

export async function returnedMoneyFlow(h, owner, edge, deliverEvent) {
  let now = BASE
  const api = (path, body, status) => h.api(path, owner, body, status)
  const clock = async instant => { now = Date.parse(instant); await h.advanceClock(instant) }
  const seconds = () => now / 1000, moved = (id, type, source, amount) => edge.transactions.set(id, { object: 'balance_transaction', id, type, source, amount: -amount, fee: 0, net: -amount, currency: 'usd', status: 'available', created: seconds(), available_on: seconds() })
  const deliver = event => deliverEvent(h, event, { delta: (now - BASE) / 1000 })
  await applyPolicy(h, owner, 'lifecycle.policy', { credit_unused: true, reactivation_days: 60 })
  await api('access.give', { email: 'returned-support@example.test', name: 'Sam Support', role: 'support' })
  const support = await h.signIn('returned-support@example.test', { requested: true })
  const customer = (await api('customer.create', { external_id: 'returned-money', name: 'Heron Books', billing_email: 'ap@heron.example' })).id
  await api('collection.customer.bind', { customer, account_ref: edge.account, stripe_customer_ref: edge.customerRef, confirm: true })
  const product = (await api('product.create', { code: 'returned-desk', name: 'Desk' })).id
  const annual = (await api('price.create', { product, kind: 'flat', unit_amount: '1200', billing_interval: 'annual', billing_timing: 'advance', taxable: false })).id

  /** A year paid ahead by card, on its own subscription. */
  const paidYear = async tag => {
    const { id: subscription } = await api('subscription.create', { customer, start_date: '2026-10-01', anchor_day: 1, price: [annual] })
    const { id: run } = await api('billrun.prepare', { period: '2026-10' })
    const invoice = (await api(`runs/${run}`)).invoices.find(row => row.subscription_id === subscription).id
    await api('invoice.approve', { invoice, acknowledge: true })
    await api('invoice.finalise', { invoice, issue_date: '2026-10-22' })
    const source = edge.seed(invoice, 120000, tag)
    await deliver(edge.event(`paid-${tag}`, 'charge.succeeded', source.charge, seconds()))
    assert.equal((await api(`invoices/${invoice}`)).balanceCents, 0)
    return { subscription, invoice, source }
  }
  const disputed = async ({ source }, tag, status, amount = 120000) => {
    const dispute = { object: 'dispute', id: `dispute-${tag}`, charge: source.charge.id, status, amount, currency: 'usd', reason: 'fraudulent', livemode: false, balance_transactions: [{ id: `txn-dispute-${tag}` }] }
    edge.objects.set(dispute.id, dispute); moved(`txn-dispute-${tag}`, 'adjustment', dispute.id, amount)
    await deliver(edge.event(`event-${dispute.id}-${status}`, status === 'needs_response' ? 'charge.dispute.created' : 'charge.dispute.closed', dispute, seconds()))
    return dispute.id
  }
  const refunded = async ({ source }, tag, amount = 120000) => {
    const refund = { object: 'refund', id: `refund-${tag}`, charge: source.charge.id, payment_intent: source.intent.id, status: 'succeeded', amount, currency: 'usd', created: seconds(), livemode: false, balance_transaction: `txn-refund-${tag}` }
    edge.objects.set(refund.id, refund); moved(refund.balance_transaction, 'refund', refund.id, amount)
    await deliver(edge.event(`event-${refund.id}`, 'refund.created', refund, seconds()))
    return refund.id
  }
  const waiting = async () => (await api('money-taken-back')).items
  const decide = (invoice, reference, decision, status) => api('money-back.decide', { invoice, reference, decision, confirm: true }, status)
  const allowed = async () => h.database.prepare('SELECT COUNT(*) AS n FROM nc_subscriptions WHERE customer_id=? AND end_date IS NULL').bind(customer).first('n')

  const again = await paidYear('again'), ended = await paidYear('ended'), won = await paidYear('won'), courtesy = await paidYear('courtesy'), asked = await paidYear('asked'), stopped = await paidYear('stopped'), credited = await paidYear('credited')
  await clock('2026-10-27T12:00:00Z')
  // An open dispute, and one the company wins, ask nothing of the owner.
  for (const [year, tag] of [[again, 'again'], [ended, 'ended'], [won, 'won']]) await disputed(year, tag, 'needs_response')
  assert.deepEqual(await waiting(), [])
  await disputed(won, 'won', 'won')
  const lost = await disputed(again, 'again', 'lost'), other = await disputed(ended, 'ended', 'lost')
  const items = await waiting()
  assert.deepEqual(items.map(row => [row.kind, row.reference, row.invoice, row.amountCents, row.currency, row.date, row.subscription, row.accessEndsOn, row.choices]),
    [[again, lost], [ended, other]].map(([year, reference]) => ['dispute_lost', reference, year.invoice, 120000, 'USD', '2026-10-27', year.subscription, null, ['collect_again', 'end_access', 'leave']]))
  // The bill counts as paid and access goes on until a person decides.
  assert.equal((await api(`invoices/${again.invoice}`)).balanceCents, 0)
  assert.equal(await allowed(), 7)
  const home = await h.page('/app', owner)
  for (const item of items) assert.match(home, new RegExp(`/app/invoices/${item.invoice}#money-back`))
  assert.match(home, new RegExp(`Bill ${items[0].number}, Heron Books: \\$1,200\\.00 went back, lost card dispute`))
  assert.doesNotMatch(await h.page('/app', support), /went back/)

  // An agent reads the same facts without the customer's name, and cannot decide.
  const agent = await pairedAgent(h, owner), scope = 'read.money_taken_back'
  const read = await agent.tool('nectar.money.taken_back', {}, { token: await accessToken(agent, { scope }) })
  assert.equal(errorCode(read), null)
  assert.equal(read.result.structuredContent.stripeReports, true)
  assert.deepEqual(read.result.structuredContent.items, items.map(({ customerName, ...item }) => item))
  assert.equal((await agent.tool('nectar.money.taken_back', {}, { token: await accessToken(agent, { scope: 'read.reports' }) })).status, 403)
  const prepare = { bearer: (await api('credential.issue', { name: 'Bookkeeping agent', scopes: ['prepare'] })).key }
  assert.equal((await h.api('money-taken-back', prepare)).items.length, 2)
  const choice = { invoice: again.invoice, reference: lost, decision: 'collect_again', confirm: true }
  for (const who of [prepare, support]) await h.api('money-back.decide', who, choice, 403)
  assert.equal((await api('money-back.decide', { ...choice, confirm: '' }, 400)).error, 'confirmation_required')
  assert.equal((await decide(won.invoice, 'dispute-won', 'collect_again', 404)).error, 'money_back_not_open')

  // Collect again: the bill is owed once more, nobody is charged and nobody is written to.
  const mails = h.mails.length
  const both = await Promise.all([1, 2].map(() => h.raw('/api/nectar/money-back.decide', { cookie: owner, body: choice })))
  assert.ok(both.some(response => response.status === 200))
  assert.equal((await decide(again.invoice, lost, 'collect_again')).replayed, true)
  const open = await api(`invoices/${again.invoice}`)
  assert.deepEqual([open.balanceCents, open.processorReversals.length], [120000, 1])
  assert.deepEqual((await waiting()).map(row => row.reference), [other])
  await disputed(again, 'again', 'lost')
  assert.equal((await api(`invoices/${again.invoice}`)).balanceCents, 120000, 'Stripe saying it once more changes nothing')
  assert.equal(h.mails.length, mails)

  // End access: the ordinary cancellation closes the item. No credit repeats money the card company already took.
  const cancel = async ({ subscription }) => api('subscription.cancel', { subscription, revision: (await api(`subscriptions/${subscription}`)).revision, mode: 'immediate', effective_date: '2026-10-27', reason: 'Money went back' })
  await cancel(ended)
  assert.deepEqual(await waiting(), [])
  assert.equal(await allowed(), 6)
  assert.deepEqual([(await api(`invoices/${ended.invoice}`)).balanceCents, (await api(`invoices/${ended.invoice}`)).credits.length], [0, 0])
  // The bill's own page still offers to collect it.
  const page = await h.page(`/app/invoices/${ended.invoice}`, owner)
  assert.match(page, /Access ended on/)
  assert.match(page, /Collect again/)
  assert.doesNotMatch(page, />End access</)

  // A refund made in Stripe waits the same way, and each answer closes only its own item.
  const kept = await refunded(courtesy, 'courtesy', 30000), owed = await refunded(asked, 'asked', 50000), full = await refunded(stopped, 'stopped'), noted = await refunded(credited, 'credited', 20000)
  assert.deepEqual((await waiting()).map(row => [row.kind, row.reference, row.amountCents]).sort(), [[kept, 30000], [owed, 50000], [full, 120000], [noted, 20000]].map(row => ['refunded_in_stripe', ...row]).sort())
  await decide(courtesy.invoice, kept, 'leave')
  assert.equal((await decide(courtesy.invoice, kept, 'leave')).replayed, true)
  assert.equal((await api(`invoices/${courtesy.invoice}`)).balanceCents, 0)
  await cancel(stopped)
  assert.equal((await api(`invoices/${stopped.invoice}`)).credits.length, 0)
  await api('credit.issue', { invoice: credited.invoice, amount: '200.00', refund: noted, reason: 'Goods returned' })
  await decide(asked.invoice, owed, 'collect_again')
  assert.deepEqual(await waiting(), [])
  assert.equal((await api(`invoices/${asked.invoice}`)).balanceCents, 50000)
  // Owed again, so no credit note belongs to that refund, and reports count its money once.
  assert.equal((await api('credit.issue', { invoice: asked.invoice, amount: '500.00', refund: owed, reason: 'Twice' }, 409)).error, 'refund_payment_reversed')
  const journal = await api('revenue-journal?period=2026-10')
  assert.deepEqual(journal.refunds.map(row => row.reference).sort(), [kept, full, noted].sort())
  const payment = (await api('payments')).find(row => row.allocations.some(allocation => allocation.invoice === asked.invoice))
  assert.deepEqual(payment.refunds.map(row => [row.kind, row.amount_cents]), [['refund', 50000]])
  // A lost dispute stops every reminder to its customer until its own bill is opened again, also after access ended.
  await clock('2026-12-20T12:00:00Z')
  const due = async () => (await agent.tool('nectar.reminder.due', { limit: 5 }, { token: await accessToken(agent, { scope: 'read.reminder_due' }) })).result.structuredContent.invoices.map(row => [row.invoice, row.balanceCents, row.hold]).sort()
  assert.deepEqual(await due(), [[again.invoice, 120000, 'account_disputed'], [asked.invoice, 50000, 'account_disputed']].sort())
  await decide(ended.invoice, other, 'collect_again')
  assert.deepEqual(await due(), [[again.invoice, 120000, null], [asked.invoice, 50000, null], [ended.invoice, 120000, null]].sort())
  assert.ok(edge.calls.every(call => call.method === 'GET'), 'No answer charges a card or sends money')
}
