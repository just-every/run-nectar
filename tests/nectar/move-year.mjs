// A small company brings its last year from Stripe Billing and closes it here,
// month by month, then bills its first two months here. Every figure below was
// worked out by hand from the subscriptions, never read from Nectar.
import assert from 'node:assert/strict'
import { YEAR_MOVE_DAY, YEAR_ZONE, stripeYear, yearManifest } from '../fixtures/stripe-year.mjs'
import { file, harness } from './harness.mjs'
import { applyPolicy } from './policy-helper.mjs'

// Revenue in cents, before tax. A month of service is split by its days in each
// calendar month; a year in twelve equal months; halves round away from zero.
//   Alder   100.00 a month from the 1st: 10000 every month. Money sent back without a credit note changes nothing.
//   Birch   1,200.00 paid on 1 February: 120000 / 12 = 10000 a month from February.
//   Cedar   5 seats × 900 = 4500 from the 15th. October 4500 × 17/31 = 2468, leaving 2032. November 2032 + 4500 × 16/30 = 4432, leaving 2100.
//           December 2100 + 2468 = 4568. January 2032 + 2468 = 4500. February 2032 + 4500 × 14/28 = 4282. March 2250 + 2468 = 4718.
//           April 2032 + 2400 = 4432. May 2100 + 2468 = 4568. Eight seats from 30 June, billed on 15 July for 15 days:
//           3600 - 2250 = 1350, of which June has one day, 240 - 150 = 90. June 2032 + 2400 + 90 = 4522.
//           July 2100 + 1260 + 7200 × 17/31 = 3948 is 7308. August 3252 + 3948 = 7200. September 3252 + 7200 × 16/30 = 7092.
//           October 3360 from Stripe's last bill, and 3948 from the first bill here.
//   Dune    200.00 from January, half price for three months: 10000 January to March, then 20000.
//   Elm     60.00 from 1 May, after a free fortnight: 0, then 6000.
//   Fern    300.00 plus 8% tax: 30000. Credited 108.00 in July, of which 8.00 is tax: 30000 - 10000 = 20000.
//   Grove   80.00 from 19 February, one bill a month. Stripe's periods end on the 19th in winter and the 20th in summer:
//           February 2768, March 5232 + 3097 = 8329, April 7836, May 8164, June 7836, July 8164, August 8000, September 7836,
//           October 5067. Here from 19 October: October 8000 × 13/31 = 3355, November 4645 + 8000 × 12/30 = 7845.
//   Hazel   50.00, paused March to May: 5000 or 0.
//   Iris    40.00 until it cancelled on 1 February: 4000 October to January.
const EARNED = {
  '2025-10': 10000 + 2468 + 30000 + 5000 + 4000,
  '2025-11': 10000 + 4432 + 30000 + 5000 + 4000,
  '2025-12': 10000 + 4568 + 30000 + 5000 + 4000,
  '2026-01': 10000 + 4500 + 10000 + 30000 + 5000 + 4000,
  '2026-02': 10000 + 10000 + 4282 + 10000 + 30000 + 2768 + 5000,
  '2026-03': 10000 + 10000 + 4718 + 10000 + 30000 + 8329,
  '2026-04': 10000 + 10000 + 4432 + 20000 + 30000 + 7836,
  '2026-05': 10000 + 10000 + 4568 + 20000 + 6000 + 30000 + 8164,
  '2026-06': 10000 + 10000 + 4522 + 20000 + 6000 + 30000 + 7836 + 5000,
  '2026-07': 10000 + 10000 + 7308 + 20000 + 6000 + 20000 + 8164 + 5000,
  '2026-08': 10000 + 10000 + 7200 + 20000 + 6000 + 30000 + 8000 + 5000,
  '2026-09': 10000 + 10000 + 7092 + 20000 + 6000 + 30000 + 7836 + 5000,
}
const OCTOBER_FROM_STRIPE = 10000 + 10000 + 3360 + 20000 + 6000 + 30000 + 5067 + 5000
// Billed before tax, less credits. Birch's year is billed whole in February, Cedar's seats and Fern's credit in July.
const BILLED = {
  '2025-10': 53500, '2025-11': 53500, '2025-12': 53500, '2026-01': 63500, '2026-02': 187500, '2026-03': 62500,
  '2026-04': 72500, '2026-05': 78500, '2026-06': 83500, '2026-07': 77550, '2026-08': 86200, '2026-09': 86200,
}
const CLOSED = Object.keys(EARNED)

const json = (name, value) => file(`${name}.json`, JSON.stringify(value), 'application/json')

export async function moveYear() {
  const h = await harness({ localTime: `${YEAR_MOVE_DAY}T14:30:00Z` })
  try {
    await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Rota Owner' } })
    const owner = await h.signIn(h.vars.OWNER_EMAIL)
    await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
    const api = (path, body, status) => h.api(path, owner, body, status)
    await api('business.configure', { legal_name: 'Rota Inc', timezone: YEAR_ZONE, invoice_prefix: 'YR9', payment_terms_days: 30 })
    await applyPolicy(h, owner, 'tax.declare', { tax_jurisdiction: 'NY', tax_mode: 'flat_rate', tax_rate: '8', tax_note: 'As charged in Stripe' })
    await api('tax.review', { revision: (await api('business')).revision })
    const files = stripeYear()
    const capture = { ...Object.fromEntries(Object.entries(files).map(([name, list]) => [name, json(name, list)])), manifest: json('manifest', yearManifest(files)), untaxed_reference: 'No duty to collect tax where this customer is' }
    const preview = await api('import.preview', capture)
    assert.deepEqual([preview.create.customer, preview.create.subscription, preview.create.invoice], [9, 9, files.invoices.data.length])
    let job = await api('import.apply', { ...capture, fingerprint: preview.fingerprint })
    const moved = job.job
    while (job.state === 'applying') job = await api('import.job', job.next.body)

    const revenue = async (from, to) => Object.fromEntries((await api(`revenue?from=${from}&to=${to}`)).months.map(month => [month.period, month]))
    const figures = (months, key) => Object.fromEntries(Object.entries(months).map(([period, month]) => [period, month[key]]))
    const year = () => revenue(CLOSED[0], CLOSED.at(-1))
    const before = await year()
    assert.deepEqual(figures(before, 'recognizedCents'), EARNED)
    assert.deepEqual(figures(before, 'netBillingsCents'), BILLED)
    // One bill's own page, which reads its whole original, agrees with the report: Cedar's seats, 1350 + 7200.
    const cedar = files.invoices.data.find(row => row.customer === 'cus_Yr_Cedar' && row.lines.data.length === 3)
    const documents = (await api('reports/billings?period=2026-07')).entries, bill = documents.find(entry => entry.number === cedar.number)
    const source = await api(`revenue/${bill.invoiceId}`)
    assert.equal(source.schedules.reduce((sum, line) => sum + line.amountCents, 0), 8550)

    // The year closes in order, and a closed month reads the same afterwards.
    const closes = []
    let deferred = 0
    for (const period of CLOSED) {
      const { id, rollforward } = await api('revenue.close', { period })
      closes.push(id)
      deferred += BILLED[period] - EARNED[period]
      assert.deepEqual([rollforward.recognizedCents, rollforward.closingCents], [EARNED[period], deferred], period)
    }
    const kept = async when => {
      const months = await year()
      assert.deepEqual([figures(months, 'recognizedCents'), figures(months, 'netBillingsCents')], [EARNED, BILLED], when)
      assert.ok(Object.values(months).every(month => month.closed), when)
    }
    await kept('after closing')

    // Closed months count the move's bills, so it can no longer be taken back.
    const refused = await api('import.job', { job: moved, action: 'undo' }, 409)
    assert.equal(refused.error, 'undo_blocked')
    const blocked = refused.detail.blockers.filter(row => row.kind === 'period_close')
    assert.deepEqual(blocked.map(row => row.target).sort(), [...closes].sort())
    assert.deepEqual(blocked.find(row => row.target === closes[0]).reason.match(/\d{4}-\d{2}|\d+/g), [CLOSED[0], '5'])
    const journal = await h.page('/app/import', owner)
    const minimum = journal.match(/data-blocker="period_close">≥\s*(\d+)</)
    assert.equal(Number(minimum?.[1]), CLOSED.length)
    await kept('after a refused undo')
    // Bringing history again says where late history would be reported.
    const late = { ...files, invoices: { ...files.invoices, data: [...files.invoices.data, { ...files.invoices.data[0], id: 'in_Yr_late', number: 'YR-LATE', payments: { ...files.invoices.data[0].payments, data: [] }, lines: { ...files.invoices.data[0].lines, data: files.invoices.data[0].lines.data.map(line => ({ ...line, id: 'il_Yr_late' })) } }] } }
    assert.match((await api('import.preview', { ...capture, invoices: json('invoices', late.invoices), manifest: json('manifest', yearManifest(late)) })).gaps.join(' '), /Months before 2026-10 are closed .* is reported in 2026-10/)

    // Iris asks to be erased. Her bills leave; the months that counted them do not move.
    const customers = await api('customers'), idOf = key => customers.find(row => row.external_id === `cus_Yr_${key}`).id
    const erasure = await api('erasure.request', { customer: idOf('Iris') })
    const door = new URL(h.mails.at(-1).text.match(/https?:\/\/[^\s"<]+\/erase\/[a-f0-9]{64}/)[0]).pathname
    assert.equal((await h.raw(door, { form: new URLSearchParams({ confirm: 'yes' }) })).status, 200)
    await api('erasure.approve', { request: erasure.request ?? erasure.id, confirm: true })
    await kept('after an erasure')
    assert.equal((await revenue('2026-10', '2026-10'))['2026-10'].recognizedCents, OCTOBER_FROM_STRIPE)

    // Hazel is billed here for October as well, which Stripe already billed: no figure counts it twice, and voiding the bill here settles it.
    const shadow = await api('shadow/check'), hazel = await api(`subscriptions/${shadow.ready.find(row => row.stripe === 'sub_Yr_Hazel').subscription}`)
    const again = await api('subscription.create', { customer: idOf('Hazel'), start_date: '2026-10-01', price: [hazel.items[0].price_id], quantity: ['1'] })
    const twice = (await api(`runs/${(await api('billrun.prepare', { period: '2026-10' })).id}`)).invoices.find(row => row.subscription_id === again.id)
    await api('invoice.approve', { invoice: twice.id, acknowledge: true })
    await api('invoice.finalise', { invoice: twice.id, issue_date: '2026-10-05' })
    const conflict = await api('revenue?from=2026-10&to=2026-10', undefined, 409)
    assert.equal(conflict.error, 'history_revenue_native_overlap')
    await api('invoice.void', { invoice: twice.id, basis: (await api(`invoices/${twice.id}`)).source_fingerprint, reason: 'Stripe billed October', confirm: true })
    await api('subscription.end', { subscription: again.id, revision: (await api(`subscriptions/${again.id}`)).revision, end_date: '2026-11-01' })
    assert.equal((await revenue('2026-10', '2026-10'))['2026-10'].recognizedCents, OCTOBER_FROM_STRIPE)

    // Everyone starts here. Grove's last Stripe period ends on 20 October; its first bill here starts on the 19th.
    const check = await api('shadow/check')
    assert.equal(check.ready.find(row => row.stripe === 'sub_Yr_Grove').cutover, '2026-10-19')
    assert.equal((await api('subscription.adopt', { plan: check.plan })).adopted, 8)
    await h.advanceClock('2026-11-30T22:00:00Z')
    for (const period of ['2026-10', '2026-11']) {
      const run = await api('billrun.prepare', { period })
      for (const draft of (await api(`runs/${run.id}`)).invoices.filter(row => row.status === 'draft')) {
        await api('invoice.approve', { invoice: draft.id, acknowledge: true })
        await api('invoice.finalise', { invoice: draft.id, issue_date: draft.period_start })
      }
    }

    // October is Stripe's last bills and the first ones here, each counted once: Cedar 3948 and Grove 3355 more.
    // November is all billed here but Birch's year: Alder, Birch, Cedar 3252 + 3840, Dune, Elm, Fern, Grove and Hazel.
    const first = OCTOBER_FROM_STRIPE + 3948 + 3355, second = 10000 + 10000 + 7092 + 20000 + 6000 + 30000 + 7845 + 5000
    assert.deepEqual([first, second], [96730, 95937])
    assert.deepEqual(figures(await revenue('2026-10', '2026-11'), 'recognizedCents'), { '2026-10': first, '2026-11': second })
    assert.equal((await api('revenue.close', { period: '2026-10' })).rollforward.recognizedCents, first)
    await h.advanceClock('2026-12-05T22:00:00Z')
    assert.equal((await api('revenue.close', { period: '2026-11' })).rollforward.recognizedCents, second)
    await kept('after the first months here')
    console.log('Moved a year of Stripe history: twelve closes, undo, erasure, cutover and two months here matched figures worked by hand')
  } finally { await h.close() }
}
