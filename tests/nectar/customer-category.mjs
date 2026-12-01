import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import business from '../../examples/kettle-and-crumb/business.json' with { type: 'json' }
import customers from '../../examples/kettle-and-crumb/customers.json' with { type: 'json' }
import { harness } from './harness.mjs'
import { applyPolicy } from './policy-helper.mjs'

function assertUpgradePreservesSettings() {
  const directory = new URL('../../migrations/core/', import.meta.url)
  const names = readdirSync(directory).filter(name => name.endsWith('.sql')).sort()
  const category = names.find(name => name.endsWith('_customer_category.sql'))
  const regional = '0136_regional_billing.sql'
  const reconcile = names.find(name => name.endsWith('_customer_category_column_order.sql'))
  assert.ok(category && reconcile && names.includes(regional))
  const migrations = new Map(names.slice(0, names.indexOf(reconcile) + 1).map(name => [name, readFileSync(new URL(name, directory), 'utf8')]))

  // Main and the adaptation each shipped one migration before the merge.
  // A fresh restore must see the same schema whichever one ran first.
  const schemas = [[category, regional], [regional, category]].map(([first, second]) => {
    const db = new DatabaseSync(':memory:')
    try {
      for (const [name, sql] of migrations) if (name < regional) db.exec(sql)
      db.exec(migrations.get(first))
      db.prepare(`INSERT INTO nc_business (singleton, legal_name, timezone, invoice_prefix, payment_terms_days, updated_at)
        VALUES (1, ?, ?, ?, ?, 0)`).run(business.legal_name, business.timezone, business.invoice_prefix, business.payment_terms_days)
      if (first === category) db.prepare('UPDATE nc_business SET customer_category_label = ?').run(business.customer_category_label)
      if (first === regional) db.exec("UPDATE nc_business SET currency = 'AUD', address_country = 'AU', address_region = 'QLD'")
      db.exec(migrations.get(second))
      for (const [name, sql] of migrations) if (name > regional && name < category) db.exec(sql)
      const before = db.prepare('SELECT * FROM nc_business').get()
      assert.equal(before.customer_category_label, first === category ? business.customer_category_label : '')
      assert.equal(before.currency, first === regional ? 'AUD' : 'USD')
      const generation = () => db.prepare('SELECT value FROM nc_privacy_generation WHERE id = 1').get().value
      const previous = generation()
      db.exec(migrations.get(reconcile))
      assert.deepEqual(db.prepare('SELECT * FROM nc_business').get(), before)
      assert.equal(generation(), previous)
      db.exec("UPDATE nc_business SET customer_category_label = 'Route'")
      assert.equal(generation(), previous + 1)
      return db.prepare('SELECT name, sql FROM sqlite_schema ORDER BY name').all()
    } finally {
      db.close()
    }
  })
  assert.deepEqual(...schemas, 'Both upgrade orders must produce the same archive schema')
}

async function customerCategory(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  assert.equal(await api('business'), null)
  const unconfigured = await h.raw('/app/customers', { cookie: owner })
  assert.equal(unconfigured.status, 303)
  assert.equal(new URL(unconfigured.headers.get('location')).pathname, '/app/settings')
  const setupPage = await h.page('/app/settings', owner)
  assert.match(setupPage, /name="address_country"><option value="">Use the full billing address/)
  assert.match(setupPage, /value="Pacific\/Auckland"/)
  const legacy = await api('customer.create', { external_id: 'LEGACY', name: 'Uncategorised Cafe', billing_email: 'ap@example.test' })
  await api('business.configure', { legal_name: 'Cedar Software Inc', timezone: 'America/Los_Angeles', invoice_prefix: 'CD', payment_terms_days: 30 })
  const generic = await api('business')
  assert.equal(generic.customer_category_label, '')
  assert.equal(generic.payment_terms_days, 30)
  const unadapted = await h.page('/app/customers', owner)
  assert.match(unadapted, /Uncategorised Cafe/)
  assert.doesNotMatch(unadapted, /name="customer_category"/)

  const [first, second, third] = customers
  const disabled = await api('customer.create', first, 409)
  assert.equal(disabled.error, 'customer_category_disabled')
  assert.deepEqual((await api('customers')).map(row => row.id), [legacy.id], 'a refused category must leave no customer')

  const { invoice_branding: branding, ...identity } = business
  const settings = await h.submit('business.configure', owner, {
    ...identity, revision: generic.revision, currency: 'USD', address_country: '', address_region: '',
    customer_category_edit: 'yes', invoice_branding_edit: 'yes',
    invoice_color: branding.color, invoice_footer: branding.footer, invoice_remit_to: branding.remitTo,
  }, '/app/settings')
  assert.equal(settings.searchParams.has('error'), false)
  assert.match(await h.page('/app/settings', owner), /value="Pacific\/Auckland" selected/)
  assert.equal((await api('business')).address, business.address)
  assert.match(await h.page('/app/customers', owner), /Delivery run[\s\S]*name="customer_category"/)
  const result = await h.submit('customer.create', owner, first, '/app/customers/{id}')
  assert.equal(result.searchParams.has('error'), false)
  const customer = result.pathname.split('/').at(-1)
  assert.equal((await api(`customers/${customer}`)).metadata_revision, 1)
  await api('customer.create', second)
  await api('customer.create', third)
  assert.deepEqual((await api(`customers/${legacy.id}`)).metadata, {})

  assert.deepEqual((await api('customers?search=central+tue')).map(row => row.external_id), [first.external_id, second.external_id])
  const listing = await h.page('/app/customers?search=central+tue', owner)
  assert.match(listing, /Delivery run[\s\S]*Piko Coffee[\s\S]*Central Tue\/Fri/)
  assert.doesNotMatch(listing, /Harbour Steps Coffee|Uncategorised Cafe/)
  assert.match(listing, /href="\/app\/exports\/customers\.csv\?search=central\+tue">Download filtered customer CSV/)
  assert.match(await h.page(`/app/customers/${customer}`, owner), /<dt>Delivery run<\/dt><dd>Central Tue\/Fri<\/dd>/)
  const filter = new URLSearchParams({ metadata_key: 'customer_category', metadata_value: first.customer_category })
  assert.match(await h.page(`/app/customers?${filter}`, owner), /Download filtered customer CSV/)
  const download = await h.raw(`/app/exports/customers.csv?${filter}`, { cookie: owner })
  assert.equal(download.status, 200)
  assert.match(download.headers.get('content-type'), /text\/csv/)
  const csv = await download.text()
  assert.match(csv, /metadata_json/)
  assert.match(csv, /""customer_category"":""Central Tue\/Fri""/)
  assert.match(csv, /KC-101[\s\S]*KC-102/)
  assert.doesNotMatch(csv, /KC-103|LEGACY/)
  assert.equal((await h.raw(`/app/exports/customers.csv?${filter}`)).status, 303)
  const searchDownload = await h.raw('/app/exports/customers.csv?search=central+tue', { cookie: owner })
  assert.equal(await searchDownload.text(), csv, 'search and exact category select the same two customer rows')
  filter.set('search', 'piko')
  const combined = await h.raw(`/app/exports/customers.csv?${filter}`, { cookie: owner })
  const combinedCsv = await combined.text()
  assert.match(combinedCsv, /KC-101/)
  assert.doesNotMatch(combinedCsv, /KC-102|KC-103|LEGACY/)
  const accountantEmail = 'category-accountant@example.test'
  await api('access.give', { email: accountantEmail, name: 'Category accountant', role: 'accountant' })
  const accountant = await h.signIn(accountantEmail, { requested: true })
  assert.equal((await h.raw(`/app/exports/customers.csv?search=central+tue`, { cookie: accountant })).status, 200)
  assert.equal((await h.api('customer.create', accountant, first, 403)).error, 'forbidden')

  // Rehearse the invoice with an explicit US tax fixture.
  await applyPolicy(h, owner, 'tax.declare', { tax_jurisdiction: 'CA', tax_mode: 'no_tax', tax_note: 'USD rehearsal for the bakery example' })
  await api('tax.review', { revision: (await api('business')).revision })
  const charge = await api('charge.add', { customer, amount: '52', description: 'Wholesale bread delivery', effective_date: '2026-10-01', taxable: false })
  const invoice = await api('invoice.manual', { customer, charges: [charge.charge], service_date: '2026-10-01' })
  await api('invoice.approve', { invoice: invoice.id, acknowledge: true })
  await api('invoice.finalise', { invoice: invoice.id, issue_date: '2026-10-01' })
  assert.equal((await api(`invoices/${invoice.id}`)).due_date, '2026-10-15')
  await api('portal.configure', { hosts: [h.origin], parents: [], brand_color: business.invoice_branding.color })
  const session = await api('portal.session.issue', { customer, origin: h.origin, audience: 'hosted' })
  const query = new URLSearchParams({ session: session.token })
  const presented = await h.page(`/portal/invoices/${invoice.id}?${query}`)
  assert.ok(presented.includes('Kettle &amp; Crumb'), 'customer sees the merchant name')
  assert.ok(presented.includes(business.invoice_branding.footer.replace('&', '&amp;')), 'customer sees the saved wording')
  assert.ok(presented.includes(branding.remitTo), 'customer sees the saved remittance text')
  assert.match(presented, /Net 14/)
  assert.doesNotMatch(presented, /Central Tue\/Fri/, 'the category is operator metadata')
  const style = await h.page(`/portal/theme.css?${query}&invoice=${invoice.id}`)
  assert.ok(style.includes(`--accent:${business.invoice_branding.color}`))

  const configured = await api('business')
  await api('business.configure', { ...business, revision: configured.revision, customer_category_edit: true, customer_category_label: '' })
  assert.doesNotMatch(await h.page('/app/customers', owner), /name="customer_category"/)
  assert.equal((await api(`customers/${customer}`)).metadata.customer_category, first.customer_category)
  console.log('Customer category create, list, search and CSV; branded Net 14 invoice passed')
}

assertUpgradePreservesSettings()
const h = await harness()
try {
  assert.equal((await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Nectar Owner' } })).status, 303)
  const owner = await h.signIn(h.vars.OWNER_EMAIL)
  await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
  await customerCategory(h, owner)
} finally {
  await h.close()
}
