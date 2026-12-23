// One small case with a known answer: does the moved clock bill on the New Zealand day, does mail land, does the bank answer?
const C = process.env.CONTROL_PORT ?? 7099
const w = (door, body = {}) => fetch(`http://127.0.0.1:${C}/${door}`, { method: 'POST', body: JSON.stringify(body) }).then(r => r.json())
const { origin } = await w('origin'), RUTH = 'ruth@kowhaibooks.example.com'
await fetch(`${origin}/auth/magic-link`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ email: RUTH, returnTo: '/app' }) })
const inbox = await w('mail', { boxes: [RUTH] }), mail = await w('read', { boxes: [RUTH], id: inbox.at(-1).id })
const token = new URL(mail.text.match(/https?:\/\/\S*token=[^\s)]+/)[0]).searchParams.get('token')
const signed = await fetch(`${origin}/auth/confirm`, { method: 'POST', redirect: 'manual', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ token }) })
const cookie = signed.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
const api = async (path, body) => { const r = await fetch(`${origin}/api/nectar/${path}`, { method: body ? 'POST' : 'GET', headers: { origin, cookie, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }); const j = await r.json().catch(() => null); if (!r.ok) throw Error(`${path} ${r.status} ${JSON.stringify(j)}`); return j }
await fetch(`${origin}/setup`, { method: 'POST', redirect: 'manual', headers: { origin, cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: 'confirm=yes' })
await api('business.configure', { legal_name: 'Kōwhai Ledger Office Ltd', address: '1 Trafalgar St, Nelson', address_country: 'NZ', timezone: 'Pacific/Auckland', currency: 'NZD', invoice_prefix: 'KLO', payment_terms_days: 14, invoice_remit_to: '12-3456-0000000-00' })
const tax = await api('tax.declare', { tax_country: 'NZ', tax_mode: 'gst', tax_rate: '15', tax_registration: '123-456-789', tax_note: 'proof' })
await api('policy.decide', { request: tax.request, decision: 'approved', confirm_single: true })
await api('tax.review', { revision: (await api('business')).revision })
const product = (await api('product.create', { code: 'books', name: 'Bookkeeping' })).id
const price = async (n, timing) => (await api('price.create', { product: (await api('product.create', { code: `p${n}${timing}`, name: 'Bookkeeping' })).id, kind: 'flat', unit_amount: n, taxable: true, billing_timing: timing })).id
const make = async (id, name, email, n, timing, start, anchor) => { const customer = (await api('customer.create', { external_id: id, name, billing_email: email, currency: 'NZD' })).id; return api('subscription.create', { customer, start_date: start, anchor_day: Number((anchor ?? start).slice(8)) > 28 ? 28 : Number(start.slice(8)), ...(anchor ? { billing_anchor_date: anchor } : {}), price: [await price(n, timing)] }) }
await make('C001', 'Aroha Plumbing Ltd', 'accounts@arohaplumbing.example.com', '420', 'advance', '2027-02-01')
await make('C013', 'Māhina Café Ltd', 'kiaora@mahinacafe.example.com', '265', 'advance', '2027-02-01')
await make('C026', 'Yacht Basin Repairs Ltd', 'dock@yachtbasin.example.com', '425', 'arrears', '2027-01-01')
await w('advance', { day: '2027-01-31', time: '23:50' })
const run = async period => { const r = await api('billrun.prepare', { period }), view = await api(`runs/${r.id}`); return [period, view.invoices.map(i => [i.name ?? i.customer_name, i.period_start, i.period_end, i.total_cents])] }
console.log('ten to midnight, 31 January', JSON.stringify([await run('2027-01'), await run('2027-02')]))
await w('advance', { day: '2027-02-01', time: '00:10' })
console.log('ten past midnight, 1 February', JSON.stringify([await run('2027-01'), await run('2027-02')]))
await w('stop')
