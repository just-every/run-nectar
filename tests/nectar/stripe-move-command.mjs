// scripts/stripe-move.mjs against Stripe at the network edge: a small company
// is captured, moved in, taken back, moved in again and compared bill by bill.
import assert from 'node:assert/strict'
import { rehearse } from '../../scripts/stripe-move.mjs'
import { readKey } from '../../scripts/stripe-move/key.mjs'
import { door } from '../../scripts/stripe-move/nectar.mjs'
import { undoAll } from '../../scripts/stripe-move/rehearse.mjs'
import { comparisonCsv, describeComparison, describePreview } from '../../scripts/stripe-move/report.mjs'
import { stripeReader } from '../../scripts/stripe-move/stripe.mjs'
import { stripeAccount } from '../fixtures/stripe-account.mjs'
import { stripeCompany } from '../fixtures/stripe-company.mjs'

const key = 'rk_test_' + 'InventedForThisRun', untaxed = 'No duty to collect tax where this customer is'

/** Every subscription, whatever becomes of it, set beside Stripe's own next bill; the installation is left as it was found. */
export async function stripeMoveCommand(h, owner) {
  const company = stripeCompany({ customers: 12 }), nectar = door(h.origin, owner), said = [], real = globalThis.fetch
  const owes = company.files.subscriptions.data.find(row => row.status === 'active' && !row.cancel_at && !row.pause_collection).id
  let account
  const at = options => { account = stripeAccount(company, { key, busyEvery: 7, ...options }) }
  globalThis.fetch = (input, init) => { const request = new Request(input, init); return new URL(request.url).hostname === 'api.stripe.com' ? account.answer(request) : real(input, init) }
  try {
    for (const wrong of ['sk_test_Secret1', 'rk_live_Real1', 'hello']) { process.env.STRIPE_RESTRICTED_KEY = wrong; await assert.rejects(readKey({ live: false }), error => !error.message.includes(wrong)) }

    // A key short of two permissions is told of both, and nothing is written.
    at({ without: ['rak_invoice_read', 'rak_dispute_read'] })
    const run = () => rehearse({ stripe: stripeReader(key), nectar, untaxed }, line => said.push(line))
    await assert.rejects(run(), error => /Invoices: Read/.test(error.message) && /Disputes: Read/.test(error.message) && !/rk_test/.test(error.message))
    assert.deepEqual(await nectar('imports'), [])

    // Without a declared tax no bill can be compared, so it says so before it asks Stripe anything.
    const asked = account.asked.length, undeclared = async (...call) => call[0] === 'business' ? { ...await nectar(...call), taxReady: false } : nectar(...call)
    await assert.rejects(rehearse({ stripe: stripeReader(key), nectar: undeclared, untaxed }, () => {}), /Declare the tax/)
    assert.equal(account.asked.length, asked)

    // A key that can only read may not ask for the POST preview; the older GET one answers it.
    // One old plan and its coupon were deleted in Stripe, and another plan was archived. Their customers still pay.
    const deleted = ['price_TrTeam7', 'EARLY20'], priceOf = row => row.items.data[0].price.id
    const extra = { description: 'Extra training hour', cents: 2500 }
    at({ deleted, previewNeedsWrite: true, waiting: { [owes]: [extra] } })
    const found = await run(), { rows, check } = found
    assert.ok(found.repeatable, 'The second move brings what the first one did')
    assert.equal(found.previewDoor, 'GET /v1/invoices/upcoming')
    assert.ok(account.asked.every(line => line.startsWith('GET ') || line === 'POST /v1/invoices/create_preview'), 'Stripe is only read')
    const invoices = company.files.invoices.data, documents = check.arrived.documents.filter(row => row.kind === 'invoice')
    assert.equal(documents.reduce((sum, row) => sum + row.n, 0), invoices.length, 'Every page of the list arrived')
    assert.ok(invoices.some(row => row.lines.data.length > 10), 'One invoice has more lines than Stripe puts inside it')

    const running = company.files.subscriptions.data.filter(row => row.status !== 'canceled'), bills = new Map(company.next.map(row => [row.subscription, row]))
    assert.deepEqual(rows.map(row => row.subscription).sort(), running.map(row => row.id).sort(), 'Every running subscription is accounted for once')
    for (const row of rows.filter(row => row.verdict === 'same')) assert.deepEqual([row.nectar.totalCents, row.nectar.taxCents], [bills.get(row.subscription).total, bills.get(row.subscription).taxCents], `${row.customer} is billed what Stripe would bill`)
    assert.deepEqual(rows.filter(row => row.verdict === 'different').map(row => row.subscription), [owes], 'Only the bill with something waiting differs')
    const difference = rows.find(row => row.subscription === owes)
    assert.ok(difference.why.includes(extra.description) && difference.why.includes((extra.cents / 100).toFixed(2)))
    // A third one is taxed at another country's rate, which is its own reason to stay.
    const onOld = running.filter(row => ['price_TrTeam7', 'price_TrStudio99'].includes(priceOf(row)) && bills.get(row.id).tax !== 'gb')
    assert.deepEqual(new Set(onOld.flatMap(row => [priceOf(row), ...row.discounts.map(discount => discount.source.coupon)])), new Set(['price_TrTeam7', 'EARLY20', 'price_TrStudio99']))
    for (const row of onOld) assert.equal(rows.find(found => found.subscription === row.id).verdict, 'same', 'A customer on a retired price or coupon moves too')
    assert.ok(rows.some(row => row.verdict === 'stays in Stripe' && /collection is paused/.test(row.why)), 'A paused subscription says why it stays')
    assert.equal(rows.filter(row => row.verdict === 'not billed here').length, 2, 'Two trials without a card end unpaid')
    assert.ok(rows.some(row => row.verdict === 'same' && row.nectar.taxCents > 0) && rows.some(row => row.verdict === 'same' && row.nectar.totalCents > 50_000), 'Tax and yearly bills are compared')

    const shown = [...said, ...describePreview(found.previews), ...describeComparison(rows, found.month, check), comparisonCsv(rows)].join('\n')
    assert.ok(!shown.includes(key), 'The key is never shown')
    await undoAll(nectar, () => {})
    await h.assertStorageExcludes([key])
  } finally { globalThis.fetch = real }
  console.log('The move command read every Stripe list, moved, undid, moved again and compared each next bill')
}
