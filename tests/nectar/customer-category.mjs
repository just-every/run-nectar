import assert from 'node:assert/strict'
import business from '../../examples/kettle-and-crumb/business.json' with { type: 'json' }
import customers from '../../examples/kettle-and-crumb/customers.json' with { type: 'json' }
import { runIsolated } from './isolated.mjs'

async function customerCategory(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  const generic = await api('business')
  assert.equal(generic.customer_category_label, '')
  assert.equal(generic.payment_terms_days, 30)
  assert.match(await h.page('/app/settings', owner), /value="Pacific\/Auckland"/)
  assert.doesNotMatch(await h.page('/app/customers', owner), /name="customer_category"/)

  const [first, second, third] = customers
  const disabled = await api('customer.create', first, 409)
  assert.equal(disabled.error, 'customer_category_disabled')
  assert.deepEqual(await api('customers'), [], 'a refused category must leave no customer')

  await api('business.configure', { ...business, revision: generic.revision })
  assert.match(await h.page('/app/settings', owner), /value="Pacific\/Auckland" selected/)
  assert.match(await h.page('/app/customers', owner), /Delivery run[\s\S]*name="customer_category"/)
  const result = await h.submit('customer.create', owner, first, '/app/customers/{id}')
  assert.equal(result.searchParams.has('error'), false)
  const customer = result.pathname.split('/').at(-1)
  assert.equal((await api(`customers/${customer}`)).metadata_revision, 1)
  await api('customer.create', second)
  await api('customer.create', third)
  const legacy = await api('customer.create', { external_id: 'LEGACY', name: 'Uncategorised Cafe', billing_email: 'ap@example.test' })
  assert.deepEqual((await api(`customers/${legacy.id}`)).metadata, {})

  assert.deepEqual((await api('customers?search=central+tue')).map(row => row.external_id), [first.external_id, second.external_id])
  const listing = await h.page('/app/customers?search=central+tue', owner)
  assert.match(listing, /Delivery run[\s\S]*Piko Coffee[\s\S]*Central Tue\/Fri/)
  assert.doesNotMatch(listing, /Harbour Steps Coffee|Uncategorised Cafe/)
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

  // This test's isolated harness supplies a reviewed US tax fixture. Only
  // the site's existing invoice rule and the customer presentation are exercised.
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

await runIsolated(import.meta.url, 'customerCategory', async () => ({ customerCategory }))
