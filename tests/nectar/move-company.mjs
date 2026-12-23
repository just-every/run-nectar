// A company with 220 customers leaves Stripe Billing in one sitting. A quarter
// of it moves here, through the ordinary doors: nobody is billed twice or
// missed, and the first month is what Stripe would have billed.
import assert from 'node:assert/strict'
import { MOVE_DAY, manifest, stripeCompany, ZONE } from '../fixtures/stripe-company.mjs'
import { summaryAgent } from './billing-summary.mjs'
import { file } from './harness.mjs'
import { cardsEdge, firstPaymentFlow } from './move-first-payment.mjs'
import { applyPolicy } from './policy-helper.mjs'
import { stripeMoveCommand } from './stripe-move-command.mjs'
import { ordersReceiver } from './webhook-orders.mjs'

const edge = cardsEdge(), orders = ordersReceiver(), instant = `${MOVE_DAY}T14:30:00Z`
export const businessTimezone = ZONE
export const harnessOptions = () => ({ localTime: instant, stripeFetch: edge.fetch, webhookFetch: orders.fetch, queryLimit: 1000 })

const json = (name, value) => file(`${name}.json`, JSON.stringify(value), 'application/json')

/** Every fourth customer, with invoices since September and each subscription's latest one. */
function quarter() {
  const { files, next } = stripeCompany(), of = value => typeof value === 'string' ? value : value?.id
  const customers = new Set(files.customers.data.filter((row, index) => index % 4 === 0 || /^Trial /.test(row.name)).map(row => row.id)), mine = row => customers.has(of(row.customer))
  // One customer whose first bill is ahead has no billing email in Stripe.
  const silent = files.customers.data.find(row => row.name === 'Trial Amber Studio').id
  const latest = new Set(files.subscriptions.data.map(row => row.latest_invoice))
  const invoices = files.invoices.data.filter(row => mine(row) && (latest.has(row.id) || row.created >= Date.parse('2026-09-01') / 1000))
  const kept = new Set(invoices.map(row => row.id)), intents = new Set(invoices.flatMap(row => row.payments.data.map(paid => paid.payment.payment_intent)))
  const payments = files.payments.data.filter(row => intents.has(row.payment_intent)), charges = new Set(payments.map(row => row.id))
  const data = { customers: files.customers.data.filter(row => customers.has(row.id)).map(row => row.id === silent ? { ...row, email: null } : row), subscriptions: files.subscriptions.data.filter(mine), invoices, payments,
    refunds: files.refunds.data.filter(row => charges.has(row.charge)), disputes: files.disputes.data.filter(row => charges.has(row.charge)), credit_notes: files.credit_notes.data.filter(row => kept.has(row.invoice)) }
  return { files: Object.fromEntries(Object.entries(files).map(([name, list]) => [name, data[name] ? { ...list, data: data[name] } : list])), next }
}

export async function moveCompanyFlow(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  await applyPolicy(h, owner, 'tax.declare', { tax_jurisdiction: 'NY', tax_mode: 'flat_rate', tax_rate: '8', tax_note: 'As charged in Stripe' })
  await api('tax.review', { revision: (await api('business')).revision })
  await stripeMoveCommand(h, owner)
  const { files, next } = quarter()
  const capture = { ...Object.fromEntries(Object.entries(files).map(([name, list]) => [name, json(name, list)])), manifest: json('manifest', manifest(files)), untaxed_reference: 'No duty to collect tax where this customer is' }
  const move = async () => {
    const preview = await api('import.preview', capture)
    const applied = await api('import.apply', { ...capture, fingerprint: preview.fingerprint })
    let job = applied
    // The invoices land last: until then the check must not call the book unproven.
    if (job.state === 'applying') {
      assert.equal((await api('shadow/check', undefined, 409)).error, 'move_unfinished')
      assert.match(await h.page('/app/import?check=yes', owner), /The move above is not finished/)
    }
    while (job.state === 'applying') { assert.equal(job.next.action, 'import.job'); job = await api('import.job', job.next.body) }
    assert.equal(job.state, 'completed')
    return { preview, job: applied.job }
  }

  await orders.connect(api)
  // A yearly, discounted book can be taken back whole, then moved again.
  const first = await move()
  let undone = await api('import.job', { job: first.job, action: 'undo' })
  while (undone.state === 'undoing') undone = await api('import.job', { job: first.job, action: 'resume' })
  assert.equal((await api('customers')).length, 0, 'Undo leaves nothing of the move behind')
  const { preview } = await move()
  assert.deepEqual(preview.create, first.preview.create)

  // What arrived is what Stripe exported.
  const check = await api('shadow/check'), invoices = files.invoices.data.filter(row => row.status !== 'draft' && row.currency === 'usd')
  const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0)
  assert.equal(sum(check.arrived.documents.filter(row => row.kind === 'invoice'), 'totalCents'), sum(invoices, 'total'))
  assert.equal(sum(check.arrived.documents.filter(row => row.kind === 'invoice'), 'n'), invoices.length)
  assert.equal(check.arrived.customers, new Set(files.customers.data.map(row => row.id)).size)
  assert.equal(sum(check.staysInStripe.openInvoices, 'remainingCents'), sum(invoices.filter(row => row.status === 'open'), 'amount_remaining'))

  // Every ready subscription keeps its amount and its renewal date.
  const renewals = new Map(next.map(row => [row.subscription, row])), dayOf = at => new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(at * 1000)
  assert.ok(check.ready.length > 40)
  for (const row of check.ready) {
    const stripe = renewals.get(row.stripe)
    if (stripe.stops) assert.ok(!row.firstInvoice && /without a payment method/.test(row.attention), `${row.customer} is not billed after a trial without a card`)
    else assert.equal(row.firstInvoice.totalCents, stripe.total, `${row.customer} keeps the price Stripe would have charged`)
    assert.ok(Math.abs(Date.parse(row.cutover) - Date.parse(dayOf(stripe.at))) <= 86400000, `${row.customer} keeps the renewal date`)
  }
  for (const row of [...check.held, ...check.ending]) assert.ok(row.reasons?.length || row.ends, 'Whatever stays in Stripe says why')

  assert.match(await h.page('/app/import?check=yes', owner), new RegExp(`Start all ${check.ready.length} here`))

  // An agent asked about last month passes on Stripe's own October, to the cent, before anything starts here.
  const { agent } = await summaryAgent(h, owner)
  const { structuredContent: last } = (await agent.tool('nectar.switch.preview', {})).result
  const moved = new Set([...check.ready, ...check.held, ...check.ending].map(row => row.stripe)), october = invoices.filter(row => row.total && row.status !== 'void' && moved.has(row.parent.subscription_details.subscription) && dayOf(row.status_transitions.finalized_at).startsWith('2026-10'))
  assert.deepEqual(last.measures.slice(0, 2).map(row => row.old), [String(october.length), `$${(sum(october, 'total') / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`])
  assert.doesNotMatch(JSON.stringify(last), /@|Bakery|Clinic/)

  const paidAfter = await firstPaymentFlow(h, owner, { check, edge, instant: Date.parse(instant), agent })

  // One owner decision starts them all; a stale plan starts none.
  const stale = await api('subscription.adopt', { plan: '0'.repeat(64) }, 409)
  assert.equal(stale.error, 'cutover_plan_changed')
  const adopted = await api('subscription.adopt', { plan: check.plan })
  assert.equal(adopted.adopted, check.ready.length)
  const live = new Set(adopted.stopInStripe.map(row => row.stripe))
  const list = stopped => ({ subscriptions: json('subscriptions', { ...files.subscriptions, data: files.subscriptions.data.map(row => stopped && live.has(row.id) ? { ...row, cancel_at_period_end: true, cancel_at: row.items.data[0].current_period_end } : row) }) })
  assert.equal((await api('shadow.handover', list(false))).billedByBoth.length, live.size, 'Until Stripe is told to stop, both would bill')
  const handover = await api('shadow.handover', list(true))
  assert.deepEqual([handover.clear, handover.billedByBoth, handover.billedByNeither, handover.billedHere], [true, [], [], live.size])
  await paidAfter(handover, await api('shadow.handover', { subscriptions: json('subscriptions', { ...files.subscriptions, data: [] }) }))

  // November here is November there, to the cent, and once.
  await h.advanceClock('2026-11-30T22:00:00Z')
  const due = next.filter(row => live.has(row.subscription) && !row.stops && dayOf(row.at) < '2026-12-01')
  const run = await api('billrun.prepare', { period: '2026-11' })
  const drafts = (await api(`runs/${run.id}`)).invoices.filter(row => row.status === 'draft')
  assert.deepEqual([drafts.length, sum(drafts, 'total_cents')], [due.length, sum(due, 'total')], 'The first month equals what Stripe would have billed')
  assert.equal((await api('reports/unbilled?period=2026-11')).totalCents, 0, 'Month-end reports read a book that is billed ahead')
  const [one] = drafts.filter(row => row.total_cents > 0)
  await api('invoice.approve', { invoice: one.id, acknowledge: true })
  await api('invoice.finalise', { invoice: one.id, issue_date: '2026-11-30' })
  const again = await api('billrun.prepare', { period: '2026-11' })
  assert.ok(!(await api(`runs/${again.id}`)).invoices.some(row => row.status === 'draft' && row.subscription_id === one.subscription_id), 'An issued renewal is never drafted again')
  // The rest is approved in one request and issued over as many as Cloudflare's 1,000 queries need, each invoice once.
  const rest = (await api(`runs/${again.id}`)).invoices.filter(row => row.status === 'draft')
  assert.equal((await api('invoice.approve', { run: again.id, acknowledge: true })).approved, rest.length)
  let issued = await api('invoice.finalise', { run: again.id, issue_date: '2026-11-30' }), requests = 1
  const numbers = [...issued.issued]
  while (issued.next) {
    assert.equal(issued.remaining, rest.length - numbers.length)
    issued = await api(issued.next.action, issued.next.body); numbers.push(...issued.issued); requests++
  }
  assert.deepEqual([numbers.length, new Set(numbers).size, issued.refused], [rest.length, rest.length, []])
  assert.equal((await api(`runs/${again.id}`)).status, 'finalised')

  // Months paid at Stripe and brought in are nobody's new order. The first bill paid here is one, and no first purchase.
  await api('webhook.dispatch', {})
  assert.deepEqual(await orders.table(h), [])
  const { payment } = await api('payment.record', { customer: one.customer_id, amount: String(one.total_cents / 100), received_on: '2026-11-30', method: 'bank_transfer', reference: 'First transfer here' })
  await api('payment.allocate', { payment, invoice: one.id, amount: String(one.total_cents / 100) })
  await api('webhook.dispatch', {}); await api('webhook.dispatch', {})
  assert.deepEqual((await orders.table(h)).map(row => row.replace(/^.*: /, '')), [`paid USD ${one.total_cents}`])
  assert.equal(orders.last().firstOrderId, `earlier-than:${payment}`)
  assert.ok(h.invocations.every(row => !row.refused), 'No request passes 1,000 database queries')
  console.log(`Issued ${rest.length} invoices in ${requests} requests; at most ${Math.max(...h.invocations.map(row => row.queries))} queries in one`)
  console.log(`Moved ${preview.create.customer} customers from Stripe Billing: ${live.size} subscriptions start here, undo, renewal dates, amounts, hand-over and first month passed`)
}
