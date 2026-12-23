// One October for a company that bills in its own currency, through the real Worker: a write-off and its recovery,
// an overpayment sent back, goodwill, a plan change up and down, a usage correction and a saved card charged.
// Every expected figure is worked out by hand below, in cents. Only Stripe and mail are stand-ins.
import assert from 'node:assert/strict'
import { applyPolicy } from './policy-helper.mjs'
import { nativeCollectionEdge } from './native-collection.mjs'
import { totp } from './mfa.mjs'
import { accessToken } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { pairedAgent } from './billing-summary.mjs'

const card = nativeCollectionEdge()
let settled = 'usd'
/** Stripe settles a charge in the currency of its payment intent; the shared stand-in always writes dollars. */
async function stripe(request) {
  const response = await card.fetch(request)
  if (!response.ok || settled === 'usd') return response
  return new Response((await response.text()).replaceAll('"currency":"usd"', `"currency":"${settled}"`), { headers: { 'content-type': 'application/json' } })
}
export const harnessOptions = () => ({ stripeFetch: stripe, stripeSecret: 'synthetic-nectar-1', localTime: '2026-09-10T10:00:00Z' })

/** 20% VAT. */
export const STUDIO = { currency: 'GBP', country: 'GB', timezone: 'Europe/London', name: 'Synthetic Pellwick Design Studio Ltd', prefix: 'PEL',
  tax: { tax_country: 'GB', tax_mode: 'vat', tax_rate: '20', tax_registration: 'GB999999973', tax_note: 'Synthetic standard rate' }, label: 'VAT',
  ledger: {
    late: [100000, 20000, 120000], writeOff: ['600.00', 60000, 10000], recovery: ['120.00', 12000, 2000], owedAfter: 60000,
    paid: [30000, 6000, 36000], over: 14000, back: ['100.00', 10000], next: [10000, 2000, 12000], applied: [2500, 4000], nextOwed: 5500,
    change: [9200, 1840, 11040], usage: [10000, 2000, 12000], correction: [2000, 400, 2400], card: [5000, 1000, 6000],
    // 60 + 20 + 18.40 + 20 + 10 - 100 + 20; its two credits give back 18.40 and 4
    octoberTax: 4840,
    laterRecovery: ['60.00', 6000, 1000], small: ['12.00', 1200, 200], returned: ['36.00', 3600, 600], consolidated: [20000, 4000, 24000],
    // 10 - 2 + 40; its credit gives back 6
    novemberTax: 4800,
  } }
/** 23% VAT. */
export const SOFTWARE = { currency: 'EUR', country: 'IE', timezone: 'Europe/Dublin', name: 'Synthetic Ballyknock Software Ltd', prefix: 'BAL',
  tax: { tax_country: 'IE', tax_mode: 'vat', tax_rate: '23', tax_registration: 'IE1234567T', tax_note: 'Synthetic standard rate' }, label: 'VAT',
  ledger: {
    late: [100000, 23000, 123000], writeOff: ['615.00', 61500, 11500], recovery: ['123.00', 12300, 2300], owedAfter: 61500,
    paid: [30000, 6900, 36900], over: 13100, back: ['100.00', 10000], next: [10000, 2300, 12300], applied: [2500, 3100], nextOwed: 6700,
    change: [9200, 2116, 11316], usage: [10000, 2300, 12300], correction: [2000, 460, 2460], card: [5000, 1150, 6150],
    // 69 + 23 + 21.16 + 23 + 11.50 - 115 + 23; its two credits give back 21.16 and 4.60
    octoberTax: 5566,
    laterRecovery: ['61.50', 6150, 1150], small: ['12.30', 1230, 230], returned: ['36.90', 3690, 690], consolidated: [20000, 4600, 24600],
    // 11.50 - 2.30 + 46; its credit gives back 6.90
    novemberTax: 5520,
  } }

const facts = invoice => [invoice.subtotal_cents, invoice.tax_cents, invoice.total_cents]
const named = ({ calculation: { tax } }) => [tax.mode, tax.jurisdiction, tax.label, tax.rate, tax.registration]
/** A credit asserts its own tax where it is issued, so this counts invoices, write-offs and recoveries. */
const reported = report => report.entries.filter(row => row.sourceKind !== 'credit_note').reduce((sum, row) => sum + (row.nativeAmountCents ?? row.amountCents), 0)
/** `part` runs each piece of the month; a comparison with an older build passes one that keeps going after a refusal. */
export async function ownCurrencyMonth(h, owner, company, part = async (_name, run) => await run()) {
  const { currency, ledger } = company, api = (path, body, status) => h.api(path, owner, body, status), other = currency === 'EUR' ? 'GBP' : 'EUR'
  const clock = async at => { await h.advanceClock(at); card.capturedAt(at) }
  settled = currency.toLowerCase()
  await clock('2026-09-10T10:00:00Z')
  await api('business.configure', { ...await api('business'), legal_name: company.name, address_country: company.country, address_region: company.region ?? '', currency, timezone: company.timezone, invoice_prefix: company.prefix, payment_terms_days: 14 })
  await applyPolicy(h, owner, 'tax.declare', company.tax)
  await api('tax.review', { revision: (await api('business')).revision })
  await api('access.give', { email: 'finance@example.test', name: 'Synthetic Finance', role: 'finance' })
  const finance = await h.signIn('finance@example.test', { requested: true })
  const agent = { bearer: (await api('credential.issue', { name: 'Billing agent', scopes: ['prepare'] })).key }
  const customer = async (n, name, extra = {}) => (await api('customer.create', { external_id: `synthetic-${n}`, name, billing_email: `customer-${n}@example.test`, ...extra })).id
  const issue = async (invoice, issue_date) => {
    await api('invoice.approve', { invoice, acknowledge: true })
    await api('invoice.finalise', { invoice, issue_date })
    return await api(`invoices/${invoice}`)
  }
  const work = async (who, amount, day) => {
    const charge = (await api('charge.add', { customer: who, amount, description: 'Synthetic studio work', taxable: true, effective_date: day })).charge
    return await issue((await api('invoice.manual', { customer: who, charges: [charge], service_date: day })).id, day)
  }
  const receive = async (who, amount, day, reference) => (await api('payment.record', { customer: who, currency, amount, received_on: day, method: 'bank_transfer', reference })).payment
  const units = cents => (cents / 100).toFixed(2)

  // September: the invoice that is never paid, two yearly plans, and metered use.
  const late = await customer(1, 'Slow payer'), over = await customer(2, 'Paid too much'), up = await customer(3, 'Moves up'), down = await customer(4, 'Moves down')
  const metered = await customer(5, 'Metered use'), buyer = await customer(6, 'Card buyer'), foreign = await customer(7, 'Billed elsewhere', { currency: other })
  const unpaid = await work(late, '1000.00', '2026-09-10')
  assert.deepEqual(facts(unpaid), ledger.late)
  assert.equal(unpaid.currency, currency)
  const yearly = async (code, amount) => (await api('price.create', { product: (await api('product.create', { code, name: `Plan ${code}` })).id, kind: 'flat', unit_amount: amount, interval_unit: 'year', billing_timing: 'advance' })).id
  const small = await yearly('small', '365.00'), large = await yearly('large', '730.00')
  const plans = {}
  for (const [who, price] of [[up, small], [down, large]]) plans[who] = { subscription: (await api('subscription.create', { customer: who, start_date: '2026-01-01', price: [price] })).id }
  for (const row of (await api(`runs/${(await api('billrun.prepare', { period: '2026-01' })).id}`)).invoices) {
    if (!plans[row.customer_id]) continue
    const invoice = await issue(row.id, '2026-09-10')
    await api('payment.allocate', { payment: await receive(row.customer_id, units(invoice.total_cents), '2026-09-10', `PLAN-${row.customer_id}`), invoice: invoice.id, amount: units(invoice.total_cents) })
    Object.assign(plans[row.customer_id], { invoice: invoice.id, item: (await api(`subscriptions/${plans[row.customer_id].subscription}`)).items[0].id })
  }
  const meter = (await api('meter.create', { code: 'calls', name: 'Calls', unit_label: 'calls' })).id
  const perCall = (await api('price.create', { product: (await api('product.create', { code: 'calls', name: 'Calls' })).id, kind: 'unit', unit_amount: '1', meter })).id
  const use = (await api('subscription.create', { customer: metered, start_date: '2026-09-01', price: [perCall] })).id
  await api('usage.submit', { events: [['right', '80'], ['counted-twice', '20']].map(([event_id, quantity]) => ({ event_id, customer: 'synthetic-5', meter: 'calls', quantity, occurred_at: '2026-09-15T12:00:00Z' })) })
  const policy = await api('lifecycle.policy', { credit_unused: true, reactivation_days: 30, proration_policy: 'invoice_now' })
  await h.api('policy.decide', finance, { request: policy.request, decision: 'approved' })

  await clock('2026-10-01T10:00:00Z')
  let meteredInvoice
  await part('usage correction', async () => {
    const run = await api('billrun.prepare', { period: '2026-09' }), draft = (await api(`runs/${run.id}`)).invoices.find(row => row.customer_id === metered)
    const billed = await issue(draft.id, '2026-10-01')
    meteredInvoice = billed.id
    assert.deepEqual(facts(billed), ledger.usage)
    // The agent works out and prepares the correction; a person signs it.
    const change = { subscription: use, from_period: '2026-09', through_period: '2026-09', void_event_ids: ['counted-twice'], add_event_ids: [] }
    assert.equal((await h.api('usage.correction.preview', agent, change)).delta.totalCents, -ledger.correction[2])
    const prepared = await h.api('usage.correction.prepare', agent, { ...change, reason: 'Calls counted twice', explanation: 'Twenty calls were counted twice. This credit removes them.' })
    assert.ok(prepared.plan.message.body.includes(`total change -${currency} ${units(ledger.correction[2])}`), 'the customer reads the correction in their own currency')
    await h.api('usage.correction.decide', finance, { correction: prepared.id, decision: 'approved' })
    const corrected = await api(`invoices/${billed.id}`)
    assert.deepEqual(corrected.credits.map(c => [c.currency, c.subtotal_cents, c.tax_cents, c.amount_cents]), [[currency, ...ledger.correction]])
    // The usual policy carries the credit to the next invoice.
    assert.equal((await h.api(`customers/${metered}/balance`, agent)).carriedCents, ledger.correction[2])
  })
  await part('upgrade in the middle of the year', async () => {
    const { subscription, item } = plans[up], change = await api('plan.change.prepare', { subscription, item, price: large, mode: 'immediate' })
    assert.equal(change.quote.delta.totalCents, ledger.change[2])
    const invoice = await api(`invoices/${(await h.api('plan.change.decide', finance, { change: change.change, decision: 'approved' })).invoice}`)
    // 92 days left at one more a day.
    assert.deepEqual([invoice.currency, ...facts(invoice)], [currency, ...ledger.change])
    if (company.label) assert.deepEqual(named(invoice), named(unpaid), 'the extra invoice is a tax invoice too')
  })
  await part('downgrade in the middle of the year', async () => {
    const { subscription, item, invoice } = plans[down], change = await api('plan.change.prepare', { subscription, item, price: small, mode: 'immediate' })
    const { credit } = await h.api('plan.change.decide', finance, { change: change.change, decision: 'approved' })
    const row = (await api(`invoices/${invoice}`)).credits.find(c => c.id === credit)
    assert.deepEqual([row.currency, row.subtotal_cents, row.tax_cents, row.amount_cents, row.applied_cents], [currency, ...ledger.change, 0])
  })
  await part('card buyer', async () => {
    await clock('2026-10-02T10:00:00Z')
    const invoice = await work(buyer, '50.00', '2026-10-02'), started = await api('mfa.totp.start', {})
    await api('mfa.totp.confirm', { factor: started.factor, code: totp(started.secret, Date.parse('2026-10-02T10:00:00Z')) })
    await api('collection.customer.bind', { customer: buyer, account_ref: 'synthetic-nectar-native-account-1', stripe_customer_ref: 'synthetic-nectar-native-customer-1', confirm: true })
    const collected = await api('collection.confirm', (await api('collection.prepare', { invoice: invoice.id })).instructions.confirm)
    assert.deepEqual([collected.status, collected.proof.currency, collected.proof.amountCents], ['collected', settled, ledger.card[2]])
    assert.equal((await api(`invoices/${invoice.id}`)).balanceCents, 0)
  })

  let writeOff, toReturn
  await part('write-off and recovery', async () => {
    await clock('2026-10-05T10:00:00Z')
    const [amount, cents, tax] = ledger.writeOff
    assert.equal((await h.api('writeoff.issue', agent, { invoice: unpaid.id, amount, reason: 'Agent' }, 403)).error, 'forbidden')
    const written = await api('writeoff.issue', { invoice: unpaid.id, amount, reason: 'Studio closed' })
    writeOff = written.writeOff
    await clock('2026-10-20T10:00:00Z')
    const [back, backCents, backTax] = ledger.recovery
    const recovered = await api('writeoff.recover', { write_off: writeOff, payment: await receive(late, back, '2026-10-20', 'RECOVERED-1'), amount: back })
    const invoice = await api(`invoices/${unpaid.id}`)
    assert.deepEqual([invoice.balanceCents, invoice.writtenOffCents, invoice.paidCents], [ledger.owedAfter, cents - backCents, backCents])
    if (company.label) assert.deepEqual([written.currency, written.taxCents, recovered.taxCents], [currency, tax, backTax])
  })
  await part('overpayment and goodwill', async () => {
    const paid = await work(over, '300.00', '2026-10-05'), payment = await receive(over, '500.00', '2026-10-06', 'TOO-MUCH')
    assert.deepEqual(facts(paid), ledger.paid)
    toReturn = { payment, invoice: paid.id }
    await api('payment.allocate', { payment, invoice: paid.id, amount: units(paid.total_cents) })
    await api('balance.return', { customer: over, payment, amount: ledger.back[0], reason: 'Paid too much', reference: 'SENT-BACK-1' })
    // The same transfer submitted again, after a lost answer, records nothing.
    const again = await api('balance.return', { customer: over, payment, amount: '10.00', reason: 'Paid too much', reference: 'SENT-BACK-1' }, 409)
    assert.equal(again.error, 'return_reference_exists')
    assert.match(again.next, /do not record it again/)
    await api('balance.goodwill', { customer: over, amount: '25.00', reason: 'Late delivery' })
    let balance = await h.api(`customers/${over}/balance`, agent)
    assert.deepEqual([balance.cashCents, balance.goodwillCents], [ledger.over - ledger.back[1], 2500])
    const next = await work(over, '100.00', '2026-10-20')
    await api('balance.apply', { invoice: next.id })
    assert.equal((await api(`invoices/${next.id}`)).balanceCents, ledger.nextOwed)
    balance = await h.api(`customers/${over}/balance`, agent)
    assert.equal(balance.totalCents, 0)
    if (currency !== 'USD') assert.equal(balance.currency, currency)
  })
  await part('October tax', async () => {
    for (const rate_date of currency === 'USD' ? [] : ['01', '02', '05', '20'].map(day => `2026-10-${day}`)) await api('currency.rate.record', { currency, rate_date, usd_per_unit: '1.00', source: 'Synthetic worksheet' })
    const report = await h.api('reports/tax?period=2026-10', agent)
    assert.equal(reported(report), ledger.octoberTax)
    if (!company.label) return
    const entry = report.entries.find(row => row.sourceKind === 'write_off')
    assert.deepEqual([entry.date, entry.nativeAmountCents ?? entry.amountCents],['2026-10-05', -ledger.writeOff[2]])
    assert.equal((await h.api(`reports/tax/${entry.invoiceId}?period=2026-10`, agent)).writeOff.taxCents, ledger.writeOff[2])
  })

  // November: later money counts in November, and October stays as it was.
  await part('later recovery', async () => {
    await clock('2026-11-03T10:00:00Z')
    const [amount, , tax] = ledger.laterRecovery
    const recovered = await api('writeoff.recover', { write_off: writeOff, payment: await receive(late, amount, '2026-11-03', 'RECOVERED-2'), amount })
    if (company.label) assert.equal(recovered.taxCents, tax)
  })
  await part('a limit in US dollars', async () => {
    await clock('2026-11-03T10:00:00Z')
    await applyPolicy(h, owner, 'credit.policy', { two_person_above: '10000' })
    const [amount] = ledger.small, body = { invoice: unpaid.id, amount, reason: 'Small remainder' }
    if (currency === 'USD') return void await api('writeoff.issue', body)
    for (const [action, fields] of [['writeoff.issue', body], ['balance.goodwill', { customer: over, amount: '1.00', reason: 'Small' }]]) {
      const refused = await api(action, fields, 409)
      assert.equal(refused.error, 'second_approver_required')
      assert.match(refused.next, /not compared with other currencies/)
    }
    const { request } = await api('writeoff.prepare', body)
    await api('writeoff.approve', { request }, 409)
    await h.api('writeoff.approve', finance, { request })
  })
  await part('a payment sent back', async () => {
    const [amount, cents, tax] = ledger.returned
    const sent = await api('payment.return', { ...toReturn, amount, returned_on: '2026-11-03', reference: 'SENT-BACK-2', reason: 'Work not wanted' })
    if (currency !== 'USD') await h.api('payment.return', finance, { refund: sent.id })
    assert.deepEqual((await api(`invoices/${toReturn.invoice}`)).credits.map(c => [c.currency, c.amount_cents, c.tax_cents]), [[currency, cents, tax]])
  })
  await part('parent and division', async () => {
    const parent = await customer(8, 'Parent'), divisions = [await customer(9, 'North'), await customer(10, 'South')]
    for (const division of divisions) await api('hierarchy.configure', { customer: division, parent, billing_mode: 'consolidated', revision: 0, consent: true })
    const price = (await api('price.create', { product: (await api('product.create', { code: 'desk', name: 'Desk' })).id, kind: 'flat', unit_amount: '100.00' })).id
    for (const division of divisions) await api('subscription.create', { customer: division, start_date: '2026-10-01', price: [price] })
    const run = await api('billrun.prepare', { period: '2026-10' }), drafts = (await api(`runs/${run.id}`)).invoices.filter(row => divisions.includes(row.customer_id))
    const one = await issue((await api('hierarchy.invoice.prepare', { parent, invoices: drafts.map(row => row.id) })).id, '2026-11-03')
    assert.deepEqual([one.currency, ...facts(one)], [currency, ...ledger.consolidated])
    if (company.label) assert.deepEqual(named(one), named(unpaid))
    const refused = await api('hierarchy.configure', { customer: foreign, parent, billing_mode: 'consolidated', revision: 0, consent: true }, 409)
    assert.equal(refused.error, 'hierarchy_currency_mismatch')
    assert.deepEqual(refused.detail, { parent: currency, customer: other })
  })
  await part('November tax', async () => {
    if (currency !== 'USD') await api('currency.rate.record', { currency, rate_date: '2026-11-03', usd_per_unit: '1.00', source: 'Synthetic worksheet' })
    assert.deepEqual([reported(await api('reports/tax?period=2026-10')), reported(await api('reports/tax?period=2026-11'))],[ledger.octoberTax, ledger.novemberTax])
  })
  // Money written off was never paid, so no credit may hand it back. This runs after the tax totals above.
  await part('a written-off invoice earns no credit', async () => {
    await applyPolicy(h, owner, 'credit.policy', { two_person_above: '' })
    const who = await customer(11, 'Never paid'), subscription = (await api('subscription.create', { customer: who, start_date: '2026-11-01', price: [large] })).id
    const run = await api('billrun.prepare', { period: '2026-11' }), draft = (await api(`runs/${run.id}`)).invoices.find(row => row.customer_id === who)
    const bill = await issue(draft.id, '2026-11-03'), item = (await api(`subscriptions/${subscription}`)).items[0].id
    const cancel = async (mode, status) => await api('subscription.cancel', { subscription, revision: (await api(`subscriptions/${subscription}`)).revision, mode, reason: 'Not paying' }, status)
    const change = (mode, status) => api('plan.change.prepare', { subscription, item, price: small, mode }, status)
    const pending = await cancel('immediate')
    assert.deepEqual(pending.credits.map(c => c.carriedCents), [0], 'unused days only reduce what is still owed')
    const { writeOff } = await api('writeoff.issue', { invoice: bill.id, amount: units(bill.total_cents), reason: 'Never paid' })
    assert.equal((await h.api('subscription.cancel.decide', finance, { cancellation: pending.cancellation, decision: 'approved' }, 409)).error, 'cancellation_source_written_off')
    await h.api('subscription.cancel.decide', finance, { cancellation: pending.cancellation, decision: 'rejected' })
    const half = Math.floor(bill.total_cents / 2), recover = async (cents, reference) => await api('writeoff.recover', { write_off: writeOff, payment: await receive(who, units(cents), '2026-11-03', reference), amount: units(cents) })
    await recover(half, 'PART-BACK')
    const refused = await cancel('immediate', 409)
    assert.equal(refused.error, 'cancellation_source_written_off', 'a part recovery is not enough')
    assert.match(refused.next, /term_end/)
    const smaller = await change('immediate', 409)
    assert.equal(smaller.error, 'plan_change_source_written_off')
    assert.match(smaller.next, /period_end/)
    assert.equal((await change('period_end')).quote.delta.totalCents, 0)
    const ended = await cancel('term_end')
    assert.deepEqual([ended.endDate, ended.cancellation], ['2027-11-01', undefined])
    assert.equal((await api(`customers/${who}/balance`)).carriedCents, 0)
    await recover(bill.total_cents - half, 'REST-BACK')
    assert.ok((await change('immediate')).quote.delta.totalCents < 0, 'a recovered invoice can be credited again')
    // The row that a signed processor event leaves for a card dispute.
    const dispute = status => h.database.prepare(`INSERT INTO nc_processor_objects(account_ref,object_ref,kind,customer_id,invoice_id,status,amount_cents,currency,observed_at)
      VALUES('acct_link_test','dp_smaller_plan','dispute',?,?,?,?,?,?) ON CONFLICT DO UPDATE SET status=excluded.status`).bind(who, bill.id, status, bill.total_cents, currency, Date.parse('2026-11-03T18:00:00Z')).run()
    await dispute('lost')
    assert.equal((await change('immediate', 409)).error, 'plan_change_source_disputed', 'money the card company took back earns no credit')
    await dispute('won')
    assert.ok((await change('immediate')).quote.delta.totalCents < 0)

    // The correction left unused credit on a bill that was never paid. It is used up before the write-off.
    const owed = { invoice: meteredInvoice, amount: units((await api(`invoices/${meteredInvoice}`)).balanceCents), reason: 'Never paid' }
    for (const action of ['writeoff.issue', 'writeoff.prepare']) {
      const blocked = await api(action, owed, 409)
      assert.deepEqual([blocked.error, blocked.detail.billCents, blocked.detail.olderCents], ['write_off_carried_credit', ledger.correction[2], 0])
      assert.match(blocked.next, /charge\.add and taxable false/)
    }
    const charge = (await api('charge.add', { customer: metered, amount: units(ledger.correction[2]), description: 'Unused correction credit set against the unpaid bill', taxable: false, effective_date: '2026-11-03' })).charge
    const offset = await issue((await api('invoice.manual', { customer: metered, charges: [charge], service_date: '2026-11-03' })).id, '2026-11-03')
    assert.deepEqual([...facts(offset), offset.balanceCents, (await api(`customers/${metered}/balance`)).carriedCents], [ledger.correction[2], 0, ledger.correction[2], 0, 0])
    const written = await api('writeoff.issue', owed)
    // The correction gave back its tax; the write-off gives back the rest, and no more.
    if (company.label) assert.equal(written.taxCents, ledger.usage[1] - ledger.correction[1])
    const correction = await api('usage.correction.prepare', { subscription: use, from_period: '2026-09', through_period: '2026-09', void_event_ids: ['right'], add_event_ids: [], reason: 'Not used', explanation: 'These calls were not made.' }, 409)
    assert.equal(correction.error, 'correction_source_written_off')
    assert.equal((await api(`customers/${metered}/balance`)).carriedCents, 0)
  })
  if (currency === 'USD') return
  const text = async path => (await h.page(path, owner)).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
  await part('the agent reads retention', async () => {
    const paired = await pairedAgent(h, owner)
    const answer = await paired.tool('nectar.retention.month', { period: '2026-10' }, { token: await accessToken(paired, { scope: 'read.retention_month' }) })
    const { currency: answered, closingMrrCents, definition } = answer.result.structuredContent
    assert.deepEqual([answered, closingMrrCents > 0], [currency, true])
    assert.doesNotMatch(definition, /USD/)
  })
  await part('pages in the company currency', async () => {
    const chase = await api('proposal.create', { kind: 'collection', title: 'Chase', payload: { customer: late } })
    assert.match(await text(`/app/proposals/${chase.id}`), new RegExp(`Overdue: ${currency} \\d`))
    const { subscription } = plans[up], { revision } = await api(`subscriptions/${subscription}`)
    await api('subscription.cancel', { subscription, revision, mode: 'immediate', effective_date: '2026-11-03', reason: 'Synthetic end' })
    const cancelled = await text(`/app/subscriptions/${subscription}`)
    assert.match(cancelled, new RegExp(`Exact credit ${currency} \\d`))
    assert.doesNotMatch(cancelled.slice(cancelled.indexOf('Unused advance-service cancellation'), cancelled.indexOf('Reactivation is allowed')), /\$/)
  })
  await part('a new price for a price change', async () => {
    const product = (await api('product.create', { code: 'seatless', name: 'Desk hire' })).id
    const price = (await api('price.create', { product, kind: 'flat', unit_amount: '100.00' })).id
    const subscriptions = [(await api('subscription.create', { customer: buyer, start_date: '2026-11-01', price: [price] })).id]
    const change = { product, kind: 'flat', unit_amount: '120.00', effective_date: '2026-12-01', subscriptions }
    const proposal = await api('proposal.create', { kind: 'price_change', title: 'Raise desk hire', payload: change })
    const shown = await text(`/app/proposals/${proposal.id}`)
    assert.ok(shown.includes(`New flat price ${currency} 120`) && shown.includes(`${currency} 120.00`), shown)
    assert.doesNotMatch(shown.slice(shown.indexOf('New flat price'), shown.indexOf('Unselected')), /\$/)
    const { price: added } = await h.api('proposal.decide', finance, { proposal: proposal.id, decision: 'approved' })
    assert.equal((await api('catalog')).prices.find(row => row.id === added).currency, currency)
    const elsewhere = (await api('product.create', { code: 'elsewhere', name: 'Elsewhere' })).id
    const abroad = (await api('price.create', { product: elsewhere, currency: other, kind: 'flat', unit_amount: '1.00' })).id
    const stray = (await api('subscription.create', { customer: foreign, start_date: '2026-11-01', price: [abroad] })).id
    assert.equal((await api('proposal.create', { kind: 'price_change', title: 'Both', payload: { ...change, subscriptions: [...subscriptions, stray] } }, 409)).error, 'currency_mismatch')
  })
  await part('a write-off in a second currency stays off the ledger', async () => {
    const invoice = await work(foreign, '10.00', '2026-11-03')
    const { request } = await api('writeoff.prepare', { invoice: invoice.id, amount: units(invoice.total_cents), reason: 'Gone' })
    await h.api('writeoff.approve', finance, { request })
    assert.match(await text(`/app/invoices/${invoice.id}`), /pending \(ledger_currency_mismatch\)\. Not sent/)
    const [posting] = (await api(`invoices/${unpaid.id}`)).writeOffs[0].postings
    assert.notEqual(posting.error, 'ledger_currency_mismatch')
  })
  await part('a contract is set up in the company currency', async () => {
    const who = 'Customer: Contract buyer; billing email contract@example.test.', term = 'Service runs from 2026-12-01 until 2027-02-01.'
    const fee = `Desk plan costs ${currency} 100.00 per month, billed monthly in arrears on day 1. Charges are non-taxable.`
    const entry = { key: 'desk', new_product: { code: 'contract-desk', name: 'Desk plan' }, kind: 'flat', unit_amount: '100', taxable: false, quote: fee }
    const order = catalog => ({ setup: true, source: { name: 'order.txt', text: `ORDER\n${who}\n${term}\n${fee}\n`, execution_reference: 'synthetic' },
      customer: { external_id: 'synthetic-contract', name: 'Contract buyer', billing_email: 'contract@example.test', quote: who }, catalog: [catalog],
      subscription: { external_id: 'synthetic-contract-plan', start_date: '2026-12-01', anchor_day: 1, end_date: '2027-02-01', quote: term },
      items: [{ key: 'desk', price: 'desk', quantity: 1, from: '2026-12-01', to: '2027-02-01', quote: fee }], ambiguities: [] })
    const abroad = (await api('catalog')).prices.find(price => price.currency === other).id
    assert.equal((await api('proposal.create', { kind: 'amendment', title: 'Mixed', payload: order({ key: 'desk', existing: abroad, quote: fee }) }, 409)).error, 'currency_mismatch')
    const proposal = await api('proposal.create', { kind: 'amendment', title: 'Order', payload: order(entry) })
    assert.equal(proposal.impact.currency, currency)
    const shown = await text(`/app/proposals/${proposal.id}`), billing = shown.slice(shown.indexOf('Billing setup'), shown.indexOf('Preview assumptions'))
    assert.ok(billing.includes(`${currency} 100.00`), billing)
    assert.doesNotMatch(billing, /\$/)
    const made = await h.api('proposal.decide', finance, { proposal: proposal.id, decision: 'approved' })
    assert.equal((await api(`customers/${made.customer}`)).currency, currency)
    assert.equal((await api('catalog')).prices.find(price => price.id === made.prices[0]).currency, currency)
  })
}
export const studioMonthFlow = (h, owner) => ownCurrencyMonth(h, owner, STUDIO)
export const softwareMonthFlow = (h, owner) => ownCurrencyMonth(h, owner, SOFTWARE)
