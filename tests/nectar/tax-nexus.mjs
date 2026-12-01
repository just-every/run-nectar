import assert from 'node:assert/strict'
import { file } from './harness.mjs'
import { csvRows } from './financial-reports.mjs'
import { applyPolicy } from './policy-helper.mjs'

export const harnessOptions = () => ({ localTime: '2026-10-15T20:00:00Z' })

export async function taxNexusFlow(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  const path = '/app/reports/tax-nexus'
  const read = () => api('reports/tax-nexus')
  const email = (await api('me')).email
  const configure = 'tax.nexus.configure'
  const period = { starts_on: '2026-09-01', ends_on: '2026-09-30' }
  const colorado = { ...period, state: 'CO', sales_threshold: '100', transaction_threshold: 5 }
  const texas = { ...period, state: 'TX', sales_threshold: '25', registered: true }
  const changeTax = { tax_jurisdiction: 'CA', tax_mode: 'flat_rate', tax_rate: '10', tax_note: 'Synthetic declared rate for nexus tests' }
  await applyPolicy(h, owner, 'tax.declare', changeTax)
  await api('tax.review', { revision: (await api('business')).revision })

  assert.match(await h.page(path, owner), /No measurement periods configured/)
  const saved = await h.submit(configure, owner, colorado, path)
  assert.equal(saved.pathname, path)
  assert.equal(saved.searchParams.get('notice'), 'Saved.')
  await api(configure, texas)
  assert.equal((await api(configure, { ...colorado, starts_on: period.ends_on, ends_on: '2026-10-01' }, 409)).error, 'tax_nexus_period_overlap')
  await api(configure, { ...period, state: 'WA' }, 400)
  await api(configure, { ...colorado, ends_on: '2026-09-31' }, 400)
  await api(configure, { ...colorado, sales_threshold: '100.001' }, 400)

  const customerFields = (id, state) => ({ external_id: id, name: id, billing_email: email, address: 'San Francisco, CA', ...(state ? { tax_destination_state: state } : {}) })
  const customer = async (id, state) => (await api('customer.create', customerFields(id, state))).id
  const customersPage = await h.page('/app/customers', owner)
  assert.match(customersPage, /Confirmed tax destination state/)
  assert.equal((await api('customer.create', customerFields('nexus-invalid', 'ZZ'), 400)).error, 'invalid_tax_destination_state')
  const co = await customer('nexus-colorado', 'co')
  const tx = await customer('nexus-texas', 'TX')
  const unknown = await customer('nexus-unconfirmed')
  const draft = async (id, day, amount) => {
    const charge = await api('charge.add', { customer: id, amount, description: 'Synthetic nexus sale', taxable: true, effective_date: day })
    return (await api('invoice.manual', { customer: id, charges: [charge.charge], service_date: day })).id
  }
  const finalise = async (id, day) => {
    await api('invoice.approve', { invoice: id, acknowledge: true })
    await api('invoice.finalise', { invoice: id, issue_date: day })
    return api(`invoices/${id}`)
  }
  const issue = async (id, day, amount) => finalise(await draft(id, day, amount), day)
  const warnings = () => h.mails.filter(mail => /economic nexus reached/.test(mail.subject))
  const tick = () => h.raw(`/cdn-cgi/local/scheduled?time=${Date.now()}&cron=${encodeURIComponent('* * * * *')}`)
  const rule = (report, state, entity = null) => report.rules.find(row => row.state === state && row.billing_entity_id === entity)

  await issue(co, '2026-08-31', '999')
  await issue(co, '2026-10-01', '999')
  const unissued = await draft(co, '2026-09-02', '999')
  const unconfirmed = await issue(unknown, '2026-09-02', '999')
  assert.equal(unconfirmed.tax_destination_state, null)
  assert.equal((await api(`invoices/${unissued}`)).tax_destination_state, null)
  assert.equal(rule(await read(), 'CO').sales_cents, 0)

  const entityAction = async (action, fields) => api(action, { ...fields, revision: (await api('business')).revision })
  const createEntity = (suffix, ein) => entityAction('entity.create', {
    legal_name: `Synthetic Nexus ${suffix}`, address: '1 Synthetic Way, CO, US', ein,
    invoice_prefix: suffix, invoice_number_width: 4, payment_terms_days: 30,
    processor_account_ref: `processor-${suffix}`, ledger_company_ref: `ledger-${suffix}`, tax_registration: `registration-${suffix}`,
  })
  const { id: north } = await createEntity('North', '12-3456789')
  const { id: south } = await createEntity('South', '23-4567890')
  const northCustomer = await customer('nexus-north', 'CO')
  const southCustomer = await customer('nexus-south', 'CO')
  await entityAction('customer.entity', { customer: northCustomer, entity: north, confirm: true })
  await entityAction('customer.entity', { customer: southCustomer, entity: south, confirm: true })
  const northRule = await api(configure, { ...colorado, entity: north })
  const southRule = await api(configure, { ...colorado, entity: south, registered: true })
  await api(configure, { ...colorado, entity: 'unknown-entity' }, 404)
  await issue(northCustomer, period.starts_on, '45')
  await issue(southCustomer, period.starts_on, '120')
  const scoped = await read()
  assert.deepEqual(scoped.rules.filter(row => row.state === 'CO').map(row => [row.id, row.sales_cents, row.transactions, row.status]).sort(), [
    [rule(scoped, 'CO').id, 0, 0, 'below_threshold'], [northRule.id, 4500, 1, 'below_threshold'], [southRule.id, 12000, 1, 'registered'],
  ].sort())
  assert.deepEqual(scoped.alerts, [], 'Invoices for another issuer cannot move a rule across a threshold')
  assert.match(await h.page(path, owner), /<option value="[^"]+">Synthetic Nexus North<\/option>/)

  const first = await issue(co, period.starts_on, '80')
  assert.deepEqual([first.tax_destination_state, first.subtotal_cents, first.tax_cents], ['CO', 8000, 800])
  assert.match(await h.page(`/app/invoices/${first.id}`, owner), /Tax destination at issue<\/dt><dd>CO/)
  let report = await read()
  assert.equal(rule(report, 'CO').status, 'approaching')
  assert.deepEqual(report.alerts.map(a => [a.milestone, a.sales_cents, a.transactions, a.delivery_status]), [[80, 8000, 1, 'pending']])
  const ticks = await Promise.all([tick(), tick()])
  assert.deepEqual(ticks.map(response => response.status), [200, 200])
  assert.equal(warnings().length, 1)
  assert.equal(warnings()[0].subject, 'CO economic nexus reached 80%')
  assert.match(warnings()[0].text, /CO, 2026-09-01 through 2026-09-30.*\$80\.00 of \$100\.00.*Transactions: 1 of 5/s)

  const current = await api(`customers/${co}`)
  await api('customer.update', { ...customerFields('nexus-colorado', 'TX'), customer: co, revision: current.revision })
  assert.equal((await api(`customers/${co}`)).tax_destination_state, 'TX')
  assert.equal((await api(`invoices/${first.id}`)).tax_destination_state, 'CO')
  const secondCustomer = await customer('nexus-colorado-second', 'CO')
  const second = await issue(secondCustomer, period.ends_on, '20')
  await api('invoice.finalise', { invoice: second.id, issue_date: period.ends_on }, 409)
  const registered = await issue(tx, '2026-09-15', '50')
  assert.equal(registered.tax_destination_state, 'TX')
  assert.equal((await tick()).status, 200)
  assert.equal((await tick()).status, 200)
  assert.deepEqual(warnings().map(mail => mail.subject), ['CO economic nexus reached 80%', 'CO economic nexus reached 100%'])
  assert.ok(warnings().every(mail => [mail.to].flat().includes(email)))
  assert.match(warnings()[1].text, /CO, 2026-09-01 through 2026-09-30.*\$100\.00 of \$100\.00.*Transactions: 2 of 5/s)

  report = await read()
  const issued = (await api('invoices')).data
  for (const row of report.rules) {
    const sources = issued.filter(invoice => invoice.billing_entity_id === row.billing_entity_id && invoice.tax_destination_state === row.state && invoice.issue_date >= row.starts_on && invoice.issue_date <= row.ends_on)
    assert.equal(row.sales_cents, sources.reduce((sum, invoice) => sum + invoice.subtotal_cents, 0))
    assert.equal(row.transactions, sources.length)
  }
  const coRule = rule(report, 'CO'), txRule = rule(report, 'TX')
  assert.deepEqual([coRule.sales_cents, coRule.transactions, coRule.status], [10000, 2, 'registration_due'])
  assert.deepEqual([txRule.sales_cents, txRule.transactions, txRule.status], [5000, 1, 'registered'])
  assert.deepEqual(report.alerts.map(a => [a.rule_id, a.milestone, a.delivery_status]), [[coRule.id, 80, 'accepted'], [coRule.id, 100, 'accepted']])
  const html = await h.page(path, owner)
  assert.match(html, new RegExp(`${coRule.id}[^]*?Registration due[^]*?\\$100\\.00 of \\$100\\.00`))
  assert.match(html, new RegExp(`${txRule.id}[^]*?Registered[^]*?\\$50\\.00 of \\$25\\.00`))
  assert.match(await h.page('/app/more', owner), /href="\/app\/reports\/tax-nexus">Economic nexus/)

  const northInvoice = await issue(northCustomer, period.ends_on, '35')
  assert.equal(northInvoice.billing_entity_id, north)
  assert.equal((await tick()).status, 200)
  assert.equal(warnings().length, 3)
  assert.equal(warnings()[2].subject, 'CO economic nexus reached 80%')
  assert.match(warnings()[2].text, /Synthetic Nexus North.*CO, 2026-09-01 through 2026-09-30.*\$80\.00 of \$100\.00/s)
  const savedNorth = rule(report, 'CO', north)
  const registeredNorth = await h.submit(configure, owner, { ...colorado, entity: north, revision: savedNorth.revision, registered: 'yes' }, path)
  assert.equal(registeredNorth.searchParams.get('notice'), 'Saved.')
  assert.equal(rule(await read(), 'CO', north).status, 'registered')
  assert.equal(rule(await read(), 'CO').status, 'registration_due')
  const invoicesCsv = await h.page('/app/exports/invoices.csv', owner)
  const exportedInvoice = csvRows(invoicesCsv).find(row => row.invoice_id === northInvoice.id)
  assert.deepEqual([exportedInvoice.tax_destination_state, exportedInvoice.billing_entity_id, exportedInvoice.currency], ['CO', north, 'USD'])
  const billRun = JSON.parse(await h.page(`/app/billing/${northInvoice.bill_run_id}.json`, owner))
  const exportedJson = billRun.invoices.find(row => row.id === northInvoice.id)
  assert.deepEqual([exportedJson.taxDestinationState, exportedJson.billingEntityId, exportedJson.currency], ['CO', north, 'USD'])
  await api(configure, { ...colorado, revision: coRule.revision, registered: true })
  await api(configure, { ...colorado, revision: coRule.revision }, 409)
  assert.equal(rule(await read(), 'CO').status, 'registered')
  assert.equal((await read()).alerts.length, 3, 'Registration changes preserve warning evidence')

  const wa = (await api('customer.create', { ...customerFields('nexus-washington', 'WA'), currency: 'CAD' })).id
  await issue(wa, '2026-09-03', '12')
  await api(configure, { ...period, state: 'WA', transaction_threshold: 1 })
  report = await read()
  const waRule = rule(report, 'WA')
  assert.deepEqual([waRule.sales_cents, waRule.transactions, waRule.non_usd_transactions, waRule.status], [0, 1, 1, 'registration_due'])
  assert.deepEqual(report.alerts.filter(a => a.rule_id === waRule.id).map(a => [a.milestone, a.transactions]), [[80, 1], [100, 1]])

  const accountant = 'nexus-accountant@example.test'
  await api('access.give', { email: accountant, name: 'Nexus reader', role: 'accountant' })
  const reader = await h.signIn(accountant, { requested: true })
  await h.api(configure, reader, colorado, 403)
  assert.deepEqual(await h.api('reports/tax-nexus', reader), report)
  assert.doesNotMatch(await h.page(path, reader), /action="\/app\/do\/tax\.nexus\.configure"/)
  await h.api('reports/tax-nexus', undefined, undefined, 401)
  assert.equal((await h.raw(path)).status, 303)

  const request = await api('erasure.request', { customer: co })
  await api('erasure.verify', { request: request.id, reason: 'Synthetic identity verification', evidence: file('verification.txt', 'Synthetic identity verified', 'text/plain') })
  await api('erasure.approve', { request: request.id, confirm: true })
  assert.equal((await api(`customers/${co}`)).tax_destination_state, null)
  assert.equal((await api(`invoices/${first.id}`)).tax_destination_state, 'CO')
  assert.deepEqual(await read(), report, 'Erasure clears the live destination and retains issued tax evidence')
  console.log('TAX-004: issued-invoice reconciliation, issuer isolation, once-only warnings, registration and role checks passed')
  return { invoice: first.id, customer: secondCustomer, report }
}
