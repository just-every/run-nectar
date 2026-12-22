// An Irish company sets up from an empty installation: IE billing address with a free-text county, EUR, Europe/Dublin,
// 23% VAT declared and reviewed before issue, one VAT invoice to an Irish customer and one EU reverse-charge invoice
// to a German business with a VAT number, a payment recorded against the VAT invoice, and half of it sent back.
import assert from 'node:assert/strict'
import { applyPolicy } from './policy-helper.mjs'

export async function irishSetup(h, owner, page, capture, submit) {
  const form = action => page.locator(`form[action="/app/do/${action}"]`)
  const control = (action, name) => form(action).locator(`[name="${name}"]`)
  const api = (action, body, status) => h.api(action, owner, body, status)
  const go = path => page.goto(h.origin + path)

  await capture('ie-first-run', '/app/settings')
  const identity = 'business.configure'
  await control(identity, 'legal_name').fill('Synthetic Ardnagree Garden Design')
  await control(identity, 'address').fill('Main Street, Kinsale')
  await control(identity, 'address_country').selectOption('IE')
  await control(identity, 'address_region').fill('County Cork')
  await control(identity, 'currency').selectOption('EUR')
  await control(identity, 'timezone').selectOption('Europe/Dublin')
  await control(identity, 'invoice_prefix').fill('ARD')
  await control(identity, 'payment_terms_days').fill('14')
  await submit(form(identity))
  const saved = await api('business')
  assert.deepEqual([saved.address_country, saved.address_region, saved.currency, saved.timezone], ['IE', 'County Cork', 'EUR', 'Europe/Dublin'])
  assert.equal(saved.taxReady, false)

  // Reverse charge is EU VAT only and names the business's own VAT number.
  assert.equal((await api('tax.declare', { tax_country: 'IE', tax_mode: 'vat', tax_rate: '23', tax_reverse_charge: true, tax_note: 'Synthetic' }, 400)).error, 'reverse_charge_requires_registration')
  assert.equal((await api('tax.declare', { tax_country: 'NZ', tax_mode: 'gst', tax_rate: '15', tax_registration: 'NZ123', tax_reverse_charge: true, tax_note: 'Synthetic' }, 400)).error, 'reverse_charge_requires_eu_vat')
  const tax = 'tax.declare'
  await control(tax, 'tax_country').selectOption('IE')
  await control(tax, 'tax_mode').selectOption('vat')
  await control(tax, 'tax_rate').fill('23')
  await control(tax, 'tax_registration').fill('IE 1234567 T')
  await control(tax, 'tax_reverse_charge').check()
  await control(tax, 'tax_note').fill('Synthetic standard rate for this test business')
  await submit(form(tax))
  const confirmation = form('policy.decide').filter({ has: page.locator('input[value="approved"]') })
  await confirmation.locator('[name=confirm_single]').check()
  await submit(confirmation)
  const declared = await api('business')
  assert.deepEqual([declared.tax_country, declared.tax_jurisdiction, declared.tax_label, declared.tax_rate, declared.tax_registration, declared.tax_reverse_charge, declared.taxReady],
    ['IE', 'IE', 'VAT', '23.00', 'IE1234567T', 1, false])
  await capture('ie-declared-vat', '/app/settings')

  const product = (await api('product.create', { code: 'garden-plan', name: 'Monthly garden maintenance plan' })).id
  const price = (await api('price.create', { product, kind: 'flat', unit_amount: '180' })).id
  assert.equal((await api('catalog')).prices.find(row => row.id === price).currency, 'EUR')

  const addCustomer = async (id, name, email, country, number) => {
    await go('/app/customers')
    const create = 'customer.create'
    assert.equal(await control(create, 'currency').inputValue(), 'EUR')
    await control(create, 'external_id').fill(id)
    await control(create, 'name').fill(name)
    await control(create, 'billing_email').fill(email)
    await control(create, 'tax_country').selectOption(country)
    if (number) await control(create, 'tax_number').fill(number)
    await submit(form(create))
    return new URL(page.url()).pathname.split('/').at(-1)
  }
  const hotel = await addCustomer('TEST-IE-1', 'Synthetic Kinsale Hotel', 'hotel@example.test', 'IE', '')
  const berlin = await addCustomer('TEST-DE-1', 'Synthetic Berlin Offices GmbH', 'berlin@example.test', 'DE', 'DE 123 456 789')
  await capture('ie-customer-reverse-charge', `/app/customers/${berlin}`)

  const serviceDate = '2026-10-22'
  const invoiceFor = async customer => {
    await api('charge.add', { customer, price, effective_date: serviceDate })
    await go(`/app/customers/${customer}`)
    const manual = form('invoice.manual')
    for (const charge of await manual.locator('[name=charges]').all()) await charge.check()
    await control('invoice.manual', 'service_date').fill(serviceDate)
    await submit(manual)
    const path = new URL(page.url()).pathname
    await submit(form('invoice.approve'))
    return path
  }
  const vatPath = await invoiceFor(hotel), reversePath = await invoiceFor(berlin)
  assert.equal((await api('invoice.finalise', { invoice: vatPath.split('/').at(-1), issue_date: serviceDate }, 409)).error, 'tax_not_reviewed')
  await go('/app/settings')
  await submit(form('tax.review'))
  assert.equal((await api('business')).taxReady, true)
  await capture('ie-reviewed-vat', '/app/settings')
  for (const path of [vatPath, reversePath]) {
    await go(path)
    await control('invoice.finalise', 'issue_date').fill(serviceDate)
    await submit(form('invoice.finalise'))
  }

  const vat = await api(vatPath.slice('/app/'.length))
  assert.deepEqual([vat.status, vat.currency, vat.subtotal_cents, vat.tax_cents, vat.total_cents], ['issued', 'EUR', 18000, 4140, 22140])
  assert.deepEqual([vat.calculation.tax.label, vat.calculation.tax.rate, vat.calculation.tax.registration, vat.calculation.tax.reverseCharge], ['VAT', '23.00', 'IE1234567T', undefined])
  assert.equal(vat.due_date, '2026-11-05')
  await capture('ie-vat-invoice', vatPath)
  assert.match(await page.locator('main').innerText(), /VAT \(23\.00%\)[\s\S]*Our VAT number: IE1234567T/)

  const reverse = await api(reversePath.slice('/app/'.length))
  assert.deepEqual([reverse.status, reverse.currency, reverse.subtotal_cents, reverse.tax_cents, reverse.total_cents], ['issued', 'EUR', 18000, 0, 18000])
  assert.deepEqual(reverse.calculation.tax.reverseCharge, { customerCountry: 'DE', customerTaxId: 'DE123456789' })
  await capture('ie-reverse-charge-invoice', reversePath)
  const staffText = await page.locator('main').innerText()
  for (const text of ['VAT (reverse charge)', 'Our VAT number: IE1234567T', 'Your VAT number: DE123456789', 'Reverse charge: VAT to be accounted for by the customer']) assert.ok(staffText.includes(text), text)

  // The customer's own copy says so too.
  await api('portal.configure', { hosts: [h.origin], parents: [] })
  const session = await api('portal.session.issue', { customer: berlin, origin: h.origin, audience: 'hosted' })
  await capture('ie-reverse-charge-customer-copy', `/portal/invoices/${reverse.id}?session=${encodeURIComponent(session.token)}`)
  assert.match(await page.locator('main').innerText(), /Your VAT number: DE123456789[\s\S]*Reverse charge: VAT to be accounted for by the customer/)

  await go(vatPath)
  await control('payment.record', 'amount').fill('221.40')
  await control('payment.record', 'received_on').fill(serviceDate)
  await control('payment.record', 'reference').fill('SYNTHETIC-IE-TRANSFER')
  await submit(form('payment.record'))
  await control('payment.allocate', 'amount').fill('221.40')
  await submit(form('payment.allocate'))
  const paid = await api(vatPath.slice('/app/'.length))
  assert.equal(paid.balanceCents, 0)
  assert.equal((await api(`customers/${hotel}`)).ledger.payments[0].currency, 'EUR')
  await capture('ie-vat-invoice-paid', vatPath)

  // Half goes back in euros: the credit carries its VAT, the invoice stays settled and only the rest can go back later.
  const back = { payment: paid.allocations[0].payment_id, returned_on: serviceDate, reason: 'Synthetic partial return' }
  assert.equal((await api('payment.return', { ...back, amount: '221.41', reference: 'SYNTHETIC-IE-RETURN-0' }, 409)).error, 'exceeds_returnable_amount')
  const returning = 'payment.return'
  assert.match(await form(returning).innerText(), /Amount returned \(EUR\)/)
  for (const [name, value] of Object.entries({ amount: '110.70', returned_on: serviceDate, reference: 'SYNTHETIC-IE-RETURN-1', reason: back.reason })) await control(returning, name).fill(value)
  await submit(form(returning))
  const returned = await api(vatPath.slice('/app/'.length))
  assert.deepEqual(returned.credits.map(row => [row.currency, row.amount_cents, row.subtotal_cents, row.tax_cents, row.applied_cents]), [['EUR', 11070, 9000, 2070, 0]])
  assert.deepEqual([returned.balanceCents, returned.refunds.map(row => [row.status, row.amountCents])], [0, [['completed', 11070]]])
  assert.equal((await api('payment.return', { ...back, amount: '110.71', reference: 'SYNTHETIC-IE-RETURN-2' }, 409)).detail.returnableCents, 11070)
  await capture('ie-vat-invoice-returned', vatPath)
  assert.match(await page.locator('main').innerText(), /Returned Oct 22, 2026\s+EUR 110\.70/)
  await go(`/app/customers/${hotel}`)
  assert.match(await page.locator('main').innerText(), /completed\s+EUR 110\.70\s+SYNTHETIC-IE-RETURN-1/)

  // Reports are in USD at each day's recorded rate: the return on its own day, its credit and VAT on the credit's day.
  const period = `period=${serviceDate.slice(0, 7)}`
  assert.equal((await api(`reports/refunds?${period}`, undefined, 409)).error, 'daily_rate_required')
  for (const [rate_date, usd_per_unit] of [[serviceDate, '1.10'], ['2026-10-23', '1.20']]) await api('currency.rate.record', { currency: 'EUR', rate_date, usd_per_unit, source: 'Synthetic worksheet' })
  const refunds = await api(`reports/refunds?${period}`)
  assert.deepEqual([refunds.totalCents, refunds.entries.map(row => [row.nativeCurrency, row.nativeAmountCents, row.amountCents])], [-12177, [['EUR', -11070, -12177]]])
  await capture('ie-return-usd-source', refunds.entries[0].href)
  assert.match(await page.locator('main').innerText(), /Original transaction \S*EUR 110\.70; reporting value \S*121\.77 USD/)
  assert.deepEqual((await api(`reports/tax?${period}`)).entries.filter(row => row.amountCents).map(row => [row.nativeAmountCents, row.amountCents]), [[4140, 4554], [-2070, -2484]])

  // The second-approver limit is a USD amount and is never compared with euros: while one is set, another person approves a return.
  await applyPolicy(h, owner, 'credit.policy', { two_person_above: '1000' })
  const waiting = await api('payment.return', { ...back, amount: '110.70', reference: 'SYNTHETIC-IE-RETURN-2' })
  assert.deepEqual([waiting.status, waiting.needsSecondApprover], ['pending', true])
  assert.equal((await api('payment.return', { refund: waiting.id }, 409)).error, 'second_approver_required')
  assert.equal((await api(vatPath.slice('/app/'.length))).credits.length, 1)
}
