// The Stripe network edge for signups that save a card and for the charges that
// follow without the buyer. Each key has its own mode, account and objects.
import assert from 'node:assert/strict'

export const keys = { test: 'synthetic-nectar-1', live: 'sk_live_fakeA' }

export function standingEdge() {
  const world = live => ({ live, account: live ? 'acct_live' : 'acct_test', customers: new Map(), sessions: new Map(), setups: new Map(), methods: new Map(), intents: new Map(), charges: new Map() })
  const worlds = { [keys.test]: world(false), [keys.live]: world(true) }, writes = []
  let clock = 0, n = 0, decline = null, down = false, lost = false, losing = false, dropping = false
  const list = rows => Response.json({ object: 'list', has_more: false, data: rows })
  const nested = (form, prefix) => Object.fromEntries([...form].filter(([name]) => name.startsWith(`${prefix}[`)).map(([name, value]) => [name.slice(prefix.length + 1, -1), value]))
  const attempt = (store, intent) => {
    const id = `ch_${++n}`, failed = decline
    decline = null; writes.push([store.live ? 'live' : 'test', intent.amount, failed ?? 'paid'])
    const method = [...store.methods.values()].find(row => row.id === intent.asked)
    store.charges.set(id, { object: 'charge', id, payment_intent: intent.id, customer: intent.customer, payment_method: method.id, metadata: intent.metadata, livemode: store.live, currency: intent.currency, created: clock / 1000, amount: intent.amount, amount_refunded: 0, refunded: false, disputed: false,
      ...(failed ? { status: 'failed', paid: false, captured: false, amount_captured: 0 } : { status: 'succeeded', paid: true, captured: true, amount_captured: intent.amount }) })
    Object.assign(intent, { latest_charge: id }, failed
      ? { status: 'requires_payment_method', payment_method: null, amount_received: 0, last_payment_error: { code: 'card_declined', decline_code: failed, payment_method: { id: method.id } } }
      : { status: 'succeeded', payment_method: method.id, amount_received: intent.amount, last_payment_error: null })
    return failed ? Response.json({ error: { type: 'card_error', payment_intent: intent } }, { status: 402 }) : Response.json(intent)
  }
  const write = async (store, path, request) => {
    const form = new URLSearchParams(await request.text()), [, kind, id, verb] = path.split('/')
    assert.ok(request.headers.get('idempotency-key'), `${path} is sent once`)
    if (path === '/customers') {
      const row = { object: 'customer', id: `cus_${++n}`, livemode: store.live, name: form.get('name'), email: form.get('email'), metadata: nested(form, 'metadata'), invoice_settings: { default_payment_method: null } }
      store.customers.set(row.id, row); return Response.json(row)
    }
    if (kind === 'customers') {
      const customer = store.customers.get(id); customer.invoice_settings.default_payment_method = form.get('invoice_settings[default_payment_method]')
      return Response.json(customer)
    }
    if (path === '/checkout/sessions') {
      assert.equal(form.get('mode'), 'setup')
      const base = { customer: form.get('customer'), livemode: store.live, metadata: nested(form, 'metadata') }, k = ++n
      store.methods.set(`pm_${k}`, { object: 'payment_method', id: `pm_${k}`, type: 'card', livemode: store.live, customer: base.customer, card: { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2035 } })
      store.setups.set(`seti_${k}`, { object: 'setup_intent', id: `seti_${k}`, ...base, status: 'succeeded', payment_method_types: ['card'], payment_method: `pm_${k}` })
      const row = { object: 'checkout.session', id: `cs_${k}`, ...base, mode: 'setup', status: 'open', payment_method_types: ['card'], setup_intent: `seti_${k}`, url: `https://checkout.stripe.com/c/pay/cs_${k}` }
      store.sessions.set(row.id, row); return Response.json(row)
    }
    if (path === '/payment_intents') {
      assert.deepEqual([form.get('off_session'), form.get('confirm')], ['true', 'true'])
      const row = { object: 'payment_intent', id: `pi_${++n}`, created: clock / 1000, livemode: store.live, currency: form.get('currency'), customer: form.get('customer'), asked: form.get('payment_method'), amount: Number(form.get('amount')), metadata: nested(form, 'metadata') }
      store.intents.set(row.id, row); return attempt(store, row)
    }
    if (kind === 'payment_intents' && verb === 'confirm') return attempt(store, Object.assign(store.intents.get(id), { asked: form.get('payment_method') }))
    assert.fail(`Unexpected Stripe write ${path}`)
  }
  const fetch = async request => {
    const url = new URL(request.url), store = worlds[request.headers.get('authorization')?.slice(7)], path = url.pathname.slice(3)
    if (url.hostname !== 'api.stripe.com') return new Response(null, { status: 599 })
    assert.ok(store, 'Only the two saved keys reach Stripe')
    if (down) return Response.json({ error: { type: 'api_error' } }, { status: 503 })
    if (lost && path.startsWith('/payment_intents')) {
      if (request.method === 'POST') await write(store, path, request)
      return Response.json({ error: { type: 'api_error' } }, { status: 503 })
    }
    if (request.method === 'POST' && dropping && path.startsWith('/payment_intents')) { dropping = false; return Response.json({ error: { type: 'api_error' } }, { status: 503 }) }
    if (request.method === 'POST' && losing&& path.startsWith('/payment_intents')) {
      losing = false; lost = true; await write(store, path, request)
      return Response.json({ error: { type: 'api_error' } }, { status: 503 })
    }
    if (request.method === 'POST') return write(store, path, request)
    if (path === '/account') return Response.json({ object: 'account', id: store.account, business_profile: { name: 'Cedar Software' }, charges_enabled: true, payouts_enabled: true })
    if (path === '/balance') return Response.json({ object: 'balance', livemode: store.live, available: [], pending: [] })
    if (path === '/payment_intents/search') return Response.json({ object: 'search_result', has_more: false, data: [...store.intents.values()] })
    const query = name => row => row[name] === url.searchParams.get(name)
    // The whole book with each default card, or one address.
    if (path === '/customers') return list(url.searchParams.has('email') ? [...store.customers.values()].filter(query('email'))
      : [...store.customers.values()].map(row => ({ ...row, invoice_settings: { default_payment_method: store.methods.get(row.invoice_settings.default_payment_method) ?? null } })))
    if (path === '/checkout/sessions') return list([...store.sessions.values()].filter(query('customer')))
    if (path === '/payment_methods') return list([...store.methods.values()].filter(query('customer')))
    if (path === '/payment_intents') return list([...store.intents.values()].filter(query('customer')))
    if (path === '/charges') return list([...store.charges.values()].filter(query('payment_intent')))
    const [, kind] = path.split('/'), rows = { customers: store.customers, checkout: store.sessions, setup_intents: store.setups, payment_methods: store.methods, payment_intents: store.intents, charges: store.charges }[kind]
    const row = rows?.get(path.split('/').at(-1))
    return row ? Response.json(row) : Response.json({ error: { type: 'invalid_request_error', message: `No such ${kind}` } }, { status: 404 })
  }
  return { fetch, writes, worlds, setTime: at => { clock = at }, declineNext: code => { decline = code }, setDown: value => { down = value },
    /** Stripe takes the money, and no answer about it arrives. */
    setLost: value => { lost = value },
    /** The same from the next charge on: what is read before it is still answered. */
    loseNext: () => { losing = true },
    /** The next charge never reaches Stripe, and nothing says so. */
    dropNext: () => { dropping = true },
    /** The buyer saves the card on Stripe's page. */
    save: url => { const id = new URL(url).pathname.split('/').at(-1); for (const store of Object.values(worlds)) if (store.sessions.has(id)) store.sessions.get(id).status = 'complete' } }
}
