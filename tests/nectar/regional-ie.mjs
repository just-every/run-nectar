// An Irish company sets up from an empty installation: IE billing address with a free-text county, EUR, Europe/Dublin,
// 23% VAT declared and reviewed before issue, one VAT invoice to an Irish customer and one EU reverse-charge invoice
// to a German business with a VAT number, and a payment recorded against the VAT invoice.
import assert from 'node:assert/strict'
import { oneCurrencyMonth } from './one-currency-month.mjs'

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
  await control('credit.issue', 'amount').fill('20.00')
  await control('credit.issue', 'reason').fill('Synthetic missed visit')
  await submit(form('credit.issue'))
  const [credit] = (await api(vatPath.slice('/app/'.length))).credits
  assert.deepEqual([credit.amount_cents, credit.subtotal_cents, credit.tax_cents], [2000, 1626, 374])
  await control('payment.record', 'amount').fill('201.40')
  await control('payment.record', 'received_on').fill(serviceDate)
  await control('payment.record', 'reference').fill('SYNTHETIC-IE-TRANSFER')
  await submit(form('payment.record'))
  await control('payment.allocate', 'amount').fill('201.40')
  await submit(form('payment.allocate'))
  const paid = await api(vatPath.slice('/app/'.length))
  assert.equal(paid.balanceCents, 0)
  assert.equal((await api(`customers/${hotel}`)).ledger.payments[0].currency, 'EUR')
  await capture('ie-vat-invoice-paid', vatPath)
  await capture('ie-tax-report', '/app/reports/tax?period=2026-10')
  await oneCurrencyMonth(h, owner, { currency: 'EUR', month: '2026-10', today: '2026-11-08T10:00:00Z', late: berlin,
    ledger: { reports: { billings: 40140, tax: 3766, credits: 2000, collections: 20140 }, beforeTaxCents: 34374, owedCents: 18000 } })
}
