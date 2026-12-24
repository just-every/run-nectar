// A one-person maker brings its business customers from Paddle, who was the seller until now. Every bill here
// is the price Paddle charged before tax, on the renewal date, and nobody is billed twice or by neither.
// Part of the move-edges journey, on its own installation.
import assert from 'node:assert/strict'
import { MOVE_AT, paddleCompany, paddleList, paddleManifest, ZONE } from '../fixtures/paddle-company.mjs'
import { csvRows } from './financial-reports.mjs'
import { file } from './harness.mjs'
import { applyPolicy } from './policy-helper.mjs'

export const businessTimezone = ZONE
export const harnessOptions = () => ({ localTime: MOVE_AT })

const json = (name, value) => file(`${name}.json`, JSON.stringify(value), 'application/json')

export async function paddleMoveFlow(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  const { data, next } = paddleCompany()
  const capture = changed => { const rows = { ...data, ...changed }; return { source: 'paddle', ...Object.fromEntries(Object.entries(rows).map(([name, list]) => [name, json(name, paddleList(list))])), manifest: json('manifest', paddleManifest(rows)) } }

  // The owner hears who the seller will be before anything is uploaded.
  const start = await h.page('/app/import?source=paddle', owner)
  assert.match(start, /your company becomes the seller and owes that tax/)
  assert.match(await h.page('/app/import', owner), /href="\/app\/import\?source=paddle"/)

  // A page that is missing, or a discount that cannot be read, never turns into a wrong bill.
  assert.equal((await api('import.preview', { ...capture(), transactions: json('transactions', { ...paddleList(data.transactions), meta: { pagination: { has_more: true } } }) }, 400)).error, 'capture_incomplete')
  assert.equal((await api('import.preview', { ...capture(), customers: json('customers', { list: [] }) }, 400)).error, 'not_a_paddle_list')
  const nameless = await api('import.preview', capture({ discounts: [] }))
  assert.ok(nameless.rejected.some(row => /without it the customer would be billed the full price/.test(row.reason)))

  const files = capture(), preview = await api('import.preview', files)
  assert.deepEqual(preview.create, { product: 1, price: 2, customer: 8, subscription: 8, invoice: 7 })
  assert.deepEqual(preview.rejected.map(row => row.reason.replace(/^\d+ /, '')).sort(), ['it is billed in EUR, and this company moves in USD', 'no subscription of this customer can move, so the customer stays at Paddle', 'transactions belong to customers who stay at Paddle; none was read'])
  assert.ok(preview.attention.some(row => /order number UUP-2271/.test(row.reason)))
  assert.equal(preview.attention.filter(row => /has tax inside it/.test(row.reason)).length, 1, 'The one price with tax inside is named before the move, not after')
  assert.match(preview.gaps[0], /your company is the seller and owes that tax itself/)
  const move = async (batch = files) => {
    const { fingerprint } = await api('import.preview', batch)
    let job = await api('import.apply', { ...batch, fingerprint })
    const id = job.job
    while (job.state === 'applying') job = await api('import.job', job.next.body)
    assert.equal(job.state, 'completed')
    return id
  }
  const first = await move()
  let undone = await api('import.job', { job: first, action: 'undo' })
  while (undone.state === 'undoing') undone = await api('import.job', { job: first, action: 'resume' })
  assert.equal((await api('customers')).length, 0, 'Undo leaves nothing of the move behind')
  // The company goes in two batches: the second has only a yearly price, and Paddle has touched the product since.
  const umber = data.businesses.find(row => row.name === 'Umber Press').customer_id, part = mine => capture({
    customers: data.customers.filter(row => mine(row.id)), ...Object.fromEntries(['addresses', 'businesses', 'subscriptions', 'transactions'].map(name => [name, data[name].filter(row => mine(row.customer_id))])) })
  const most = await move(part(id => id !== umber))
  for (const row of data.subscriptions) row.items = row.items.map(item => ({ ...item, product: { ...item.product, updated_at: '2026-10-02T17:00:00Z' } }))
  await move(part(id => id === umber))

  // A tax policy the owner has not reviewed stops every bill, so nothing is ready to start before that.
  await applyPolicy(h, owner, 'tax.declare', { tax_jurisdiction: 'OR', tax_mode: 'no_tax', tax_note: 'Synthetic: no sales tax in Oregon' })
  const early = await api('shadow/check')
  assert.equal(early.ready.length, 0)
  assert.ok(early.held.every(row => /has not reviewed the declared tax policy/.test(row.reasons.join())))
  await api('tax.review', { revision: (await api('business')).revision })

  const check = await api('shadow/check'), dayOf = at => new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(new Date(at))
  assert.equal(check.source, 'paddle')
  assert.deepEqual(check.ready.map(row => row.customer).sort(), ['Alder Press', 'Dovetail', 'Harbor Row', 'Ironwood', 'Saltbox', 'Umber Press'])
  for (const row of check.ready) assert.deepEqual([row.cutover, row.firstInvoice.due, row.firstInvoice.totalCents], [dayOf(next[row.paddle].at), dayOf(next[row.paddle].at), next[row.paddle].total], `${row.customer} keeps its date and its price before tax`)
  assert.match(check.ready.find(row => row.customer === 'Alder Press').attention, /Paddle, as the seller, added \$3\.84 of tax/)
  assert.match(check.held[0].reasons.join(), /pays \$12\.00 with \$0\.90 of tax inside it/)
  assert.deepEqual([check.held.length, check.ending.map(row => [row.customer, row.ends])], [1, [['Millrace', '2026-10-11']]])
  assert.deepEqual(check.staysInPaddle.openInvoices.map(row => [row.customer, row.remainingCents]), [['Umber Press', 480000]])
  // Reports read Paddle's months too, with its tax apart from the price.
  const report = async metric => (await api(`reports/${metric}?period=2026-09`)).totalCents
  assert.deepEqual([await report('billings'), await report('tax'), await report('mrr') > 0], [35904, 474, true])
  const page = await h.page('/app/import?check=yes', owner)
  assert.match(page, /Stop in Paddle before/)
  assert.match(page, /Start all 6 here/)

  const adopted = await api('subscription.adopt', { plan: check.plan }), live = new Set(adopted.stopInPaddle.map(row => row.paddle))
  assert.equal(adopted.adopted, 6)
  // Starting here stops nothing at Paddle, so the page goes on naming who must be stopped there, and by when.
  const after = await h.page('/app/import?source=paddle', owner)
  assert.match(after, /Now stop these in Paddle/)
  for (const row of adopted.stopInPaddle) assert.ok(after.includes(row.paddle))
  const list = stopped => ({ subscriptions: json('subscriptions', paddleList(data.subscriptions.map(row => stopped && live.has(row.id) ? { ...row, next_billed_at: null, scheduled_change: { action: 'cancel', effective_at: row.current_billing_period.ends_at, resume_at: null } } : row))) })
  assert.equal((await api('shadow.handover', list(false))).billedByBoth.length, 6, 'Until Paddle is told to stop, both would bill')
  const handover = await api('shadow.handover', list(true))
  assert.deepEqual([handover.clear, handover.billedHere, handover.stillInPaddle, handover.notMoved.length], [true, 6, 2, 1])

  // The first month here is Paddle's month before tax, once each.
  await h.advanceClock('2026-10-31T22:00:00Z')
  assert.match(await h.page('/app', owner), /6 subscriptions had a bill due on or before Oct 31, 2026 that has not been issued or drafted. Prepare October 2026/, 'What Paddle still bills is not late here')
  const run = await api('billrun.prepare', { period: '2026-10' }), drafts = (await api(`runs/${run.id}`)).invoices.filter(row => row.status === 'draft')
  assert.deepEqual(drafts.map(row => row.total_cents).sort((a, b) => a - b), [...live].map(id => next[id].total).sort((a, b) => a - b))
  // The evening preview prepares months before the move too; an empty one gives the owner nothing to review.
  assert.equal((await api(`runs/${(await api('billrun.prepare', { period: '2020-01' })).id}`)).invoices.length, 0)
  // One with only shadow bills, of who still pays Paddle, cannot be approved or finalized either.
  const shadows = (await api(`runs/${(await api('billrun.prepare', { period: '2026-09' })).id}`)).invoices
  assert.deepEqual([shadows.length > 0, shadows.every(row => row.status === 'shadow')], [true, true])
  const home = await h.page('/app', owner)
  assert.match(home, /1 draft bill run to review/)
  assert.doesNotMatch(home, /had a bill due/, 'A drafted bill waits for its approval, not for a bill run')
  const november = await api('billrun.prepare', { period: '2026-11' })
  const ahead = await h.page(`/app/billing/${november.id}`, owner)
  const hints = [...ahead.matchAll(/<p class="hint">([\s\S]*?)<\/p>/g)].map(match => match[1])
  const open = november.summary.open
  assert.ok(open.some(row => row.shadow) && open.some(row => !row.shadow))
  assert.ok(hints.some(hint => hint.includes('href="/app/import#shadow"')))
  for (const row of open) {
    assert.equal(hints.some(hint => hint.includes(`${row.customer} (`)), !row.shadow, row.customer)
  }

  // The way out: another service can bill the same from the file, with how often and what is taken off.
  const rows = csvRows(await h.page('/app/exports/subscriptions.csv', owner)), of = name => rows.find(row => row.customer_external_id === data.businesses.find(one => one.name === name).customer_id)
  const yearly = of('Umber Press'), reduced = of('Ironwood')
  assert.deepEqual([yearly.currency, yearly.billing_interval, yearly.billing_interval_count, yearly.billing_timing], ['USD', 'month', '12', 'advance'])
  assert.match(`${yearly.product_name} ${yearly.price_name}`, /yearly/i, 'the plan is named in words, not only by the previous biller’s reference')
  const settings = await api(`customers/${(await api('customers')).find(row => row.name === 'Umber Press').id}`)
  await api('customer.update', { customer: settings.id, revision: settings.revision, name: settings.name, billing_email: settings.billing_email, invoice_settings: { paymentTermsDays: 45, poNumber: 'UP-77' } })
  const card = csvRows(await h.page('/app/exports/customers.csv', owner)).find(row => row.name === 'Umber Press')
  assert.deepEqual([card.currency, card.payment_terms_days, card.purchase_order, card.contacts_json], ['USD', '45', 'UP-77', '[]'])
  assert.deepEqual(JSON.parse(reduced.discounts_json).map(row => [row.kind, row.value, row.effective_to]), [['discount_percent', '20.00', '2027-04-09']])

  // Erasing one customer withdraws the captured files that name it.
  const swiss = (await api('customers')).find(row => row.external_id === data.customers.find(row => /zurich/.test(row.email)).id)
  const request = await api('erasure.request', { customer: swiss.id })
  await api('erasure.verify', { request: request.id, reason: 'Invented customer, checked', evidence: file('verify.txt', 'Checked') })
  await api('erasure.approve', { request: request.id, confirm: true })
  const kept = (await api('imports')).find(row => row.id === most).originalFiles.filter(row => row.available).map(row => row.name).sort()
  assert.deepEqual(kept, ['businesses.json', 'discounts.json', 'manifest.json'])
  assert.equal((await api('import.preview', files, 409)).error, 'erased_import_source')
  console.log('Moved a maker’s business customers from Paddle: seller and tax said first, prices, dates, undo, hand-over and first month passed')
}
