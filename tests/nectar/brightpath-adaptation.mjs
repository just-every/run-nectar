import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runIsolated } from './isolated.mjs'

const example = new URL('../../examples/brightpath-physio/', import.meta.url)
const profile = JSON.parse(await readFile(new URL('profile.json', example)))
const branding = JSON.parse(await readFile(new URL('branding.json', example)))

async function brightpathAdaptation(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  const settings = await h.page('/app/settings', owner)
  assert.match(settings, /<option value="Europe\/London">Europe\/London<\/option>/)
  const revision = (await api('business')).revision
  const business = await api('business.configure', { ...profile.business, revision })
  assert.equal(business.timezone, 'Europe/London')
  assert.equal(business.payment_terms_days, 14)

  const field = 'metadata_billing_clinic'
  const northgate = { external_id: 'BP-EMP-001', name: 'Northgate Works', billing_email: 'accounts@northgate-works.example', currency: 'GBP' }
  const other = (await api('customer.create', { ...northgate, external_id: 'BP-EMP-002', name: 'Parkside Works' })).id
  const list = await h.page('/app/customers', owner)
  assert.match(list, /<th[^>]*>Billing clinic<\/th>/)
  assert.match(list, /name="metadata_billing_clinic"/)
  const created = await h.submit('customer.create', owner, { ...northgate, [field]: 'Headingley' }, '/app/customers/{id}')
  assert.equal(created.searchParams.has('error'), false)
  const customer = created.pathname.split('/').at(-1)
  const detail = await h.page(created.pathname, owner)
  assert.match(detail, /<dt>Billing clinic<\/dt><dd>Headingley<\/dd>/)
  const metadata = await api(`metadata/customer/${customer}`)
  assert.equal(metadata.revision, 1)
  assert.deepEqual(metadata.metadata, { billing_clinic: 'Headingley' })
  assert.deepEqual((await api(`metadata/customer/${other}`)).metadata, {})

  const search = await h.page('/app/customers?search=hEaDiNgLeY', owner)
  assert.match(search, /Northgate Works/)
  assert.doesNotMatch(search, /Parkside Works/)
  const download = await h.page('/app/exports/customers.csv?metadata_key=billing_clinic&metadata_value=Headingley', owner)
  const [header, row] = download.trim().split('\r\n')
  assert.match(header, /,metadata\.billing_clinic$/)
  assert.match(row, /,BP-EMP-001,Northgate Works,.*?,Headingley$/)
  assert.doesNotMatch(download, /Parkside Works/)
  const signedOut = await h.raw('/app/exports/customers.csv')
  assert.equal(signedOut.status, 303)

  await h.rejectAudit('customer.create')
  await api('customer.create', { ...northgate, external_id: 'BP-EMP-FAILED', [field]: 'Roundhay' }, 500)
  await h.rejectAudit()
  assert.deepEqual(await api('customers?search=BP-EMP-FAILED'), [])

  const product = (await api('product.create', { code: 'employer-physio', name: 'Employer physiotherapy service' })).id
  const price = (await api('price.create', { product, kind: 'flat', unit_amount: '250', taxable: false, currency: 'GBP' })).id
  await api('subscription.create', { customer, start_date: '2026-08-01', price: [price] })
  const run = await api('billrun.prepare', { period: '2026-08' })
  const [invoice] = (await api(`runs/${run.id}`)).invoices
  await api('invoice.approve', { invoice: invoice.id, acknowledge: true })
  await api('invoice.finalise', { invoice: invoice.id, issue_date: '2026-09-01' })
  const issued = await api(`invoices/${invoice.id}`)
  assert.equal(issued.currency, 'GBP')
  assert.equal(issued.due_date, '2026-09-15')

  assert.equal(profile.business.invoice_branding.color, branding.primaryColor)
  assert.equal(profile.portal.brand_color, branding.primaryColor)
  assert.equal(profile.portal.brand_name, branding.name)
  await api('portal.configure', { ...profile.portal, hosts: [h.origin], parents: [] })
  const session = await api('portal.session.issue', { customer, audience: 'hosted', origin: h.origin })
  const query = new URLSearchParams({ session: session.token })
  const portalResponse = await h.raw(`/portal/invoices/${invoice.id}?${query}`)
  assert.equal(portalResponse.status, 200, 'customer invoice opens in the portal')
  const portal = await portalResponse.text()
  assert.ok(portal.includes(`<p class="merchant">${branding.name}</p>`))
  assert.ok(portal.includes(profile.business.invoice_branding.footer))
  assert.ok(!portal.includes('Headingley'), 'operator metadata stays out of the customer portal')

  const theme = await h.raw(`/portal/theme.css?${query}`)
  assert.equal(theme.status, 200, 'portal accent is available to the customer')
  assert.ok((await theme.text()).includes(`--accent:${branding.primaryColor}`))
  query.set('invoice', invoice.id)
  const invoiceTheme = await h.raw(`/portal/theme.css?${query}`)
  assert.equal(invoiceTheme.status, 200, 'issued invoice accent is available to the customer')
  assert.ok((await invoiceTheme.text()).includes(`--accent:${branding.primaryColor}`))
}

await runIsolated('brightpath-adaptation', 'brightpathAdaptation', async () => ({
  harnessOptions: () => ({ settings: profile.vars }),
  brightpathAdaptation,
}))
console.log('Brightpath adaptation passed')
