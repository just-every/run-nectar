// A company whose books are in EUR with 23% VAT leaves Stripe Billing and closes
// its first month here. Every figure is checked against the ledger below, which
// was added up by hand, never read from Nectar.
import assert from 'node:assert/strict'
import { EURO_MOVE_DAY, EURO_ZONE, euroManifest, stripeEuroCompany } from '../fixtures/stripe-euro-company.mjs'
import { file } from './harness.mjs'
import { applyPolicy } from './policy-helper.mjs'

export const businessTimezone = EURO_ZONE
export const harnessOptions = () => ({ localTime: `${EURO_MOVE_DAY}T09:30:00Z` })

// November, in cents. Net, VAT and total of each bill:
//   here       Alder 10000 + 2300 = 12300    Bramble 3 × 999 - 500 = 2497 + 574 = 3071
//              Clover 10000 + 0 = 10000      Hazel (trial ends) 10000 + 2300 = 12300
//   in Stripe  Juniper, billed on 2 November before the move: 10000 + 2300 = 12300
// Alder is credited 2460 (VAT 460). Hazel pays 12300 and half goes back: 6150 (VAT 1150).
const LEDGER = {
  first: { alder: 12300, bramble: 3071, clover: 10000, dogwood: 121770, hazel: 12300, juniper: 12300 },
  here: 12300 + 3071 + 10000 + 12300,
  reports: {
    billings: 37671 + 12300,
    tax: 2300 + 574 + 0 + 2300 + 2300 - 460 - 1150,
    credits: 2460 + 6150,
    collections: 12300 + 12300,
    refunds: -6150,
  },
  beforeTax: 10000 + 2497 + 10000 + 10000 + 10000 - 2000 - 5000,
  // Alder 9840, Bramble 3071 here and 3071 on Stripe's October invoice, Clover 10000.
  owed: 9840 + 3071 + 3071 + 10000,
}

const json = (name, value) => file(`${name}.json`, JSON.stringify(value), 'application/json')
const keyOf = reference => reference.split('_').at(-1)

export async function moveEuroCompanyFlow(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  await api('business.configure', { revision: (await api('business')).revision, legal_name: 'Fennel Rota Teoranta', address: '4 Quay Street, Galway', address_country: 'IE', address_region: 'County Galway', currency: 'EUR', timezone: EURO_ZONE, invoice_prefix: 'FEN', payment_terms_days: 14 })
  await applyPolicy(h, owner, 'tax.declare', { tax_country: 'IE', tax_mode: 'vat', tax_rate: '23', tax_registration: 'IE1234567T', tax_note: 'As charged in Stripe' })
  await api('tax.review', { revision: (await api('business')).revision })
  const files = stripeEuroCompany()
  const capture = { ...Object.fromEntries(Object.entries(files).map(([name, list]) => [name, json(name, list)])), manifest: json('manifest', euroManifest(files)) }
  const move = async () => {
    const preview = await api('import.preview', capture)
    let job = await api('import.apply', { ...capture, fingerprint: preview.fingerprint })
    const id = job.job
    while (job.state === 'applying') job = await api('import.job', job.next.body)
    assert.equal(job.state, 'completed')
    return { preview, id }
  }

  // A euro book is taken back whole and moved again.
  const first = await move()
  let undone = await api('import.job', { job: first.id, action: 'undo' })
  while (undone.state === 'undoing') undone = await api('import.job', { job: first.id, action: 'resume' })
  assert.equal((await api('customers')).length, 0)
  const { preview } = await move()
  assert.deepEqual([preview.create.customer, preview.create.price, preview.create.subscription], [9, 4, 7])
  const why = reference => preview.rejected.filter(row => row.location.includes(`(${reference})`)).map(row => row.reason).join(' ')
  assert.match(why('price_FePounds'), /currency gbp is not EUR/)
  assert.match(why('in_Fe_furze'), /require the company’s own currency, EUR/)
  assert.match(why('sub_Fe_elder'), /price already includes tax/)
  assert.match(why('in_Fe_elder'), /already include tax/)
  assert.deepEqual([...new Set((await api('customers')).map(row => row.currency))], ['EUR'])

  // What starts here bills what Stripe would have billed next, in euros.
  const check = await api('shadow/check')
  assert.deepEqual([check.currency, check.held, check.ending.map(row => keyOf(row.stripe))], ['EUR', [], ['gorse']])
  assert.deepEqual(Object.fromEntries(check.ready.map(row => [keyOf(row.stripe), row.firstInvoice.totalCents])), LEDGER.first)
  assert.deepEqual([...new Set(check.arrived.documents.map(row => row.currency))], ['EUR'])
  assert.deepEqual(check.staysInStripe.openInvoices.map(row => [row.currency, row.remainingCents]), [['EUR', 3071]])
  const page = await h.page('/app/import?check=yes', owner)
  assert.match(page, /EUR 123\.00/)
  assert.doesNotMatch(page, /\$\d/)

  const adopted = await api('subscription.adopt', { plan: check.plan }), live = new Set(adopted.stopInStripe.map(row => row.stripe))
  assert.equal(live.size, 6)
  const stopped = { ...files.subscriptions, data: files.subscriptions.data.map(row => live.has(row.id) ? { ...row, cancel_at_period_end: true, cancel_at: row.items.data[0].current_period_end } : row) }
  assert.equal((await api('shadow.handover', { subscriptions: capture.subscriptions })).billedByBoth.length, 6)
  const handover = await api('shadow.handover', { subscriptions: json('subscriptions', stopped) })
  assert.deepEqual([handover.clear, handover.billedHere, handover.stillInStripe, handover.notMoved.sort()], [true, 6, 2, ['sub_Fe_elder', 'sub_Fe_furze']])

  // November is billed once: four invoices here, and Juniper's in Stripe.
  await h.advanceClock('2026-11-28T10:00:00Z')
  const run = await api('billrun.prepare', { period: '2026-11' })
  const drafts = (await api(`runs/${run.id}`)).invoices.filter(row => row.status === 'draft')
  assert.deepEqual([drafts.length, drafts.reduce((sum, row) => sum + row.total_cents, 0), [...new Set(drafts.map(row => row.currency))]], [4, LEDGER.here, ['EUR']])
  const issued = {}
  for (const draft of drafts) {
    await api('invoice.approve', { invoice: draft.id, acknowledge: true })
    await api('invoice.finalise', { invoice: draft.id, issue_date: '2026-11-28' })
    issued[(await api(`customers/${draft.customer_id}`)).external_id.split('_').at(-1)] = draft
  }
  const again = await api('billrun.prepare', { period: '2026-11' })
  assert.equal((await api(`runs/${again.id}`)).invoices.filter(row => row.status === 'draft').length, 0, 'Nobody is billed twice')

  await api('credit.issue', { invoice: issued.alder.id, amount: '24.60', reason: 'Synthetic missed week' })
  const { payment } = await api('payment.record', { customer: issued.hazel.customer_id, amount: '123.00', received_on: '2026-11-28', method: 'bank_transfer', reference: 'SYNTHETIC-FE-1', evidence: 'Synthetic statement' })
  await api('payment.allocate', { payment, invoice: issued.hazel.id, amount: '123.00' })
  const back = await api('payment.return', { payment, amount: '61.50', returned_on: '2026-11-28', reference: 'SYNTHETIC-FE-2', reason: 'Synthetic half month' })
  assert.equal(back.status, 'completed')

  for (const [metric, cents] of Object.entries(LEDGER.reports)) {
    const report = await api(`reports/${metric}?period=2026-11`)
    assert.deepEqual([metric, report.reportingCurrency, report.totalCents], [metric, 'EUR', cents])
  }
  const revenue = await api('revenue?period=2026-11')
  assert.deepEqual([revenue.currency, revenue.months.find(row => row.period === '2026-11').netBillingsCents], ['EUR', LEDGER.beforeTax])
  const ar = await api('reports/ar')
  assert.deepEqual([ar.reportingCurrency, ar.totalCents], ['EUR', LEDGER.owed])
  assert.equal((await api('reports/mrr?period=2026-11')).reportingCurrency, 'EUR')

  // One customer in another currency: imported euros are converted at their own day's rate or refused, never added as dollars.
  const other = (await api('customer.create', { external_id: 'synthetic-usd', name: 'Synthetic dollar customer', billing_email: 'usd@fennel.example', tax_country: 'IE', currency: 'USD' })).id
  await api('payment.record', { customer: other, amount: '10.00', received_on: '2026-11-28', method: 'bank_transfer', reference: 'SYNTHETIC-FE-3', evidence: 'Synthetic statement' })
  assert.equal((await api('reports/ar', undefined, 409)).error, 'mixed_currency_report_requires_currency_report')
  await api('currency.rate.record', { currency: 'EUR', rate_date: '2026-11-28', usd_per_unit: '1.10', source: 'Synthetic daily rate' })
  assert.equal((await api('reports/collections?period=2026-11', undefined, 409)).error, 'daily_rate_required', 'Stripe’s own November payment needs the rate of its day')
  await api('currency.rate.record', { currency: 'EUR', rate_date: '2026-11-02', usd_per_unit: '1.20', source: 'Synthetic daily rate' })
  const mixed = await api('reports/collections?period=2026-11'), stripe = mixed.entries.find(row => row.sourceProvider === 'stripe')
  assert.deepEqual([mixed.totalCents, stripe.amountCents, stripe.nativeCurrency, stripe.nativeAmountCents], [1000 + 13530 + 14760, 14760, 'EUR', 12300])
  const source = await api(`reports/collections/${stripe.invoiceId}?period=2026-11`)
  assert.deepEqual([source.totalCents, source.components.map(row => row.amountCents)], [14760, [14760]])
  console.log('A EUR company with VAT moved in: undo, hand-over, one month against a hand-made ledger, and a second currency converted or refused passed')
}
