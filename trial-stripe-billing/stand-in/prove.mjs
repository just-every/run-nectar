// The small case, run through the director: business and tax on both installations, one key,
// one bill in US dollars charged to a saved card, and three nights with the schedule.
const setup = async (which, cookie) => {
  const api = (path, body, status) => which.api(path, cookie, body, status)
  await api('business.configure', { legal_name: 'Fernlight Software Pty Ltd', address: '1 Example Lane\nSydney NSW 2000', timezone: 'Australia/Sydney', currency: 'AUD', address_country: 'AU', address_region: 'NSW', invoice_prefix: 'FN', payment_terms_days: 0 })
  await api('tax.declare', { tax_country: 'AU', tax_mode: 'gst', tax_rate: '10', tax_registration: '51824753556', tax_note: 'GST' })
  const [{ id }] = await api('policies'); await api('policy.decide', { request: id, decision: 'approved', confirm_single: true, tax_reviewed: true })
  return api
}
await setup(rig.trial, await rig.trial.signIn('robin@fernlight.example.com'))
const a = await setup(rig.h, rig.owner)
rig.stripe.keys.set('rk_live_' + 'prove', { name: 'restricted', scopes: Object.fromEntries(['customers', 'products', 'prices', 'coupons', 'meters', 'subscriptions', 'invoices', 'credit_notes', 'charges', 'disputes'].map(n => [n, 'read'])) })
rig.stripe.keys.set('sk_live_' + 'prove', { name: 'nectar' })
await rig.h.setBindings({ STRIPE_BILLING_SECRET: 'sk_live_' + 'prove' })
const c = (await a('customer.create', { external_id: 'X1', name: 'Tulsa Youth Theatre', billing_email: 'accounts@tulsa-youth-theatre.example.com', currency: 'USD', tax_exempt: true, tax_exempt_ref: 'Outside Australia' })).id
const { charge } = await a('charge.add', { customer: c, amount: '9', description: 'One seat', effective_date: '2027-01-18', taxable: false })
const d = await a('invoice.manual', { customer: c, charges: [charge], service_date: '2027-01-18' })
await a('invoice.approve', { invoice: d.id, acknowledge: true }); await a('invoice.finalise', { invoice: d.id })
const who = [...rig.stripe.customers.values()].find(r => r.name === 'Tulsa Youth Theatre')
await a('collection.customers.bind', { customers: [c + ' acct_FlFernlight ' + who.id], confirm: true })
const list = await a('card-charges')
const got = await a('collection.charge', { charges: list.ready.map(r => r.charge), confirm: true })
return { list, got, invoice: (await a('invoices/' + d.id)), ledger: rig.stripe.ledger }
