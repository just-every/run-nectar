// The change-over from Chargebee: check, one owner decision, a second look at both billers, and the first bill here.
import assert from 'node:assert/strict'
import { accessToken } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { pairedAgent } from './billing-summary.mjs'
import { file } from './harness.mjs'
import { businessTimezone, yearlyCapture, yearlyUpload } from './chargebee-yearly.mjs'
import { cardsEdge } from './move-first-payment.mjs'
export { businessTimezone }

// The company's own Stripe account, through which Chargebee charged these cards.
const cards = cardsEdge(['larkspur', 'nordwind'].map(name => ({ object: 'customer', id: `cus_${name}`, livemode: true, invoice_settings: { default_payment_method: `pm_${name}` } })))
export const harnessOptions = () => ({ stripeFetch: cards.fetch })

/** Who paid by card in Chargebee is named with that card in the check, and linked with one yes. */
async function cardsGoOn(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status), looked = async () => (await api('shadow/check')).howCustomersPay
  assert.equal((await looked()).cardsToLink.customers, 0, 'no Stripe account is connected yet')
  await h.setBindings({ STRIPE_BILLING_SECRET: 'sk_live_fakeMove' })
  const { cardsToLink: { list }, noWay } = await looked(), why = name => noWay.find(row => row.customer === `${name} Example`)
  assert.deepEqual(list.map(row => [row.customer, row.stripe_customer_ref, row.paysByInvoice]).sort(), [['larkspur Example', 'cus_larkspur', false], ['nordwind Example', 'cus_nordwind', true]], 'an old card of somebody who pays by transfer is shown, and not ticked')
  assert.match(why('larkspur').do, /links their Stripe card/)
  assert.match(why('tamar').why, /^Chargebee names no Stripe card for them/, 'a card at another gateway cannot be charged from here')
  assert.match(await h.page('/app/import?check=yes', owner), /value="[^"]+ cus_larkspur" checked[\s\S]*Link the ticked cards/)
  const [{ customerId, account_ref, stripe_customer_ref }] = list.filter(row => !row.paysByInvoice)
  assert.equal((await api('collection.customers.bind', { customers: [`${customerId} ${account_ref} ${stripe_customer_ref}`], confirm: true })).linked, 1)
  const after = await looked()
  assert.deepEqual([after.savedCard.customers, after.cardsToLink.list.map(row => row.stripe_customer_ref)], [1, ['cus_nordwind']])
  await h.setBindings({ STRIPE_BILLING_SECRET: '' })
}

const seconds = iso => Date.parse(iso) / 1000

export async function chargebeeChangeOverFlow(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  await h.advanceClock('2026-12-23T18:00:00Z')
  const capture = yearlyCapture(), subscription = name => capture.subscriptions.list.find(row => row.subscription.id === `${name}-sub`).subscription
  // Seats added during the last term: a second, part-year invoice beside the renewal's.
  const juniper = capture.invoices.list.find(row => row.invoice.customer_id === 'juniper').invoice
  capture.invoices.list.push({ invoice: { ...juniper, id: 'QM-9', date: seconds('2026-06-01T17:00:00Z'), total: 18000, amount_paid: 18000, line_items: [{ ...juniper.line_items[1], id: 'juniper-9', quantity: 1, amount: 18000, discount_amount: 0, date_from: seconds('2026-06-01T17:00:00Z') }] } })
  // One already sold, starting later, with nothing billed yet; one renewal bill still unpaid.
  const sold = structuredClone(subscription('larkspur'))
  Object.assign(sold, { id: 'thistle-sub', status: 'future', start_date: seconds('2027-03-01T08:00:00Z'), next_billing_at: seconds('2027-03-01T08:00:00Z') })
  for (const key of ['started_at', 'current_term_start', 'current_term_end']) delete sold[key]
  capture.subscriptions.list.push({ subscription: sold })
  Object.assign(capture.invoices.list.find(row => row.invoice.customer_id === 'cobalt').invoice, { status: 'payment_due', amount_paid: 0, amount_due: 690000 })
  // Two of them saved a card in the company's own Stripe, one of whom pays by transfer today; a third card is at another gateway.
  for (const [name, gateway, auto_collection] of [['larkspur', 'stripe', 'on'], ['nordwind', 'stripe', 'off'], ['tamar', 'adyen', 'on']]) {
    Object.assign(capture.customers.list.find(row => row.customer.id === name).customer, { payment_method: { type: 'card', gateway, reference_id: `cus_${name}/pm_${name}`, status: 'valid' } })
    subscription(name).auto_collection = auto_collection
  }
  for (const name of ['subscriptions', 'invoices']) capture.manifest.files[name].count = capture[name].list.length
  const upload = yearlyUpload(capture), preview = await api('import.preview', upload)
  await api('import.apply', { ...upload, fingerprint: preview.fingerprint })

  const check = await api('shadow/check'), named = rows => new Map(rows.map(row => [row.chargebee.replace('-sub', ''), row])), ready = named(check.ready), held = named(check.held)
  assert.deepEqual([...ready].map(([name, row]) => [name, row.cutover, row.currency, row.firstInvoice.due, row.firstInvoice.totalCents]), [
    ['larkspur', '2027-01-04', 'USD', '2027-01-04', 469200], ['nordwind', '2027-01-11', 'EUR', '2027-01-11', 370200], ['tamar', '2027-01-14', 'GBP', '2027-01-14', 412500], ['leapday', '2027-02-28', 'USD', '2027-02-28', 226000],
  ], 'each starts at its renewal, in its own currency, at the amount Chargebee last billed for a whole term')
  assert.deepEqual(check.summary.firstInvoices, { '2027-01': { USD: { subscriptions: 1, totalCents: 469200 }, EUR: { subscriptions: 1, totalCents: 370200 }, GBP: { subscriptions: 1, totalCents: 412500 } }, '2027-02': { USD: { subscriptions: 1, totalCents: 226000 } } }, 'currencies are never added together')
  assert.deepEqual([...held.keys()].sort(), ['cobalt', 'juniper', 'thistle'])
  assert.match(held.get('juniper').reasons.join(' '), /billed its last period in 2 invoices \(QM-4, QM-9\)|billed its last period in 2 invoices \(QM-9, QM-4\)/)
  assert.match(held.get('cobalt').reasons.join(' '), /Chargebee will change it later \(2027-03-10\)/)
  assert.match(held.get('thistle').reasons.join(' '), /starts on 2027-03-01 and Chargebee has not billed it yet/)
  assert.deepEqual(check.ending.map(row => [row.chargebee, row.ends]), [['wicket-sub', '2027-01-17']])
  assert.deepEqual(check.staysInChargebee.openInvoices.map(row => [row.customer, row.currency, row.remainingCents]), [['cobalt Example', 'USD', 690000]], 'an unpaid old bill is still owed in Chargebee')
  assert.match(await h.page('/app/receivables', owner), /Not included: one Chargebee invoice that was still unpaid[\s\S]*cobalt Example<\/a>: [^<]*USD 6,900\.00/, 'nothing owed here never reads as nothing owed at all')
  assert.deepEqual((await api('ageing')).notIncluded.openAtPreviousBillers.map(row => [row.source, row.customer, row.currency, row.remainingCents]), [['chargebee', 'cobalt Example', 'USD', 690000]], 'an agent that asks who owes what hears of it too')
  const page = await h.page('/app/import?check=yes', owner)
  assert.match(page, /Start all 4 here/)
  assert.match(page, /No shadow draft yet/)
  assert.doesNotMatch(page, /Not reconciled/, 'nothing is called unreconciled before a draft exists to compare')
  assert.match(page, /does not stop Chargebee\. Set each one there to cancel at the end of its period/)

  await cardsGoOn(h, owner)
  assert.equal((await api('subscription.adopt', { plan: '0'.repeat(64) }, 409)).error, 'cutover_plan_changed')
  assert.equal((await api('subscription.adopt', { subscription: ready.get('nordwind').subscription, cutover_start: '2026-01-11' }, 409)).error, 'cutover_overlaps_previous_biller')
  assert.equal((await api('subscription.adopt', { subscription: held.get('juniper').subscription, cutover_start: '2027-01-20' }, 409)).error, 'shadow_not_reconciled')
  const adopted = await api('subscription.adopt', { plan: check.plan })
  assert.deepEqual([adopted.adopted, adopted.stopInChargebee.map(row => row.before)], [4, ['2027-01-04', '2027-01-11', '2027-01-14', '2027-02-28']])
  for (const name of ['juniper', 'cobalt', 'thistle']) await api('subscription.adopt', { subscription: held.get(name).subscription, cutover_start: held.get(name).cutover, acknowledge_unreconciled: true })

  // Until Chargebee is told to stop, both would bill. Cancelling at the end of the term clears it.
  const send = (rows, extra = {}) => api('shadow.handover', { subscriptions: file('subscriptions.json', JSON.stringify({ list: rows, ...extra }), 'application/json') }, extra.next_offset ? 400 : undefined)
  const rows = structuredClone(capture.subscriptions.list), before = await send(rows)
  assert.deepEqual([before.clear, before.billedByBoth.length, before.notMoved], [false, 7, ['pennant-sub']])
  // The same answer for an owner with a browser and nothing else.
  assert.match(await h.page('/app/import', owner), /Check who bills whom/)
  const onScreen = async list => { const form = new FormData(); form.set('subscriptions', new File([JSON.stringify({ list })], 'subscriptions.json', { type: 'application/json' })); return (await h.raw('/app/import/handover', { cookie: owner, form })).text() }
  assert.match(await onScreen(rows), /Not finished yet[\s\S]*Both would bill[\s\S]*nordwind-sub[\s\S]*Set it to cancel at the end of its current period in Chargebee[\s\S]*Never moved here[\s\S]*pennant-sub/)
  const live = new Set([...ready.keys(), ...held.keys()].map(name => `${name}-sub`))
  for (const { subscription: row } of rows) if (live.has(row.id)) Object.assign(row, row.id === 'thistle-sub' ? { status: 'cancelled', cancelled_at: seconds('2026-12-23T18:00:00Z') } : { status: 'non_renewing', cancelled_at: row.current_term_end })
  const after = await send(rows)
  assert.deepEqual([after.billedByBoth, after.billedByNeither.map(row => row.chargebee), after.billedHere], [[], [], 7], 'a sold subscription that begins here on its agreed first day leaves no gap when it is cancelled there')
  assert.equal((await send(rows, { next_offset: '["x"]' })).error, 'capture_incomplete')

  // An uplift agreed for this renewal: every line of a yearly plan with a discount, in one proposal.
  const uplifted = held.get('juniper').subscription, lines = (await api(`subscriptions/${uplifted}`)).items, quote = 'Juniper Example renews on 20 January 2027 with 5% on every line: Team USD 2,520.00, each extra seat USD 189.00.'
  const helper = { bearer: (await api('credential.issue', { name: 'Helper', scopes: ['prepare'] })).key }
  const agreed = await h.api('proposal.create', helper, { kind: 'amendment', title: 'Juniper: 5% from 20 January 2027', payload: { setup: true, source: { name: 'renewal letter', text: quote, execution_reference: 'countersigned 2 December 2026' },
    customer: { id: (await api(`subscriptions/${uplifted}`)).customer_id, quote: 'Juniper Example' }, subscription: { id: uplifted, effective_date: '2027-01-20', quote }, catalog: lines.map(line => ({ key: line.quantity === 1 ? 'team' : 'seat', existing: line.price_id, quote })),
    exceptions: [['team', '2520.00'], ['seat', '189.00']].map(([price, value]) => ({ kind: 'price_override', price, value, from: '2027-01-20', quote })) } })
  assert.equal(agreed.impact.periods[0].calculation.totalCents, 310590)
  assert.match(await h.page(`/app/proposals/${agreed.id}`, owner), /36 bills are previewed, because the plan has no end date/)
  await api('proposal.decide', { proposal: agreed.id, decision: 'approved' })
  assert.equal((await api(`subscriptions/${uplifted}/upcoming?period=2027-01`)).calculation.totalCents, 310590)

  // The first renewal here: one bill at the agreed price, for the year Chargebee did not bill.
  await h.advanceClock('2027-01-11T18:00:00Z')
  const billing = await (await h.raw('/app/billing', { cookie: owner })).text()
  assert.match(billing, /name="period"[^>]*value="2027-01"|value="2027-01"[^>]*name="period"/, 'plans billed ahead are due this month, not the month that ended')
  const run = await api('billrun.prepare', { period: '2027-01' }), bills = (await api(`runs/${run.id}`)).invoices
  assert.match(await h.page(`/app/billing/${run.id}`, owner), /Not due yet, so not drafted: [^<]*tamar Example \(due Jan 14, 2027\)/, 'a yearly bill of this month is named with its day, not with the end of the year it pays for')
  const nordwind = bills.filter(row => row.subscription_id === ready.get('nordwind').subscription)
  assert.deepEqual(nordwind.map(row => [row.period_start, row.period_end, row.total_cents, row.currency, row.status]), [['2027-01-11', '2028-01-11', 370200, 'EUR', 'draft']])
  assert.deepEqual((await api(`invoices/${nordwind[0].id}`)).lines.map(row => row.description.replace(/ \(v\d+\)/, '')).sort(), ['Extra seat — Yearly × 8 seats', 'Team — Yearly'], 'the customer reads names, never Chargebee ids')

  // The way back out: a file with an amount says in which money and for how long.
  const [subscriptions, customers] = await Promise.all(['subscriptions', 'customers'].map(name => h.page(`/app/exports/${name}.csv`, owner)))
  const [header, ...items] = subscriptions.trim().split('\r\n'), last = header.split(',').slice(-16)
  assert.deepEqual(last, ['currency', 'billing_interval', 'billing_interval_count', 'billing_timing', 'price_name', 'pricing_model', 'tiers_json', 'package_size', 'product_name', 'billing_anchor_date', 'discounts_json', 'price_provider_ref', 'collection', 'billed_through', 'bill_day', 'trial_payment'])
  const theirs = items.filter(line => line.includes('nordwind-sub'))
  assert.equal(theirs.length, 2); for (const line of theirs) assert.match(line, /,EUR,month,12,advance,Yearly,simple,,,[^,]+,\d{4}-\d\d-\d\d,\[\],/)
  assert.match(items.find(line => line.includes('juniper-sub')), /discount_percent/)
  assert.match(customers.split('\r\n')[0], /,currency,tax_exempt,tax_exempt_ref,tax_country,tax_number,language,payment_terms_days,purchase_order,invoice_settings_json,contacts_json,stripe_customers_json,goodwill_credit,charges_not_billed_json$/)

  // Their agent reads a moved customer like any other, by its ID or its Chargebee reference, also in the list of late bills.
  const [{ id: bill, customer_id: customer }] = nordwind
  // A raise prepared for one customer is still good after another customer's bill took the next number.
  const tamar = await api(`subscriptions/${ready.get('tamar').subscription}`), note = 'tamar Example pays GBP 2,028.00 for the Team plan from 14 January 2027.'
  const raise = await h.api('proposal.create', helper, { kind: 'amendment', title: 'Tamar: 4% on the plan', payload: { setup: true, source: { name: 'renewal letter', text: note, execution_reference: 'agreed 8 January 2027' },
    customer: { id: tamar.customer_id, quote: 'tamar Example' }, subscription: { id: tamar.id, effective_date: '2027-01-14', quote: note }, catalog: tamar.items.map(line => ({ key: line.quantity === 1 ? 'team' : 'seat', existing: line.price_id, quote: note })),
    exceptions: [{ kind: 'price_override', price: 'team', value: '2028.00', from: '2027-01-14', quote: note }] } })
  await api('invoice.approve', { invoice: bill, acknowledge: true })
  await api('invoice.finalise', { invoice: bill, issue_date: '2027-01-11' })
  await h.advanceClock('2027-01-13T18:00:00Z')
  assert.equal((await h.raw(`/cdn-cgi/local/scheduled?time=${Date.parse('2027-01-13T14:00:00Z')}&cron=${encodeURIComponent('0 14 * * *')}`)).status, 200)
  assert.equal((await api(`proposals/${raise.id}`)).stale, false, 'neither somebody else’s bill nor the daily check undoes a prepared raise')
  await api('proposal.decide', { proposal: raise.id, decision: 'approved' })
  await h.advanceClock('2027-03-20T18:00:00Z')
  const agent = await pairedAgent(h, owner), token = await accessToken(agent, { scope: 'read.customers read.subscriptions read.invoices read.payments read.reminder_due read.reminder_plan read.invoice_preview' })
  const ask = async (name, args) => { const { result } = await agent.tool(name, args, { token }); assert.ok(!result.isError, JSON.stringify(result)); return result.structuredContent }
  const { external_id } = await api(`customers/${customer}`)
  const [read, byReference, preview2027, late, plan] = await Promise.all([ask('nectar.customer.billing', { customer }), ask('nectar.customer.billing', { external_id }), ask('nectar.invoice.preview', { subscription: ready.get('nordwind').subscription, period: '2027-01' }), ask('nectar.reminder.due', {}), ask('nectar.reminder.plan', { customer })])
  assert.deepEqual([read.available, read.subscriptions.length, byReference], [true, 1, read])
  assert.deepEqual(preview2027.invoices.map(row => [row.state, row.totalCents]), [['issued', 370200]])
  assert.deepEqual(late.invoices.map(row => [row.customer, row.invoice, row.currency, row.balanceCents]), [[customer, bill, 'EUR', 370200]])
  assert.deepEqual([plan.currency, plan.balanceCents], ['EUR', 370200])

  // Leaving takes more than what is owed: when each payment came and what it paid, and the bills Chargebee issued.
  const received = await api('payment.record', { customer, method: 'bank_transfer', amount: '3702.00', reference: 'NORDWIND QN', received_on: '2027-03-19' })
  await api('payment.allocate', { payment: received.payment, invoice: bill, amount: '3702.00' })
  const rowsOf = async name => { const [names, ...lines] = (await h.page(`/app/exports/${name}.csv`, owner)).trim().split('\r\n'); return { names, lines } }
  const [payments, earlier] = await Promise.all([rowsOf('payments'), rowsOf('earlier-invoices')])
  assert.match(payments.names, /,received_on,amount,currency,method,reference,invoices,/)
  assert.equal(payments.lines.length, 1); assert.match(payments.lines[0], /,2027-03-19,3702\.00,EUR,bank_transfer,NORDWIND QN,[A-Z]+-\d+,/)
  assert.equal(earlier.lines.length, capture.invoices.list.length, 'every invoice that came over leaves again')
  assert.match(earlier.lines.find(line => line.startsWith('QM-9,')), /^QM-9,chargebee,invoice,paid,[^,]+,[^,]+,2026-06-01,.*,180\.00,0\.00,180\.00,0\.00,USD,/)
  assert.ok(earlier.lines.some(line => /,open,.*,6900\.00,0\.00,0\.00,6900\.00,/.test(line)), 'an unpaid one says what is unpaid')
  for (const name of ['payments', 'earlier-invoices']) assert.equal((await h.raw(`/app/exports/${name}.csv`)).status === 200, false)

  // A monthly customer follows in March. It signed up on 28 February at 19:00 here, 1 March in Chargebee, so it renews on the last evening of every month.
  // Taken for "the 28th", it would start here on 28 April, and nobody would bill the 28 days from 31 March.
  const [began, from, to] = ['2026-03-01T03:00:00Z', '2027-03-01T03:00:00Z', '2027-04-01T03:00:00Z'].map(seconds), line = { quantity: 1, unit_price: 5500, amount: 5500 }
  const lists = { customers: { customer: { id: 'evening', company: 'evening Example', email: 'evening@example.test', preferred_currency_code: 'USD' } },
    item_prices: { item_price: { id: 'monthly-USD', external_name: 'Monthly', item_type: 'plan', pricing_model: 'flat_fee', price: 5500, currency_code: 'USD', period_unit: 'month', period: 1, status: 'active' } },
    subscriptions: { subscription: { id: 'evening-sub', customer_id: 'evening', status: 'active', currency_code: 'USD', billing_period: 1, billing_period_unit: 'month', started_at: began, current_term_start: from, current_term_end: to, next_billing_at: to, auto_collection: 'on', subscription_items: [{ item_price_id: 'monthly-USD', item_type: 'plan', ...line }] } },
    invoices: { invoice: { id: 'QM-77', customer_id: 'evening', subscription_id: 'evening-sub', status: 'paid', currency_code: 'USD', date: from, tax: 0, total: 5500, amount_paid: 5500, amount_due: 0, price_type: 'tax_exclusive', line_items: [{ id: 'evening-0', entity_id: 'monthly-USD', entity_type: 'plan_item_price', subscription_id: 'evening-sub', quantity: 1, unit_amount: 5500, amount: 5500, discount_amount: 0, date_from: from, date_to: to }] } } }
  const later = yearlyUpload({ manifest: { source: 'chargebee', site: 'quill', files: Object.fromEntries(Object.keys(lists).map(name => [name, { count: 1, has_more: false }])) }, ...Object.fromEntries(Object.entries(lists).map(([name, row]) => [name, { list: [row] }])) })
  await api('import.apply', { ...later, fingerprint: (await api('import.preview', later)).fingerprint })
  const evening = await api('shadow/check')
  assert.deepEqual(evening.ready.map(row => [row.chargebee, row.cutover, row.firstInvoice.totalCents]), [['evening-sub', '2027-03-31', 5500]], JSON.stringify(evening.held))
  await api('subscription.adopt', { plan: evening.plan })
  await h.advanceClock('2027-05-31T18:00:00Z')
  const evenings = []
  for (const period of ['2027-03', '2027-04', '2027-05']) for (const draft of (await api(`runs/${(await api('billrun.prepare', { period })).id}`)).invoices) if (draft.subscription_id === evening.ready[0].subscription) evenings.push([draft.period_start, draft.period_end, draft.total_cents])
  assert.deepEqual(evenings, [['2027-03-31', '2027-04-30', 5500], ['2027-04-30', '2027-05-31', 5500], ['2027-05-31', '2027-06-30', 5500]], 'the last evening of each month here too, and no day is missed')
}
