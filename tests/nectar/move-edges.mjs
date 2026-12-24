// The awkward subscriptions of a move from Stripe Billing: each is billed once,
// at the price and tax Stripe would have charged, or stays in Stripe and says why.
import assert from 'node:assert/strict'
import { EURO_MOVE_DAY, EURO_ZONE, euroManifest, stripeEuroCompany } from '../fixtures/stripe-euro-company.mjs'
import { file } from './harness.mjs'
import { moveYear } from './move-year.mjs'
import { runIsolated } from './isolated.mjs'
import { applyPolicy } from './policy-helper.mjs'

export const businessTimezone = EURO_ZONE
export const harnessOptions = () => ({ localTime: `${EURO_MOVE_DAY}T09:30:00Z` })
const json = (name, value) => file(`${name}.json`, JSON.stringify(value), 'application/json')
const at = day => Date.parse(`${day}T12:00:00Z`) / 1000

/** Adds a copy of one fixture customer, with everything it owns, changed for one case. */
function add(files, from, key, change) {
  const copy = list => list.data.filter(row => JSON.stringify(row).includes(`_Fe_${from}"`))
    .map(row => JSON.parse(JSON.stringify(row).replaceAll(`_Fe_${from}`, `_Fe_${key}`).replaceAll(`FE-${from.toUpperCase()}`, `FE-${key.toUpperCase()}`)))
  const [customer] = copy(files.customers), [sub] = copy(files.subscriptions), [invoice] = copy(files.invoices)
  customer.name = key
  change({ sub, item: sub.items.data[0], invoice, line: invoice.lines.data[0] })
  files.customers.data.push(customer); files.subscriptions.data.push(sub); files.invoices.data.push(invoice); files.payments.data.push(...copy(files.payments))
}
const period = ({ item, invoice, line }, start, end) => {
  item.current_period_start = invoice.period_start = invoice.created = line.period.start = at(start)
  item.current_period_end = invoice.period_end = line.period.end = at(end)
}
const discount = ({ sub }, coupon, start, end = null) => { sub.discounts = [{ id: `di_${sub.id}`, object: 'discount', end: end && at(end), source: { coupon, type: 'coupon' }, start: at(start), subscription: sub.id }] }

function company() {
  const files = stripeEuroCompany(), five = files.coupons.data[0]
  files.coupons.data.push({ ...five, id: 'ONCE5', duration: 'once' }, { ...five, id: 'THREE5', duration: 'repeating', duration_in_months: 3 }, { ...five, id: 'HALF', amount_off: null, currency: null, percent_off: 50, duration: 'once' })
  const weekly = { ...structuredClone(files.prices.data[0]), id: 'price_FeWeek', recurring: { interval: 'week', interval_count: 1, meter: null, usage_type: 'licensed' } }
  files.prices.data.push(weekly)
  add(files, 'alder', 'sameday', ({ sub }) => { sub.status = 'canceled'; sub.canceled_at = sub.ended_at = sub.start_date + 3600 })
  // Renewed this morning: Stripe still holds the new bill as a draft.
  add(files, 'alder', 'today', x => { period(x, '2026-10-03', '2026-11-03'); x.sub.start_date = x.sub.billing_cycle_anchor = at('2026-10-03'); x.item.current_period_start = at('2026-11-03'); x.item.current_period_end = at('2026-12-03') })
  add(files, 'alder', 'weekly', x => { period(x, '2026-10-29', '2026-11-05'); x.item.price = weekly; x.line.pricing.price_details.price = weekly.id; x.sub.start_date = x.sub.billing_cycle_anchor = at('2026-10-01'); discount(x, 'FRIENDS5', '2026-10-01') })
  add(files, 'hazel', 'once', x => discount(x, 'ONCE5', '2026-10-31'))
  add(files, 'hazel', 'three', x => discount(x, 'THREE5', '2026-10-31', '2027-01-31'))
  add(files, 'hazel', 'half', x => { period(x, '2026-10-31', '2026-12-30'); x.sub.billing_cycle_anchor = x.sub.trial_end = at('2026-12-30'); discount(x, 'HALF', '2026-10-31') })
  add(files, 'hazel', 'lowrate', ({ sub }) => { sub.default_tax_rates = [{ ...sub.default_tax_rates[0], id: 'txr_FeLow', percentage: 9 }] })
  add(files, 'hazel', 'returns', () => {})
  add(files, 'alder', 'cent', ({ invoice }) => { for (const field of ['total', 'amount_due', 'amount_paid']) invoice[field]--; invoice.total_taxes[0].amount-- })
  add(files, 'alder', 'paused', ({ sub }) => { sub.pause_collection = { behavior: 'void', resumes_at: null } })
  add(files, 'alder', 'double', () => {})
  const billed = files.invoices.data.at(-1)
  files.invoices.data.push({ ...structuredClone(billed), id: `${billed.id}_again`, number: 'FE-AGAIN', payments: { ...billed.payments, data: [] } })
  return files
}

export async function moveEdgesFlow(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  await api('business.configure', { revision: (await api('business')).revision, legal_name: 'Fennel Rota Teoranta', address: '4 Quay Street, Galway', address_country: 'IE', address_region: 'County Galway', currency: 'EUR', timezone: EURO_ZONE, invoice_prefix: 'FEN', payment_terms_days: 14 })
  await applyPolicy(h, owner, 'tax.declare', { tax_country: 'IE', tax_mode: 'vat', tax_rate: '23', tax_registration: 'IE1234567T', tax_note: 'As charged in Stripe' })
  await api('tax.review', { revision: (await api('business')).revision })
  const files = company(), capture = { ...Object.fromEntries(Object.entries(files).map(([name, list]) => [name, json(name, list)])), manifest: json('manifest', euroManifest(files)) }
  const preview = await api('import.preview', capture)
  let job = await api('import.apply', { ...capture, fingerprint: preview.fingerprint })
  while (job.state === 'applying') job = await api('import.job', job.next.body)

  const why = key => preview.rejected.filter(row => row.location.includes(`(sub_Fe_${key})`)).map(row => row.reason).join(' ')
  assert.match(why('sameday'), /canceled on the day it started/)
  assert.match(why('weekly'), /an amount off every weekly bill/)
  assert.match(why('lowrate'), /tax it at 9%, while Nectar would charge 23%/)
  // Resumed in Stripe, the paused one comes with a capture of its own, although Stripe changed the customer too. What is here stays.
  assert.ok(why('paused') && !(await api('shadow')).some(row => row.provider_ref === 'sub_Fe_paused'))
  const own = structuredClone(files), of = value => typeof value === 'string' ? value : value?.id
  for (const name of ['customers', 'subscriptions', 'invoices', 'payments']) own[name].data = own[name].data.filter(row => (name === 'customers' ? row.id : of(row.customer)) === 'cus_Fe_paused')
  own.subscriptions.data[0].pause_collection = null
  Object.assign(own.customers.data[0], { next_invoice_sequence: 9, name: 'Paused elsewhere' })
  const bring = async change => { change?.(own); return { ...Object.fromEntries(Object.entries(own).map(([name, list]) => [name, json(name, list)])), manifest: json('manifest', { ...euroManifest(own), seat_prices: ['price_FeSeat'] }) } }
  const later = await bring(), seen = await api('import.preview', later)
  assert.deepEqual([seen.create.customer, seen.create.subscription], [0, 1])
  assert.ok(seen.rejected.some(row => row.location.includes('(cus_Fe_paused)') && row.reason))
  assert.ok(seen.attention.some(row => row.reason && own.invoices.data.some(invoice => row.location.includes(invoice.id))))
  assert.equal((await api('import.apply', { ...later, fingerprint: seen.fingerprint })).state, 'completed')
  assert.equal((await api('import.preview', later)).fingerprint, seen.fingerprint)
  assert.deepEqual((await api('customers')).filter(row => row.external_id === 'cus_Fe_paused').map(row => row.name), ['paused'])
  const resumed = (await api('shadow')).filter(row => row.provider_ref === 'sub_Fe_paused')
  assert.deepEqual(resumed.map(row => row.compared), [false])
  assert.ok((await api('shadow/check')).held.find(row => row.subscription === resumed[0].id).reasons.length)
  // A price that would be read another way than before is named, and nothing lands.
  const other = await bring(own => { own.subscriptions.data[0].items.data[0].quantity = 3 }), refused = await api('import.preview', other, 409)
  assert.deepEqual([refused.error, refused.detail.map(row => row.record)], ['stripe_capture_conflicts_with_import', ['prices.json #1 (price_FeStudio)']])

  const handover = async (data = []) => api('shadow.handover', { subscriptions: json('subscriptions', { ...files.subscriptions, data }) })
  const missing = await handover()
  assert.deepEqual([missing.clear, missing.billedByNeither.length > 8], [false, true], 'A list without them never says the change-over is clear')

  const checked = async () => { const check = await api('shadow/check'), of = rows => new Map(rows.map(row => [row.stripe.slice(7), row])); return { plan: check.plan, ready: of(check.ready), held: of(check.held) } }
  const first = await checked()
  assert.match(first.held.get('today').reasons.join(' '), /Stripe bills it again/)
  assert.deepEqual(['once', 'three', 'half', 'returns'].map(key => first.ready.get(key).firstInvoice.totalCents), [11685, 11685, 6150, 12300])

  // Last month as if already switched: billed twice and one cent out are told apart, and looking changes nothing.
  const books = async () => (await h.database.prepare(`SELECT (SELECT COUNT(*) FROM nc_invoices) AS invoices, (SELECT COUNT(*) FROM nc_bill_runs) AS runs, (SELECT COUNT(*) FROM nc_audit) AS audit,
    (SELECT COUNT(*) FROM nc_subscriptions WHERE billing_mode = 'shadow') AS shadow`).all()).results[0]
  const before = [await books(), h.mails.length], switched = await h.page('/app/import/switch', owner)
  assert.match(switched, /<td[^>]*>[^<]*<a[^>]*>double<\/a>[\s\S]*?Stripe billed a customer twice for one period[\s\S]*?EUR 246\.00 on 2 invoices/)
  assert.match(switched, /<a[^>]*>cent<\/a>[\s\S]*?A customer billed EUR 0\.01 more by Nectar[\s\S]*?EUR 122\.99[\s\S]*?EUR 123\.00/)
  assert.deepEqual([await books(), h.mails.length], before)
  assert.equal((await api('subscription.adopt', { plan: first.plan })).adopted, first.ready.size)

  // Ended here before it started, and still stopping in Stripe: nobody bills. Taken back in Stripe: Stripe does, and only Stripe.
  const { subscription, cutover } = first.ready.get('returns'), row = files.subscriptions.data.find(sub => sub.id === 'sub_Fe_returns')
  await api('subscription.end', { subscription, revision: (await api(`subscriptions/${subscription}`)).revision, end_date: cutover })
  const about = result => [result.billedByBoth, result.billedByNeither].map(rows => rows.some(item => item.stripe === row.id))
  assert.deepEqual(about(await handover([{ ...row, cancel_at_period_end: true, cancel_at: at('2026-11-14') }])), [false, true])
  assert.deepEqual(about(await handover([row])), [false, false])

  // Stripe billed this one again after the capture. The owner starts it on its own, from the renewal Stripe has not billed.
  await h.advanceClock('2026-11-11T10:00:00Z')
  const late = (await checked()).held.get('today')
  assert.match(late.reasons.join(' '), /has billed again.*on its own with subscription\.adopt/)
  // Once Stripe's last bill and Nectar's agree, a start on 3 November would still bill 3 November to 3 December a second time: 100.00 plus tax.
  const october = await api('billrun.prepare', { period: '2026-10' })
  assert.equal((await api(`runs/${october.id}`)).invoices.find(row => row.subscription_id === late.subscription).comparison.incumbent.reconciled, true)
  const again = await api('subscription.adopt', { subscription: late.subscription, cutover_start: '2026-11-03' }, 409)
  assert.deepEqual([again.error, again.detail], ['cutover_billed_by_previous_biller', { later: '2026-12-03' }])
  assert.match(await h.page('/app/import', owner), /Stripe is stopped and does not bill this renewal/)
  await api('subscription.adopt', { subscription: late.subscription, cutover_start: '2026-12-03', acknowledge_unreconciled: true })

  await h.advanceClock('2027-02-20T10:00:00Z')
  const billed = {}
  for (const month of ['2026-11', '2026-12', '2027-01', '2027-02']) {
    const run = await api('billrun.prepare', { period: month })
    for (const draft of (await api(`runs/${run.id}`)).invoices) (billed[draft.external_id.slice(7)] ??= []).push(`${draft.period_start} ${draft.subtotal_cents}`)
  }
  assert.deepEqual(billed.once, ['2026-11-14 9500', '2026-12-14 10000', '2027-01-14 10000', '2027-02-14 10000'])
  assert.deepEqual(billed.three, ['2026-11-14 9500', '2026-12-14 9500', '2027-01-14 9500', '2027-02-14 10000'])
  assert.deepEqual(billed.half, ['2026-12-30 5000', '2027-01-30 10000'])
  assert.deepEqual(billed.today, ['2026-12-03 10000', '2027-01-03 10000', '2027-02-03 10000'])
  assert.deepEqual([billed.returns, billed.sameday, billed.weekly, billed.lowrate], [undefined, undefined, undefined, undefined])

  // A euro customer's pages and the saved monthly report print euros.
  const run = await api('billrun.prepare', { period: '2026-11' }), draft = (await api(`runs/${run.id}`)).invoices.find(item => item.external_id === 'cus_Fe_alder')
  await api('invoice.approve', { invoice: draft.id, acknowledge: true })
  await api('invoice.finalise', { invoice: draft.id, issue_date: '2027-02-20' })
  await api('report.schedule', { enabled: true, day: 1 })
  await h.advanceClock('2027-03-02T16:00:00Z')
  assert.equal((await h.raw(`/cdn-cgi/local/scheduled?time=${Date.parse('2027-03-02T16:00:00Z')}&cron=${encodeURIComponent('0 14 * * *')}`)).status, 200)
  const form = new FormData()
  for (const [name, value] of Object.entries({ customer: draft.customer_id, invoice: draft.id, question: 'total', topic: 'total' })) form.set(name, value)
  const pages = [await h.page(`/app/subscriptions/${draft.subscription_id}?preview_period=2027-03`, owner), await h.page(`/app/report-deliveries/${(await api('report-schedule')).deliveries[0].id}`, owner),
    await (await h.raw('/app/answers', { cookie: owner, form })).text()]
  for (const page of pages) { assert.match(page, /EUR \d/); assert.equal(page.match(/.{0,80}\$\d.{0,20}/g), null) }
  await moveYear()
  await runIsolated('both-sides', 'bothSidesFlow', () => import('./both-sides.mjs'))
  await runIsolated('paddle-move', 'paddleMoveFlow', () => import('./paddle-move.mjs'))
  console.log('Move edges: same-day cancellation, renewal day, trial coupons and tax, weekly amounts, hand-over gaps, a late start and euro pages passed')
}
