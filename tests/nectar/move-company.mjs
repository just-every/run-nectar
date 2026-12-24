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
  const customers = new Set(files.customers.data.filter((row, index) => index % 4 === 0 || !row.name || /^Trial /.test(row.name)).map(row => row.id)), mine = row => customers.has(of(row.customer))
  // One customer whose first bill is ahead has no billing email in Stripe.
  const silent = files.customers.data.find(row => row.name === 'Trial Amber Studio').id
  const latest = new Set(files.subscriptions.data.map(row => row.latest_invoice))
  const invoices = files.invoices.data.filter(row => mine(row) && (latest.has(row.id) || row.created >= Date.parse('2026-09-01') / 1000))
  // One customer signed up on a winter night just before midnight, so its summer renewals fall a day later.
  const late = files.subscriptions.data.find(row => mine(row) && row.status === 'active' && row.items.data[0].price.recurring.interval === 'month' && !row.discounts.length && [11, 0, 1].includes(new Date(row.billing_cycle_anchor * 1000).getUTCMonth()) && new Date(row.billing_cycle_anchor * 1000).getUTCDate() < 28)
  const atNight = value => Number.isInteger(value) && value > 1e9 ? value - value % 86400 + 4.5 * 3600 : Array.isArray(value) ? value.map(atNight) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, part]) => [key, atNight(part)])) : value
  for (const [list, key] of [[files.subscriptions.data, row => row.id], [invoices, row => row.parent.subscription_details.subscription], [next, row => row.subscription]])
    list.forEach((row, index) => { if (key(row) === late.id) list[index] = atNight(row) })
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
  const patient = files.subscriptions.data.find(row => row.collection_method === 'send_invoice' && row.status === 'active')
  patient.days_until_due = 45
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
  const nameless = files.customers.data.filter(row => !row.name)
  assert.ok(nameless.length)
  assert.equal(preview.attention.filter(row => /no name in Stripe/.test(row.reason)).length, nameless.length, 'An internal note never becomes the name on a bill unseen')
  assert.deepEqual(preview.attention.filter(row => /days to pay/.test(row.reason)).map(row => /gives this customer 45 days.*your usual 30/.test(row.reason)), [true], 'Only the customer with other terms is named')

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
  assert.deepEqual(check.held.filter(row => row.reasons.some(reason => /No captured Stripe invoice covers/.test(reason))).map(row => row.customer), [], 'A renewal near midnight is matched to its bill')

  const shadows = await api('shadow')
  assert.ok(shadows.some(row => row.compared === false && !row.reconciled))
  const initial = await h.page('/app/import', owner)
  const checked = await h.page('/app/import?check=yes', owner)
  const startPlan = `name="plan" value="${check.plan}"`
  assert.ok(!initial.includes(startPlan) && checked.includes(startPlan))
  const readyRows = [...checked.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)].map(match => match[1])
    .filter(row => row.includes('class="tag tone-good"')).map(row => row.match(/name="subscription" value="([^"]+)"/)?.[1]).filter(Boolean)
  assert.deepEqual(readyRows.sort(), check.ready.map(row => row.subscription).sort(), 'The table marks exactly the subscriptions in the plan as ready')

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
  const list = (stopped, lapsed) => ({ subscriptions: json('subscriptions', { ...files.subscriptions, data: files.subscriptions.data.map(row => row.id === lapsed ? { ...row, status: 'canceled', ended_at: Date.parse('2026-12-02T18:00:00Z') / 1000, cancellation_details: { comment: null, feedback: null, reason: 'payment_failed' } } : stopped && live.has(row.id) ? { ...row, cancel_at_period_end: true, cancel_at: row.items.data[0].current_period_end } : row) }) })
  assert.equal((await api('shadow.handover', list(false))).billedByBoth.length, live.size, 'Until Stripe is told to stop, both would bill')
  const handover = await api('shadow.handover', list(true))
  assert.deepEqual([handover.clear, handover.billedByBoth, handover.billedByNeither, handover.billedHere], [true, [], [], live.size])
  // Stripe gives up on an overdue customer after the change-over: their next bill here would be for a service that ended.
  const lapsed = adopted.stopInStripe.find(row => row.before > '2026-12-05'), ended = await api('shadow.handover', list(true, lapsed.stripe))
  assert.equal(ended.billedByNeither.length, 1)
  assert.match(ended.billedByNeither[0].do, new RegExp(`Stripe ended it on 2026-12-02, because its payments failed.*end it here before ${lapsed.before}`))
  await paidAfter(handover, await api('shadow.handover', { subscriptions: json('subscriptions', { ...files.subscriptions, data: [] }) }))

  // November here is November there, to the cent, and once.
  await h.advanceClock('2026-11-30T22:00:00Z')
  // Who renews today is Stripe's bill once more. The page offers no date that would bill them here too.
  const left = await h.page('/app/import', owner), offered = [...left.matchAll(/name="cutover_start" value="([^"]*)"/g)].map(match => match[1])
  assert.ok(offered.includes(''), 'Somebody renews on the day of the move')
  assert.deepEqual(offered.filter(date => date && date <= '2026-11-30'), [])
  assert.match(left, /Once it has, enter the renewal after that/)
  assert.match(await h.page('/app/billing', owner), /name="period"[^>]*value="2026-11"|value="2026-11"[^>]*name="period"/, 'A company billed ahead is offered the month whose bills are due')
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
    const page = await h.page(`/app/billing/${again.id}`, owner)
    const alert = page.match(/role="alert">.*?<span>([^<]+)<\/span>/)?.[1]
    assert.deepEqual(alert?.match(/\d+/g)?.map(Number), [numbers.length, issued.remaining], 'The owner sees the issued and unissued counts')
    assert.ok(page.includes('action="/app/do/invoice.finalise"') && page.includes(`name="run" value="${again.id}"`), 'The partially issued run can be finished')
    issued = await api(issued.next.action, issued.next.body); numbers.push(...issued.issued); requests++
  }
  assert.deepEqual([numbers.length, new Set(numbers).size, issued.refused], [rest.length, rest.length, []])
  assert.equal((await api(`runs/${again.id}`)).status, 'finalised')
  // The way out: from its own files alone another biller knows what each customer pays, how often, and through when it is paid for.
  const table = async name => {
    const from = h.invocations.length, text = await h.page(`/app/exports/${name}.csv`, owner), rows = [['']]
    for (const [, quoted, plain, end] of text.matchAll(/(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n)/g)) { rows.at(-1).push(quoted?.replace(/""/g, '"') ?? plain); if (end !== ',') rows.push(['']) }
    const [head, ...body] = rows.slice(0, -1).map(row => row.slice(1))
    return { rows: body.map(row => Object.fromEntries(head.map((key, n) => [key, row[n]]))), queries: Math.max(...h.invocations.slice(from).map(row => row.queries)) }
  }
  const { customer_id: credited } = (await api(`runs/${again.id}`)).invoices[0]
  await api('balance.goodwill', { customer: credited, amount: '15.00', reason: 'Credit left in Stripe' })
  const out = await table('subscriptions'), people = await table('customers')
  assert.deepEqual(people.rows.filter(row => row.goodwill_credit !== '0.00').map(row => [row.customer_id, row.goodwill_credit]), [[credited, '15.00']], 'Credit a customer still has goes along')
  assert.ok(Math.max(out.queries, people.queries) < 200, `A company of any size can take its files: ${out.queries} and ${people.queries} queries for ${out.rows.length} subscriptions`)
  for (const source of files.subscriptions.data.filter(row => live.has(row.id))) {
    const rows = out.rows.filter(row => row.provider_ref === source.id), { price } = source.items.data[0]
    assert.deepEqual([rows.length, rows[0].price_provider_ref, rows[0].currency, Number(rows[0].billing_interval_count)], [source.items.data.length, price.id, 'USD', price.recurring.interval_count * (price.recurring.interval === 'year' ? 12 : 1)], source.id)
    const lasting = [...source.discounts, files.customers.data.find(row => row.id === source.customer).discount].some(row => row && (row.end === null || row.end > source.items.data[0].current_period_end))
    assert.equal(Number(rows[0].bill_day), Number(dayOf(source.billing_cycle_anchor).slice(8)), `${source.id} keeps its own bill day, the 29th to 31st too`)
    assert.ok(!lasting || JSON.parse(rows[0].discounts_json).some(row => !row.effective_to || row.effective_to > rows[0].cutover_start), `${source.id} takes its discount along`)
  }
  assert.ok(out.rows.filter(row => row.billed_through).length >= numbers.length, 'The next biller sees what is already paid for')
  const settled = (await api(`runs/${again.id}`)).invoices.find(row => row.status === 'issued' && row.total_cents > 0), dollars = (settled.total_cents / 100).toFixed(2)
  // Months paid at Stripe and brought in are nobody's new order. The first bill paid here is one, and no first purchase.
  await api('webhook.dispatch', {})
  assert.deepEqual(await orders.table(h), [])
  const { payment } = await api('payment.record', { customer: settled.customer_id, amount: dollars, received_on: '2026-11-30', method: 'bank_transfer', reference: 'WIRE-1' })
  await api('payment.allocate', { payment, invoice: settled.id, amount: dollars })
  await api('webhook.dispatch', {}); await api('webhook.dispatch', {})
  assert.deepEqual((await orders.table(h)).map(row => row.replace(/^.*: /, '')), [`paid USD ${settled.total_cents}`])
  assert.equal(orders.last().firstOrderId, `earlier-than:${payment}`)
  const [wire, ...others] = (await table('payments')).rows
  assert.deepEqual([others.length, wire.reference, wire.amount, wire.unallocated, JSON.parse(wire.invoices_json), JSON.parse(wire.refunds_json)], [0, 'WIRE-1', dollars, '0.00', [{ number: settled.number, amount: dollars }], []], 'The next biller sees who paid what')
  assert.ok(people.rows.every(row => /^\d+$/.test(row.payment_terms_days) && Array.isArray(JSON.parse(row.stripe_customers_json))), 'Terms and the Stripe customer go along')
  // What the company earns a month, from its Stripe files alone. Nectar knows it from the move on, and says so.
  const monthly = source => {
    const { price, quantity } = source.items.data[0], months = price.recurring.interval_count * (price.recurring.interval === 'year' ? 12 : 1), close = Date.parse('2026-12-01T00:00:00-05:00') / 1000
    if (source.trial_end >= close || !['active', 'past_due', 'trialing'].includes(source.status) || source.cancel_at && source.cancel_at < close) return 0
    const coupons = (source.discounts.length ? source.discounts : [files.customers.data.find(row => row.id === source.customer).discount]).filter(row => row && (row.end === null || row.end >= close))
    const off = coupons.reduce((total, row) => total + (files.coupons.data.find(coupon => coupon.id === row.source.coupon).percent_off ?? 0), 0)
    return Math.round(price.unit_amount * quantity * (100 - off) / 100 / months)
  }
  const earned = await api('reports/normalized-mrr?period=2026-11'), here = files.subscriptions.data.filter(row => live.has(row.id))
  for (const source of here) {
    const [counted] = earned.entries.filter(row => row.number === source.id)
    assert.equal(counted.amountCents, monthly(source), `${source.id} counts what it pays a month`)
  }
  assert.deepEqual([earned.series.map(row => row.period), earned.knownFrom.month, earned.saas.months], [['2026-11'], '2026-11', []], 'Nobody is called a new customer because the company moved')
  assert.equal((await api('reports/normalized-mrr?period=2026-10', undefined, 409)).error, 'normalized_history_evidence_required')
  assert.match(await h.page('/app/reports/normalized-mrr?period=2026-11', owner), /Known from 2026-11/)
  // A customer takes a dearer plan in the middle of a paid month. The only owner confirms the exact difference in a second step.
  await applyPolicy(h, owner, 'lifecycle.policy', { credit_unused: true, reactivation_days: 30, proration_policy: 'invoice_now' })
  await h.advanceClock('2026-12-15T15:00:00Z')
  const [paid] = (await api(`runs/${again.id}`)).invoices.filter(row => row.status === 'issued' && row.lines?.length !== 0 && row.period_start <= '2026-12-01' && row.period_end > '2026-12-20' && row.period_end < '2027-01-15')
  const [item] = (await api(`subscriptions/${paid.subscription_id}`)).items, dear = (await api('product.create', { code: 'lone-owner-upgrade', name: 'Larger plan' })).id
  // One plan counts seats and the other does not, as when a single Stripe customer has five of one price.
  const price = (await api('price.create', { product: dear, kind: item.kind === 'seat' ? 'flat' : 'seat', unit_amount: '490', interval_unit: 'month', billing_timing: 'advance', taxable: true })).id
  const { change, quote } = await api('plan.change.prepare', { subscription: paid.subscription_id, item: item.id, price, quantity: 1, mode: 'immediate' })
  const days = (Date.parse(paid.period_end) - Date.parse('2026-12-15')) / 864e5, all = (Date.parse(paid.period_end) - Date.parse(paid.period_start)) / 864e5
  assert.ok(Math.abs(quote.delta.subtotalCents - (49000 - Number(item.unit_amount) * item.quantity * 100) * days / all) <= 1, 'The customer pays the difference for the days that are left')
  assert.ok((await h.page(`/app/subscriptions/${paid.subscription_id}`, owner)).includes('name="confirm_single"'))
  assert.equal((await api('plan.change.decide', { change, decision: 'approved' }, 409)).error, 'single_confirmation_required')
  await api('business.configure', { ...await api('business'), payment_terms_days: 0 })
  const upgrade = await api('plan.change.decide', { change, decision: 'approved', confirm_single: true })
  assert.equal((await api(`invoices/${upgrade.invoice}`)).due_date, '2026-12-15')
  assert.equal((await api(`subscriptions/${paid.subscription_id}?include_state=true`)).stateHistory.at(-1).state, 'active', 'A bill that is due today is not past due')
  assert.deepEqual([(await api(`invoices/${upgrade.invoice}`)).status, (await api(`invoices/${upgrade.invoice}`)).total_cents], ['issued', quote.delta.totalCents])
  // One more comes later: it signed up on 28 February at 22:00 here, 1 March in Stripe, so Stripe bills it on the last evening of every month.
  // Taken for "the 28th", its first bill here would wait until 28 January, and nobody would bill the 28 days from 31 December.
  const [model] = files.subscriptions.data.filter(row => live.has(row.id) && row.status === 'active' && !row.discounts.length && !row.trial_end && !files.customers.data.find(customer => customer.id === row.customer).discount && row.items.data.length === 1 && row.items.data[0].price.recurring.interval === 'month' && row.items.data[0].price.recurring.interval_count === 1)
  const bill = files.invoices.data.find(row => row.id === model.latest_invoice), second = value => Date.parse(value) / 1000, [from, to] = ['2026-12-01T03:00:00Z', '2027-01-01T03:00:00Z'].map(second)
  const copy = row => JSON.parse([model.id, model.customer, model.items.data[0].id, model.items.data[0].price.id, model.items.data[0].price.product, bill.id].reduce((text, id) => text.replaceAll(id, `${id}Eve`), JSON.stringify(row)))
  const eve = { ...copy(model), billing_cycle_anchor: second('2026-03-01T03:00:00Z'), start_date: second('2026-03-01T03:00:00Z') }, billed = copy(bill)
  Object.assign(eve.items.data[0], { current_period_start: from, current_period_end: to })
  Object.assign(billed, { number: 'EVE-1', created: from, period_start: from, period_end: from, payments: { ...billed.payments, data: [] }, status_transitions: { ...billed.status_transitions, finalized_at: from + 60 } })
  for (const line of billed.lines.data) line.period = { start: from, end: to }
  const alone = Object.fromEntries(Object.entries({ customers: [copy(files.customers.data.find(row => row.id === model.customer))], products: files.products.data.filter(row => row.id === model.items.data[0].price.product).map(copy), prices: files.prices.data.filter(row => row.id === model.items.data[0].price.id).map(copy), subscriptions: [eve], invoices: [billed] }).map(([name, data]) => [name, { ...files[name], data }]))
  const batch = { ...Object.fromEntries(Object.entries(alone).map(([name, list]) => [name, json(name, list)])), manifest: json('manifest', manifest(alone)), untaxed_reference: capture.untaxed_reference }
  await api('import.apply', { ...batch, fingerprint: (await api('import.preview', batch)).fingerprint })
  const evening = await api('shadow/check')
  assert.deepEqual(evening.ready.filter(row => row.stripe === eve.id).map(row => [row.cutover, row.firstInvoice.totalCents]), [['2026-12-31', billed.total]], JSON.stringify(evening.held.filter(row => row.stripe === eve.id)))
  await api('subscription.adopt', { subscription: evening.ready.find(row => row.stripe === eve.id).subscription, cutover_start: '2026-12-31', acknowledge_unreconciled: true })
  await h.advanceClock('2027-02-28T22:00:00Z')
  const evenings = []
  for (const period of ['2026-12', '2027-01', '2027-02']) for (const draft of (await api(`runs/${(await api('billrun.prepare', { period })).id}`)).invoices) if (draft.subscription_id === evening.ready.find(row => row.stripe === eve.id).subscription) evenings.push([draft.period_start, draft.period_end, draft.total_cents])
  assert.deepEqual(evenings, [['2026-12-31', '2027-01-31', billed.total], ['2027-01-31', '2027-02-28', billed.total], ['2027-02-28', '2027-03-31', billed.total]], 'The last evening of each month here too, and no day is missed')
  assert.ok(h.invocations.every(row => !row.refused), 'No request passes 1,000 database queries')
  console.log(`Issued ${rest.length} invoices in ${requests} requests; at most ${Math.max(...h.invocations.map(row => row.queries))} queries in one`)
  console.log(`Moved ${preview.create.customer} customers from Stripe Billing: ${live.size} subscriptions start here, undo, renewal dates, amounts, hand-over and first month passed`)
}
