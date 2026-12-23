// The company's own Stripe account at the network edge: the cards Chargebee charged through it, in the shapes the
// repository's own stand-in uses (tests/nectar/native-collection.mjs). Nothing here reaches a real Stripe.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { contracts } from './truth.mjs'

export const STRIPE_KEY = ['rk', 'live', 'invented_kestrel'].join('_'), ACCOUNT = 'acct_kestrellane'
const ref = key => key.replace(/-/g, '')
export function stripeAccount(path, clock) {
  const s = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { customers: {}, intents: [], charges: [], calls: 0, sessions: [] }
  if (!existsSync(path)) for (const row of contracts) if (row.card) s.customers[`cus_${ref(row.customer)}`] = { name: row.name, method: `pm_${ref(row.customer)}`, last4: String(1000 + row.key.length * 37), expired: row.key === 'juniper-falls' }
  const save = () => writeFileSync(path, JSON.stringify(s)), seconds = () => Math.floor(Date.parse(clock()) / 1000)
  const method = (id, one) => ({ object: 'payment_method', id: one.method, customer: id, type: 'card', livemode: true, card: { brand: 'visa', last4: one.last4, exp_month: one.expired ? 11 : 8, exp_year: one.expired ? 2026 : 2029 } })
  const customer = (id, one, expand) => ({ object: 'customer', id, name: one.name, livemode: true, invoice_settings: { default_payment_method: one.method ? expand ? method(id, one) : one.method : null } })
  const list = data => ({ object: 'list', has_more: false, data })
  async function answer(request) {
    const url = new URL(request.url), at = url.pathname.replace('/v1', ''), post = request.method === 'POST', no = () => Response.json({ error: { type: 'invalid_request_error', code: 'resource_missing', message: 'No such object' } }, { status: 404 })
    if (request.headers.get('authorization') !== `Bearer ${STRIPE_KEY}`) return Response.json({ error: { type: 'invalid_request_error', message: 'Invalid API Key provided' } }, { status: 401 })
    const form = post ? new URLSearchParams(await request.text()) : null
    if (at === '/account') return Response.json({ object: 'account', id: ACCOUNT, charges_enabled: true, default_currency: 'eur', country: 'IE' })
    if (!post && at === '/customers') { const all = Object.entries(s.customers), from = all.findIndex(([id]) => id === url.searchParams.get('starting_after')) + 1, limit = Number(url.searchParams.get('limit') ?? 10); return Response.json({ object: 'list', has_more: from + limit < all.length, data: all.slice(from, from + limit).map(([id, one]) => customer(id, one, true)) }) }
    const [, kind, id, action] = at.split('/')
    if (!post && kind === 'customers') return s.customers[id] ? Response.json(customer(id, s.customers[id], false)) : no()
    if (!post && kind === 'payment_methods') { const found = Object.entries(s.customers).find(([, one]) => one.method === id); return found ? Response.json(method(...found)) : no() }
    if (post && at === '/payment_intents') {
      const who = form.get('customer'), one = s.customers[who], key = request.headers.get('idempotency-key'), before = s.intents.find(row => row.key === key)
      if (before) return Response.json(before.value)
      if (!one || one.method !== form.get('payment_method')) return no()
      const n = s.intents.length + 1, amount = Number(form.get('amount')), currency = form.get('currency'), metadata = Object.fromEntries([...form].filter(([name]) => name.startsWith('metadata[')).map(([name, value]) => [name.slice(9, -1), value]))
      const intent = { object: 'payment_intent', id: `pi_kestrel_${n}`, created: seconds(), status: 'succeeded', customer: who, payment_method: one.method, currency, amount, amount_received: amount, livemode: true, latest_charge: `ch_kestrel_${n}`, metadata }
      s.intents.push({ key, value: intent })
      if (one.expired) { Object.assign(intent, { status: 'requires_payment_method', payment_method: null, amount_received: 0, latest_charge: null, last_payment_error: { code: 'expired_card', payment_method: { id: one.method } } }); return Response.json({ error: { type: 'card_error', code: 'expired_card', payment_intent: intent } }, { status: 402 }) }
      s.charges.push({ object: 'charge', id: intent.latest_charge, status: 'succeeded', paid: true, captured: true, customer: who, payment_method: one.method, payment_intent: intent.id, currency, amount, amount_captured: amount, amount_refunded: 0, refunded: false, disputed: false, created: intent.created, livemode: true })
      return Response.json(intent)
    }
    if (at === '/payment_intents/search') { const query = url.searchParams.get('query'); return Response.json({ object: 'search_result', has_more: false, data: s.intents.filter(row => Object.values(row.value.metadata).some(value => query.includes(value))).map(row => row.value) }) }
    if (!post && at === '/payment_intents') return Response.json(list(s.intents.filter(row => row.value.customer === url.searchParams.get('customer')).map(row => row.value)))
    if (!post && kind === 'payment_intents' && !action) { const found = s.intents.find(row => row.value.id === id); return found ? Response.json(found.value) : no() }
    if (!post && at === '/charges') return Response.json(list(s.charges.filter(row => row.payment_intent === url.searchParams.get('payment_intent'))))
    if (!post && kind === 'charges') { const found = s.charges.find(row => row.id === id); return found ? Response.json(found) : no() }
    s.unknown = [...s.unknown ?? [], `${request.method} ${at}`]
    return no()
  }
  return { state: s, async fetch(request) { s.calls++; const response = await answer(request); save(); return response } }
}
