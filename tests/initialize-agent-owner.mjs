/** Gives disposable verification a company with two issued invoices, for the bank-statement tools. */
export default async function ({ request, origin, claim, displayName, returnTo }) {
  const response = await request(origin + claim.path, { method: 'POST', redirect: 'manual', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: claim.token, displayName, returnTo }) })
  const cookie = response.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
  if (response.status !== 303 || !cookie) return response
  async function api(path, body) {
    const answer = await request(`${origin}/api/nectar/${path}`, { method: body ? 'POST' : 'GET', headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
    const result = await answer.json()
    if (!answer.ok) throw Error(`Native company fixture preparation failed: ${path} ${result.error}`)
    return result
  }
  await api('business.configure', { legal_name: 'Synthetic Studio', address: '1 Test Lane', address_country: 'US', address_region: 'CA', timezone: 'UTC', currency: 'USD', invoice_prefix: 'INV', payment_terms_days: 14 })
  const { request: declared } = await api('tax.declare', { tax_jurisdiction: 'CA', tax_mode: 'no_tax', tax_note: 'Synthetic verification company' })
  await api('policy.decide', { request: declared, decision: 'approved', confirm_single: true })
  await api('tax.review', { revision: (await api('business')).revision })
  const { id: customer } = await api('customer.create', { external_id: 'harbor-dental', name: 'Harbor Dental', billing_email: 'harbor@example.test', currency: 'USD' })
  const day = new Date().toISOString().slice(0, 10)
  for (const description of ['Brand design', 'Signage']) {
    const { charge } = await api('charge.add', { customer, amount: '100.00', description, taxable: false, effective_date: day })
    const { id } = await api('invoice.manual', { customer, charges: [charge], service_date: day })
    await api('invoice.approve', { invoice: id, acknowledge: true })
    await api('invoice.finalise', { invoice: id, issue_date: day })
  }
  return response
}
