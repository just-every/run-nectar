// A company that bills by the year, in more than one currency, at prices each customer agreed, moves in from Chargebee.
import assert from 'node:assert/strict'
import { file } from './harness.mjs'
import { applyPolicy } from './policy-helper.mjs'

export const businessTimezone = 'America/Los_Angeles'
const seconds = iso => Date.parse(iso) / 1000
const jsonFile = (name, value) => file(`${name}.json`, JSON.stringify(value), 'application/json')

/** An invented book. Each subscription is [customer, currency, lines, first term start, end, extra fields]; its last bill is written from it. */
export function yearlyCapture() {
  const lists = { customers: [], item_prices: [], subscriptions: [], invoices: [], coupons: [] }
  for (const [currency, plan, seat] of [['USD', 240000, 18000], ['EUR', 225000, 16800], ['GBP', 195000, 14500]]) {
    const price = { currency_code: currency, period_unit: 'year', period: 1, status: 'active' }
    lists.item_prices.push({ ...price, id: `team-${currency}`, external_name: 'Team', item_type: 'plan', pricing_model: 'flat_fee', price: plan },
      { ...price, id: `seat-${currency}`, external_name: 'Extra seat', item_type: 'addon', pricing_model: 'per_unit', price: seat })
  }
  lists.item_prices.push({ id: 'archive-USD', external_name: 'Archive', item_type: 'addon', pricing_model: 'tiered', currency_code: 'USD', period_unit: 'year', period: 1 },
    { id: 'onboarding-USD', external_name: 'Onboarding', item_type: 'charge', pricing_model: 'flat_fee', price: 150000, currency_code: 'USD' })
  lists.coupons.push({ id: 'NONPROFIT15', invoice_name: 'Nonprofit 15%', discount_type: 'percentage', discount_percentage: 15, duration_type: 'forever', apply_on: 'invoice_amount' },
    { id: 'LAUNCH500', invoice_name: 'Launch offer', discount_type: 'fixed_amount', discount_amount: 50000, currency_code: 'USD', duration_type: 'limited_period', apply_on: 'invoice_amount' })
  const add = (name, currency, [plan, seat, seats], started, from, to, { customer = {}, sub = {}, off = () => 0, extra = [] } = {}) => {
    lists.customers.push({ id: name, company: `${name} Example`, email: `${name}@example.test`, preferred_currency_code: currency, ...customer })
    const items = [[`team-${currency}`, 'plan', 1, plan], [`seat-${currency}`, 'addon', seats, seat]]
    lists.subscriptions.push({ id: `${name}-sub`, customer_id: name, status: 'active', currency_code: currency, billing_period: 1, billing_period_unit: 'year', started_at: seconds(started), current_term_start: seconds(from), current_term_end: seconds(to), next_billing_at: seconds(to), auto_collection: 'on',
      subscription_items: items.map(([item_price_id, item_type, quantity, unit_price]) => ({ item_price_id, item_type, quantity, unit_price, amount: quantity * unit_price })), ...sub })
    const lines = [...items, ...extra].map(([entity_id, type, quantity, unit_amount], index) => ({ id: `${name}-${index}`, entity_id, entity_type: `${type}_item_price`, subscription_id: `${name}-sub`, quantity, unit_amount, amount: quantity * unit_amount, discount_amount: off(quantity * unit_amount), date_from: seconds(from), date_to: seconds(type === 'charge' ? from : to) }))
    const total = lines.reduce((sum, line) => sum + line.amount - line.discount_amount, 0)
    lists.invoices.push({ id: `QM-${lists.invoices.length + 1}`, customer_id: name, subscription_id: `${name}-sub`, status: 'paid', currency_code: currency, date: seconds(from), tax: 0, total, amount_paid: total, amount_due: 0, price_type: 'tax_exclusive', line_items: lines })
  }
  // Agreed prices above the list, a term that starts at a quarter to eleven, and a one-time charge beside it.
  add('larkspur', 'USD', [247200, 18500, 12], '2024-01-04T18:41:09Z', '2026-01-04T18:41:09Z', '2027-01-04T18:41:09Z', { extra: [['onboarding-USD', 'charge', 1, 150000]], sub: { cf_uplift_note: 'Countersigned: 5% more from 4 Jan 2027' }, customer: { cf_account_owner: 'Mika', net_term_days: 30 } })
  add('nordwind', 'EUR', [231800, 17300, 8], '2025-01-11T16:22:51Z', '2026-01-11T16:22:51Z', '2027-01-11T16:22:51Z', { customer: { refundable_credits: 18000, cf_account_owner: 'Mika', net_term_days: 30, meta_data: { do_not_email_invoices: true }, contacts: [{ email: 'ap+nordwind@example.test', enabled: true, send_billing_email: true }, { email: 'login@example.test', enabled: true, send_billing_email: false }] } })
  add('tamar', 'GBP', [195000, 14500, 15], '2024-01-14T08:00:00Z', '2026-01-14T08:00:00Z', '2027-01-14T08:00:00Z', { sub: { po_number: 'TET-2026-118' } })
  add('juniper', 'USD', [240000, 18000, 6], '2025-01-20T17:00:00Z', '2026-01-20T17:00:00Z', '2027-01-20T17:00:00Z', { sub: { coupons: [{ coupon_id: 'NONPROFIT15', applied_count: 2 }] }, off: amount => amount * 0.15 })
  add('leapday', 'USD', [240000, 18000, 2], '2024-02-29T18:00:00Z', '2026-02-28T18:00:00Z', '2027-02-28T18:00:00Z', { sub: { coupons: [{ coupon_id: 'LAUNCH500', applied_count: 2, apply_till: seconds('2027-03-29T17:00:00Z') }] }, off: amount => amount === 240000 ? 50000 : 0 })
  add('cobalt', 'USD', [240000, 18000, 25], '2025-03-10T17:00:00Z', '2026-03-10T17:00:00Z', '2027-03-10T17:00:00Z', { sub: { has_scheduled_changes: true, changes_scheduled_at: seconds('2027-03-10T17:00:00Z') } })
  add('wicket', 'USD', [240000, 18000, 4], '2025-01-17T21:30:00Z', '2026-01-17T21:30:00Z', '2027-01-17T21:30:00Z', { sub: { status: 'non_renewing', cancelled_at: seconds('2027-01-17T21:30:00Z') } })
  add('pennant', 'USD', [240000, 18000, 10], '2025-05-06T17:00:00Z', '2026-05-06T17:00:00Z', '2027-05-06T17:00:00Z')
  lists.subscriptions.at(-1).item_tiers = [{ item_price_id: 'archive-USD', starting_unit: 1, price: 6000 }]
  const kinds = { customers: 'customer', item_prices: 'item_price', subscriptions: 'subscription', invoices: 'invoice', coupons: 'coupon' }
  const wrapped = Object.fromEntries(Object.entries(lists).map(([name, rows]) => [name, { list: rows.map(row => ({ [kinds[name]]: row })) }]))
  return { manifest: { source: 'chargebee', site: 'quill', files: Object.fromEntries(Object.entries(lists).map(([name, rows]) => [name, { count: rows.length, has_more: false }])) }, ...wrapped }
}
export const yearlyUpload = capture => ({ source: 'chargebee', ...Object.fromEntries(Object.entries(capture).map(([name, value]) => [name, jsonFile(name, value)])) })

export async function chargebeeYearlyFlow(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  await h.advanceClock('2026-12-23T18:00:00Z')
  const capture = yearlyCapture(), upload = yearlyUpload(capture), preview = await api('import.preview', upload)
  assert.deepEqual(preview.create, { customer: 8, product: 6, price: 10, subscription: 7, invoice: 8 }, 'every list price once, and each agreed amount as one further version')
  const refused = Object.fromEntries(preview.rejected.map(row => [row.location, row.reason]))
  assert.match(refused['item_prices.json #7 (archive-USD)'], /tiered pricing is not imported/)
  assert.match(refused['subscriptions.json #8 (pennant-sub)'], /archive-USD is priced in tiers/)
  // Money and promises left behind are said first, by name and amount.
  const said = preview.attention.map(row => row.reason)
  assert.match(said[0], /nordwind Example holds EUR 180\.00 credit left from a credit note in Chargebee/)
  assert.ok(preview.attention.some(row => row.location === 'customers.json #3 (tamar)' && row.reason === 'The purchase order number of the subscription comes along, and each bill here prints it.'))
  assert.ok(said.some(text => /^Chargebee changes it on 2027-03-10; the change is not moved/.test(text)))

  // The company's own words can hold a price, and other people get its bills. What many records share is said once.
  assert.ok(said.some(text => text.includes('nordwind Example sends its bills to ap+nordwind@example.test as well. That contact comes along')), 'only a contact who gets bills is named')
  const own = field => preview.attention.filter(row => row.reason.startsWith(`Your own Chargebee field ${field} `)).map(row => [row.location, row.reason.match(/“(.*)”/)[1]])
  assert.deepEqual(own('cf_uplift_note'), [['subscriptions.json #1 (larkspur-sub)', 'Countersigned: 5% more from 4 Jan 2027']])
  assert.deepEqual(own('cf_account_owner'), [['customers.json: 2 records', 'Mika']])
  assert.deepEqual(own('do_not_email_invoices'), [['customers.json #2 (nordwind)', 'true']])
  assert.ok(preview.attention.some(row => row.location === 'customers.json: 2 records' && row.reason.startsWith('Chargebee gives 30 days to pay')))

  const { coupons: _, ...withoutCoupons } = capture, { coupons: __, ...files } = capture.manifest.files
  const blind = await api('import.preview', yearlyUpload({ ...withoutCoupons, manifest: { ...capture.manifest, files } }))
  assert.equal(blind.create.subscription, 5, 'a subscription never moves without the discount its customer has')
  assert.ok(blind.rejected.some(row => /coupon NONPROFIT15 is only named; add coupons\.json/.test(row.reason)))
  assert.equal((await api('import.preview', { ...upload, coupons: undefined }, 400)).error, 'capture_incomplete')

  await api('import.apply', { ...upload, fingerprint: preview.fingerprint })
  const customers = Object.fromEntries((await api('customers')).map(row => [row.external_id.split(':').at(-1), row]))
  assert.deepEqual(['larkspur', 'nordwind', 'tamar'].map(name => customers[name].currency), ['USD', 'EUR', 'GBP'])
  // Days to pay and the order number go on being what the customer's bills say.
  const settings = async name => { const { paymentTermsDays, poNumber } = JSON.parse((await api(`customers/${customers[name].id}`)).invoice_settings_json); return [paymentTermsDays ?? null, poNumber ?? ''] }
  assert.deepEqual([await settings('nordwind'), await settings('tamar'), await settings('cobalt')], [[30, ''], [null, 'TET-2026-118'], [null, '']])
  assert.deepEqual((await api(`customers/${customers.nordwind.id}`)).contacts.map(row => [row.email, row.role]), [['ap+nordwind@example.test', 'billing_cc']], 'accounts payable still gets a copy of the bill')
  // The customer list on its own, loaded after the full records, adds nobody a second time.
  const list = await api('import.preview', { source: 'chargebee', chargebee_customers: file('customers.csv', 'customer[id],customer[company]\nlarkspur,larkspur Example\nnewcomer,Newcomer Example\n', 'text/csv') })
  assert.deepEqual([list.create.customer, list.rejected.map(row => row.reason)], [1, ['already here from the full Chargebee records; change the customer here instead']])
  // Nectar's own bill for the term Chargebee billed last, beside Chargebee's.
  const january = await api('billrun.prepare', { period: '2026-01' }), drafts = (await api(`runs/${january.id}`)).invoices
  const draft = name => drafts.find(row => row.customer_id === customers[name].id)
  for (const [name, total] of [['larkspur', 469200], ['nordwind', 370200], ['tamar', 412500], ['juniper', 295800]]) {
    assert.equal(draft(name).total_cents, total, name)
    assert.equal(draft(name).status, 'shadow')
    assert.equal(draft(name).comparison.incumbent.reconciled, true, `${name}: ${JSON.stringify(draft(name).comparison.incumbent)}`)
  }
  assert.equal(draft('larkspur').comparison.incumbent.oneTimeCents, 150000)
  assert.match(await h.page(`/app/invoices/${draft('larkspur').id}`, owner), /One-time charges of \$1,500\.00 on that invoice do not renew/)
  assert.deepEqual([draft('larkspur').period_start, draft('larkspur').period_end], ['2026-01-04', '2027-01-04'])
  const [leap] = (await api(`runs/${(await api('billrun.prepare', { period: '2026-02' })).id}`)).invoices
  assert.deepEqual([leap.period_start, leap.period_end, leap.total_cents, leap.comparison.incumbent.reconciled], ['2026-02-28', '2027-02-28', 226000, true])
  // A discount of a fixed amount is named where the plan is read, not only on the next bill.
  const launch = await api(`subscriptions/${leap.subscription_id}`)
  assert.deepEqual(launch.couponAmounts.map(row => [row.value, row.note]), [['500.00', 'Chargebee coupon Launch offer']])
  assert.match(await h.page(`/app/subscriptions/${leap.subscription_id}`, owner), /\$500\.00 off each bill — Chargebee coupon Launch offer/)
  assert.equal((await api(`customers/${customers.wicket.id}`)).subscriptions[0].end_date, '2027-01-17')
  await inParts(h, owner)
  await taxedAsBefore(h, owner)
}

/** A site's book holding only these customers. */
function partOf(capture, site, names) {
  const { manifest, ...lists } = capture, mine = row => names.includes(row.customer_id ?? row.id)
  const part = { ...lists, ...Object.fromEntries(['customers', 'subscriptions', 'invoices'].map(name => [name, { list: lists[name].list.filter(row => mine(Object.values(row)[0])) }])) }
  return yearlyUpload({ manifest: { ...manifest, site, files: Object.fromEntries(Object.entries(part).map(([name, { list }]) => [name, { count: list.length, has_more: false }])) }, ...part })
}

/** A book may move in parts, though each part agreed other amounts for the same item prices. */
async function inParts(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status), capture = yearlyCapture()
  const juniper = capture.subscriptions.list.find(row => row.subscription.id === 'juniper-sub').subscription
  Object.assign(juniper, { net_term_days: 60 }).subscription_items[0].unit_price = 231000
  // A second subscription with its own terms and order number: one customer has one setting here, so a person chooses.
  const { subscription: sold } = structuredClone(capture.subscriptions.list.find(row => row.subscription.id === 'cobalt-sub'))
  capture.subscriptions.list.push({ subscription: { ...sold, id: 'cobalt-second', net_term_days: 20, po_number: 'PO-7' } })
  Object.assign(capture.subscriptions.list.find(row => row.subscription.id === 'cobalt-sub').subscription, { net_term_days: 45 })
  const move = async names => {
    const upload = partOf(capture, 'parted', names), preview = await api('import.preview', upload), done = await api('import.apply', { ...upload, fingerprint: preview.fingerprint })
    return { job: done.job, create: preview.create, state: done.state, said: preview.attention.map(row => row.reason).join('\n') }
  }
  const first = await move(['larkspur', 'nordwind', 'tamar']), second = await move(['juniper', 'cobalt'])
  assert.deepEqual([second.state, second.create], ['completed', { customer: 2, product: 0, price: 1, subscription: 3, invoice: 2 }], 'the second part adds only the amount the first did not have')
  assert.equal((await move(['juniper', 'cobalt'])).job, second.job, 'the same part again is the same move')
  assert.equal((await move(['larkspur', 'nordwind', 'tamar'])).job, first.job)
  assert.match(second.said, /Chargebee gives 60 days to pay\. That comes along/, 'days to pay that stand only on the subscription come along too')
  assert.match(second.said, /cobalt Example has 20 and 45 days to pay on different subscriptions[^\n]*none is moved/)
  assert.match(second.said, /cobalt Example has purchase order PO-7 on only some of its subscriptions/)
  // The same records with other contents are refused, in words an owner can act on.
  juniper.subscription_items[1].quantity++
  const form = new FormData()
  for (const [name, value] of Object.entries(partOf(capture, 'parted', ['juniper', 'cobalt']))) form.set(name, value.base64 ? new File([Buffer.from(value.base64, 'base64')], value.filename, { type: value.type }) : value)
  assert.match(await (await h.raw('/app/import/preview', { cookie: owner, form })).text(), /these files change records an earlier move brought, so nothing was moved[^<]*subscriptions\.json #1\./)
  const stands = await api('import.job', { job: first.job, action: 'undo' }, 409)
  assert.deepEqual([stands.error, stands.detail.blockers[0].reason], ['undo_blocked', '1 later record(s) depend on it'], 'the second part stands on the prices of the first')
  for (const { job } of [second, first]) assert.equal((await api('import.job', { job, action: 'undo' })).state, 'undone')
}

/** An Irish company's clients go on being taxed as Chargebee taxed them: reverse charge, an exemption with its number, and none abroad. */
async function taxedAsBefore(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status), { manifest, ...lists } = yearlyCapture()
  await applyPolicy(h, owner, 'tax.declare', { tax_country: 'IE', tax_mode: 'vat', tax_rate: '23', tax_registration: 'IE3344556FH', tax_reverse_charge: true, tax_note: 'Synthetic' })
  await api('tax.review', { revision: (await api('business')).revision, confirm: true })
  const kept = ['nordwind', 'tamar', 'larkspur'], of = rows => rows.filter(row => kept.includes(Object.values(row)[0].customer_id ?? Object.values(row)[0].id))
  const facts = { nordwind: { taxability: 'taxable', vat_number: 'DE 811.900.001', billing_address: { country: 'DE' } }, tamar: { taxability: 'exempt', exempt_number: '56B/2025/0113' }, larkspur: { taxability: 'taxable', billing_address: { country: 'US' } } }
  const capture = { ...lists, ...Object.fromEntries(['customers', 'subscriptions', 'invoices'].map(name => [name, { list: of(lists[name].list) }])) }
  for (const { customer } of capture.customers.list) Object.assign(customer, facts[customer.id])
  const upload = { ...yearlyUpload({ manifest: { ...manifest, site: 'inkwell', files: Object.fromEntries(Object.entries(capture).map(([name, { list }]) => [name, { count: list.length, has_more: false }])) }, ...capture }) }
  const said = preview => preview.attention.map(row => row.reason).join('\n'), plain = said(await api('import.preview', upload))
  assert.match(plain, /tamar Example is exempt from tax in Chargebee under number 56B\/2025\/0113 and arrives exempt here[^\n]*check that it still holds/)
  assert.match(plain, /country and VAT number come along, so bills here add no VAT and say reverse charge/)
  assert.match(plain, /Chargebee charges no tax here, and Nectar would add your declared rate[^\n]*untaxed_reference/)
  assert.match(await h.page('/app/import?source=chargebee', owner), /Why customers Chargebee does not tax are not taxed/)
  const named = { ...upload, untaxed_reference: 'No Irish VAT outside the EU' }, preview = await api('import.preview', named)
  assert.match(said(preview), /imported as exempt under “No Irish VAT outside the EU”/)
  const { job } = await api('import.apply', { ...named, fingerprint: preview.fingerprint })
  const people = Object.fromEntries((await api('customers')).filter(row => row.external_id.startsWith('chargebee:inkwell:')).map(row => [row.name.split(' ')[0], row.id]))
  const tax = async name => { const customer = await api(`customers/${people[name]}`); return [customer.tax_exempt, customer.tax_exempt_ref, customer.tax_country, customer.tax_number] }
  assert.deepEqual([await tax('nordwind'), await tax('tamar'), await tax('larkspur')], [[0, '', 'DE', 'DE811900001'], [1, '56B/2025/0113', '', ''], [1, 'No Irish VAT outside the EU', '', '']])
  const { ready, held } = await api('shadow/check')
  assert.deepEqual([ready, held].map(rows => rows.filter(row => Object.values(people).includes(row.customerId)).length), [3, 0], 'every first bill equals the last one, tax included')
  await api('import.job', { job, action: 'undo' })
  assert.equal((await api('customers')).filter(row => Object.values(people).includes(row.id)).length, 0, 'the move can still be undone whole')
}
