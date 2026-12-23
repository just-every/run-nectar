// A quick look at what the import says about this book, on a store that is thrown away.
import { writeFileSync } from 'node:fs'
import { build } from './chargebee.mjs'
const repo = process.env.REPO ?? '/root/run-nectar'
process.chdir(repo)
const { harness, file } = await import(`${repo}/tests/nectar/harness.mjs`)
export async function company(at = '2027-01-04T08:00:00Z', options = {}) {
  const h = await harness({ localTime: at, ...options })
  await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Owner' } })
  const owner = await h.signIn(h.vars.OWNER_EMAIL), api = (path, body, status) => h.api(path, owner, body, status)
  await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
  await api('business.configure', { legal_name: 'Kestrel Lane Learning Ltd', address: '4 Kestrel Lane\nGalway', address_country: 'IE', address_region: '', timezone: 'Europe/Dublin', currency: 'EUR', invoice_prefix: 'INV', payment_terms_days: 30, invoice_branding: { remitTo: 'IBAN TEST' } })
  await h.submit('tax.declare', owner, { tax_country: 'IE', tax_mode: 'vat', tax_rate: '23', tax_registration: 'IE3344556FH', tax_reverse_charge: 'yes', tax_note: 'Synthetic' }, '/app/settings')
  const [{ id: request }] = await api('policies')
  await h.submit('policy.decide', owner, { request, decision: 'approved', confirm_single: 'yes', tax_reviewed: 'yes' }, '/app/settings')
  return { h, owner, api }
}
export function upload(s = build(), site = 'kestrel-lane') {
  const names = { customers: 'customer', item_prices: 'item_price', subscriptions: 'subscription', invoices: 'invoice', coupons: 'coupon' }
  const lists = Object.fromEntries(Object.entries(names).map(([name, kind]) => [name, { list: s[kind].map(row => ({ [kind]: row })) }]))
  const manifest = { source: 'chargebee', site, files: Object.fromEntries(Object.entries(lists).map(([name, one]) => [name, { count: one.list.length, has_more: false }])) }
  return { source: 'chargebee', ...Object.fromEntries(Object.entries({ manifest, ...lists }).map(([name, value]) => [name, file(`${name}.json`, JSON.stringify(value), 'application/json')])) }
}
if (process.argv[1].endsWith('probe.mjs')) {
  const { h, api } = await company()
  try {
    const files = upload(), preview = await api('import.preview', files)
    writeFileSync('/root/stage/probe-preview.json', JSON.stringify(preview, null, 1))
    console.log(JSON.stringify(preview.create), preview.rejected.length, 'rejected', preview.attention.length, 'attention')
    const applied = await api('import.apply', { ...files, fingerprint: preview.fingerprint })
    console.log('applied', JSON.stringify(applied).slice(0, 400))
    const customers = await api('customers'), subs = await api('subscriptions')
    writeFileSync('/root/stage/probe-after.json', JSON.stringify({ applied, customers, subs, jobs: await api('imports', undefined).catch(error => error.message) }, null, 1))
    console.log(JSON.stringify(customers[0]), JSON.stringify(subs[0]))
  } finally { await h.close() }
}
