// Only use a disposable local installation with synthetic data.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const [mode, address, checkout = process.cwd(), ...extra] = process.argv.slice(2)
assert.ok(['populate', 'check', 'set-cad', 'restore-access', 'end-access'].includes(mode) && address &&
  (extra.length === 0 || extra.length === 1 && extra[0] === '--v0.1.2'),
'Usage: node examples/juniper-legal/rehearse.mjs populate|check|set-cad|restore-access|end-access ORIGIN [CHECKOUT] [--v0.1.2]')
const legacy = extra.includes('--v0.1.2')
const base = new URL(address)
assert.ok(base.origin === address && base.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname), 'Use a local HTTP origin')
const profile = JSON.parse(await readFile(new URL('./profile.json', import.meta.url), 'utf8'))
const key = /^RER_DEV_KEY=([A-Za-z0-9_-]+)$/m.exec(await readFile(join(checkout, '.rer/local/dev-key.env'), 'utf8'))?.[1]
assert.ok(key, 'Start the disposable checkout with rer dev first')

async function request(path, { cookie, body, form, headers, status = 200 } = {}) {
  const url = new URL(path, base)
  assert.ok(url.origin === base.origin, 'The rehearsal only uses its local installation origin')
  const response = await fetch(url, {
    redirect: 'manual',
    method: body || form ? 'POST' : 'GET',
    headers: { ...headers, ...(cookie ? { cookie } : {}), ...(body || form ? {
      origin: base.origin,
      'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json',
    } : {}) },
    body: form ?? (body ? JSON.stringify(body) : undefined),
  })
  // Avoid printing a path that might hold a signed portal session.
  assert.equal(response.status, status, `${url.pathname} returned an unexpected status`)
  return response
}

async function signIn(as) {
  const args = new URLSearchParams({ as, returnTo: '/app' })
  const response = await request(`/auth/dev/enter?${args}`, { headers: { 'x-rer-dev-key': key }, status: 303 })
  const cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  assert.ok(cookie.length > 0, 'Local sign-in establishes a separate browser session')
  return cookie
}

const owner = await signIn('owner')
// A fresh restore needs first-run confirmation again. The setup form is idempotent.
await request('/setup', { cookie: owner, form: 'confirm=yes', status: 303 })
const nectar = (cookie, door, body, status) => request(`/api/nectar/${door}`, { cookie, body, status })
const api = async (door, body, status) => (await nectar(owner, door, body, status)).json()
const business = await api('business')
const fields = { ...profile.business, ...(legacy ? { currency: 'USD' } : {}) }
const search = new URLSearchParams({ search: profile.customerMetadata.engagement_category })
const filter = new URLSearchParams({ metadata_key: 'engagement_category', metadata_value: profile.customerMetadata.engagement_category })

if (mode === 'populate') {
  assert.equal(business, null, 'Use an empty disposable workspace')
  await api('business.configure', fields)
  const customer = await api('customer.create', profile.customer)
  await api('metadata.write', { kind: 'customer', record: customer.id, revision: 0, metadata: profile.customerMetadata })
  await api('portal.configure', { ...profile.portal, hosts: [base.origin] })
  await api('access.give', profile.accountant)
  const charge = await api('charge.add', {
    customer: customer.id, amount: '650.00', description: 'Workplace policy review',
    effective_date: '2026-01-15', taxable: true,
  })
  await api('invoice.manual', { customer: customer.id, charges: [charge.charge], service_date: '2026-01-15' })
  console.log('Juniper fixture created')
} else if (mode === 'set-cad') {
  assert.equal(business.legal_name, profile.business.legal_name)
  await api('business.configure', { ...profile.business, revision: business.revision })
  console.log('Juniper workspace default set to CAD')
} else {
  assert.equal(business.legal_name, fields.legal_name)
  assert.equal(business.address, fields.address)
  assert.equal(business.timezone, fields.timezone)
  assert.equal(business.currency, fields.currency)
  assert.equal(business.invoice_prefix, fields.invoice_prefix)
  assert.equal(business.payment_terms_days, fields.payment_terms_days)
  const branding = JSON.parse(business.invoice_branding_json)
  assert.equal(branding.color, fields.invoice_branding.color)
  assert.equal(branding.footer, fields.invoice_branding.footer)
  assert.equal(business.tax_mode, 'undeclared')

  const { data: matches } = await api(`objects/customer?${filter}`)
  assert.equal(matches.length, 1)
  const [customer] = await api(`customers?${search}`)
  assert.equal(customer.id, matches[0].id)
  assert.equal(customer.currency, 'CAD')
  assert.deepEqual(customer.metadata, profile.customerMetadata)
  const [run] = await api('runs')
  const { invoices: [draft] } = await api(`runs/${run.id}`)
  const invoice = await api(`invoices/${draft.id}`)
  assert.equal(invoice.status, 'draft')
  assert.equal(invoice.currency, 'CAD')
  assert.equal(invoice.total_cents, 65000)
  assert.equal(invoice.calculation.inputs.invoiceContent.paymentTermsDays, fields.payment_terms_days)
  assert.equal(invoice.calculation.inputs.invoiceContent.branding.footer, fields.invoice_branding.footer)
  assert.equal((await api('invoice.finalise', { invoice: invoice.id }, 409)).error, 'tax_not_reviewed')

  const portal = await api('portal.session.issue', { customer: customer.id, origin: base.origin, audience: 'hosted' })
  const portalHtml = await (await request(portal.url)).text()
  assert.ok(portalHtml.includes(profile.portal.brand_name))
  const portalTheme = await (await request(`/portal/theme.css${new URL(portal.url).search}`)).text()
  assert.ok(portalTheme.toLowerCase().includes(profile.portal.brand_color.toLowerCase()))
  assert.ok(!portalHtml.includes(profile.customerMetadata.engagement_category))

  if (mode === 'restore-access') {
    const member = (await api('members')).find(person => person.email === profile.accountant.email)
    assert.equal(member.role, 'accountant')
    const access = await (await request('/app/access', { cookie: owner })).text()
    assert.ok(access.includes('Restore sign-in'), 'The owner can see which saved member needs sign-in')
    assert.equal((await api('access.give', { ...profile.accountant, role: 'finance' }, 409)).error, 'restored_member_details_mismatch')
    const restored = await api('access.give', profile.accountant)
    assert.equal(restored.id, member.id)
    assert.equal(restored.role, member.role)
    assert.ok((await (await request('/app/access', { cookie: owner })).text()).includes('Resend invitation'))
    console.log('Restored accountant sign-in with the original member ID and role')
  }

  const accountant = await signIn(profile.accountant.email)
  await api('access.give', profile.accountant, 409)
  const list = await (await request(`/app/customers?${search}`, { cookie: accountant })).text()
  assert.ok(list.includes(profile.customer.name))
  assert.ok(!list.includes('Add a customer'))
  const csv = await (await request(`/app/exports/objects/customer.csv?${filter}`, { cookie: accountant })).text()
  assert.ok(csv.includes(profile.customerMetadata.engagement_category))
  await nectar(accountant, 'business.configure', fields, 403)
  await nectar(accountant, 'customer.create', profile.customer, 403)
  await nectar(accountant, 'metadata.write', { kind: 'customer', record: customer.id, revision: 1, metadata: {} }, 403)
  await nectar(accountant, 'access.give', profile.accountant, 403)
  if (mode === 'end-access') {
    const member = (await api('members')).find(person => person.email === profile.accountant.email)
    await api('access.end', { member: member.id })
    await nectar(accountant, 'customers', undefined, 401)
    console.log('Ended accountant access and verified the prior session is rejected')
  }
  console.log('Juniper settings, CAD draft, portal, customer search and accountant permissions verified')
}
