// A customer whose card was refused, lost or expired puts in a new one alone, with real cards, and the next bill is
// charged to it. Only the Stripe network edge is faked.
import assert from 'node:assert/strict'
import { totp } from './mfa.mjs'
import { keys, standingEdge } from './standing-edge.mjs'

const first = Date.parse('2026-10-01T17:00:00Z')
let edge
export const harnessOptions = () => { edge = standingEdge(); return { stripeFetch: edge.fetch, stripeSecret: keys.live, localTime: new Date(first).toISOString() } }

export async function newCardFlow(h, owner) {
  const own = (path, body, code) => h.api(path, owner, body, code), store = edge.worlds[keys.live]
  edge.setTime(first); await h.advanceClock(new Date(first).toISOString())
  const factor = await own('mfa.totp.start', {})
  await own('mfa.totp.confirm', { factor: factor.factor, code: totp(factor.secret, first) })
  await own('portal.configure', { hosts: [h.origin], parents: [] })
  await own('payment_link.live.enable', { account_ref: 'acct_live', confirm: true })
  const product = (await own('product.create', { code: 'pro', name: 'Pro plan' })).id, price = (await own('price.create', { product, kind: 'flat', unit_amount: '49', taxable: false })).id
  const terms = { price: [price], quantity: ['1'], months: 1, auto_renew: true, notice_days: 7, uplift_percent: '0', confirm: true }
  const signup = async (link, email, extra = {}) => {
    const shown = await (await h.raw(`/pay-links/${link}`, { headers: { accept: 'application/json' } })).json()
    const response = await h.raw(`/pay-links/${link}/start`, { body: { name: 'Buyer', billing_email: email, address: '10 Synthetic Lane', language: 'en', offer_hash: shown.offerHash, attempt_token: shown.attemptToken, confirm: true, ...extra } })
    const started = await response.json(); assert.equal(response.status, 201, JSON.stringify(started))
    edge.save(started.url)
    const done = await h.raw(`/pay-links/attempts/${started.id}/finish`, { cookie: response.headers.getSetCookie().map(value => value.split(';')[0]).join('; '), body: { confirm: true } }), result = await done.json()
    assert.equal(done.status, 200, JSON.stringify(result)); return result
  }

  // A finance person who was invited approves a link. A buyer signs up through it, and the card and the subscription are both there.
  const plain = await own('payment_link.create', { name: 'Plain signup', ...terms, confirm_single: true })
  await own('access.give', { email: 'finance@example.test', name: 'Finance', role: 'finance' })
  const finance = await h.signIn('finance@example.test', { requested: true }), second = await h.api('mfa.totp.start', finance, {})
  await h.api('mfa.totp.confirm', finance, { factor: second.factor, code: totp(second.secret, first) })
  const shared = await own('payment_link.create', { name: 'Two people', ...terms }), row = async () => (await own('payment-links')).find(link => link.id === shared.id)
  await h.api('payment_link.approve', finance, { link: shared.id, basis_hash: (await row()).basis, decision: 'approved', confirm: true })
  await own('payment_link.activate', { link: shared.id, revision: (await row()).revision, confirm: true })
  const approved = await signup(shared.id, 'two@example.test')
  assert.deepEqual([approved.status, approved.mode, !!approved.subscription], ['complete', 'live', true])

  // Customers billed by hand, who never used a signup link. Each has a real card that the bank refuses for good.
  const byHand = async (name, currency = 'USD') => {
    const method = `pm_${name}`, ref = `cus_${name}`
    store.methods.set(method, { object: 'payment_method', id: method, type: 'card', livemode: true, customer: ref, card: { brand: 'visa', last4: '1111', exp_month: 12, exp_year: 2030 } })
    store.customers.set(ref, { object: 'customer', id: ref, livemode: true, name, email: `${name}@example.test`, metadata: {}, invoice_settings: { default_payment_method: method } })
    const customer = (await own('customer.create', { external_id: name, name, billing_email: `${name}@example.test`, currency })).id
    const { id: binding } = await own('collection.customer.bind', { customer, account_ref: 'acct_live', stripe_customer_ref: ref, confirm: true })
    return { customer, ref, binding }
  }
  const bill = async customer => {
    const { charge } = await own('charge.add', { customer, amount: '100', description: 'Work', effective_date: '2026-10-01', taxable: false }), { id } = await own('invoice.manual', { customer, charges: [charge], service_date: '2026-10-01' })
    await own('invoice.approve', { invoice: id, acknowledge: true }); await own('invoice.finalise', { invoice: id, issue_date: '2026-10-01' }); return id
  }
  const charge = async (invoice, code) => { if (code) edge.declineNext(code); return own('collection.confirm', (await own('collection.prepare', { invoice })).instructions.confirm) }
  const portal = async customer => `/portal/payment-methods?session=${encodeURIComponent((await own('portal.session.issue', { customer, origin: h.origin, audience: 'hosted' })).token)}`
  const read = async at => { const response = await h.raw(at), text = await response.text(); assert.equal(response.status, 200, text); return text }
  const value = (html, name) => html.match(new RegExp(`name="${name}" value="([^"]+)"`))?.[1]
  const send = async (at, path, body, status = 200) => { const response = await h.raw(at.replace('/payment-methods?', `/payment-methods/${path}?`), { body }), result = await response.json(); assert.equal(response.status, status, JSON.stringify(result)); return result }
  /** The new card is entered on Stripe. The page then shows the button that puts it in use. */
  const enter = async at => {
    const html = await read(at), form = html.slice(html.indexOf('/replace?'))
    const started = await send(at, 'replace', { binding: value(form, 'binding'), consent_hash: value(form, 'consent_hash'), confirm: true, ...(form.includes('name="automatic_charges"') ? { automatic_charges: true } : {}) })
    edge.save(started.url); return { ...started, card: started.url.split('/').at(-1).replace('cs_', 'pm_') }
  }
  const inUse = ref => store.customers.get(ref).invoice_settings.default_payment_method, owed = async invoice => (await own(`invoices/${invoice}`)).balanceCents
  const charged = () => [...store.charges.values()].at(-1).payment_method

  const hand = await byHand('hand'), refused = await bill(hand.customer), lost = await charge(refused, 'stolen_card'), at = await portal(hand.customer)
  assert.equal(lost.status, 'declined')
  assert.ok(!(await read(at)).includes('name="pay"'), 'The refused card itself is not offered again')
  const entered = await enter(at), ticked = value(await read(at), 'pay')
  assert.match(await read(at), /Also charge invoice [\w-]+, USD 100\.00, to my new card now, once\./)
  let writes = edge.writes.length
  // The page is sent twice at one moment while the owner tries the bill as well. It is charged once, to the new card.
  const body = { setup: entered.id, pay: [ticked] }, rival = () => h.raw('/api/nectar/collection.recovery.prepare', { cookie: owner, body: { request: lost.id } })
  await Promise.all([send(at, 'replaced', body), h.raw(at.replace('?', '/replaced?'), { body }), rival()])
  const twice = await send(at, 'replaced', body)
  assert.deepEqual([twice.status, twice.bills.map(row => row.status)], ['complete', ['paid']])
  assert.deepEqual([edge.writes.slice(writes), charged(), inUse(hand.ref), await owed(refused)], [[['live', 10000, 'paid']], entered.card, entered.card, 0])
  assert.match(await read(at), /data-bill="paid"/)
  // The next bill goes to the new card too.
  const next = await bill(hand.customer); await charge(next)
  assert.deepEqual([charged(), await owed(next)], [entered.card, 0])

  // A bill in another currency is paid with the new card in the same way.
  const abroad = await byHand('abroad', 'AUD'), dollars = await bill(abroad.customer), away = await portal(abroad.customer)
  await charge(dollars, 'lost_card')
  const local = await enter(away), offered = await read(away)
  const due = await own(`invoices/${dollars}`)
  assert.ok(value(offered, 'pay') && offered.includes(due.number) && offered.includes(`${due.currency} ${(due.balanceCents / 100).toFixed(2)}`))
  assert.deepEqual((await send(away, 'replaced', { setup: local.id, pay: [value(offered, 'pay')] })).bills.map(row => row.status), ['paid'])
  assert.deepEqual([charged(), await owed(dollars)], [local.card, 0])

  // Without the tick only the card changes. The bill can be paid later from the same page, and an old page pays nothing.
  // Stripe takes the money, no answer comes, and nobody can charge again. The owner's check settles it.
  const slow = await byHand('slow'), open = await bill(slow.customer), first1 = await charge(open, 'lost_card'), there = await portal(slow.customer), put = await enter(there)
  writes = edge.writes.length
  assert.equal((await send(there, 'replaced', { setup: put.id })).bills, undefined)
  assert.deepEqual([edge.writes.length, await owed(open)], [writes, 10000])
  const shown = await read(there), payment = { binding: value(shown, 'binding'), card: value(shown, 'card'), pay: [value(shown, 'pay')] }
  assert.equal((await send(there, 'pay', { ...payment, pay: [`${first1.id}.${'0'.repeat(64)}`] })).bills[0].error, 'native_recovery_basis_changed')
  assert.equal((await send(await portal(hand.customer), 'pay', payment, 404)).error, 'native_customer_binding_required', 'A customer pays only their own')
  edge.loseNext()
  assert.equal((await send(there, 'pay', payment)).bills[0].status, 'checking')
  assert.equal((await send(there, 'pay', payment)).bills[0].status, 'checking')
  assert.match(await read(there), /Do not pay it again/)
  assert.deepEqual([edge.writes.length, await owed(open)], [writes + 1, 10000])
  edge.setLost(false)
  assert.equal((await own('collection.reconcile', { request: first1.id })).status, 'collected')
  assert.deepEqual([edge.writes.length, await owed(open), charged()], [writes + 1, 0, put.card])
  assert.match(await read(there), /data-bill="paid"/)
  const trail = (await own('audit')).find(row => row.action === 'collection.recovery.claim' && row.subject === first1.id)
  assert.equal(trail.actor, `customer:portal:${slow.customer}`)

  // The customer's yes and the owner's second yes on the same new card, at one moment: one charge, and the customer reads how it stands.
  const shared2 = async name => {
    const who = await byHand(name), invoice = await bill(who.customer), first = await charge(invoice, 'stolen_card'), page = await portal(who.customer), card = await enter(page)
    await send(page, 'replaced', { setup: card.id }); const html = await read(page)
    const { instructions } = await own('collection.recovery.prepare', { request: first.id, new_card: true })
    return { invoice, first, page, card, pay: { binding: value(html, 'binding'), card: value(html, 'card'), pay: [value(html, 'pay')] }, confirm: () => h.raw('/api/nectar/collection.recovery.confirm', { cookie: owner, body: instructions.reconfirm }) }
  }
  for (const [turn, name] of ['pair-a', 'pair-b'].entries()) {
    const pair = await shared2(name), sides = [() => send(pair.page, 'pay', pair.pay), pair.confirm]
    writes = edge.writes.length
    const answers = await Promise.all((turn ? sides.reverse() : sides).map(side => side())), told = answers[turn].bills[0]
    assert.ok(['paid', 'checking'].includes(told.status), JSON.stringify(told))
    assert.deepEqual([edge.writes.length, charged(), await owed(pair.invoice)], [writes + 1, pair.card.card, 0])
    assert.match(await read(pair.page), /data-bill="paid"/)
  }
  // The owner's yes never reaches Stripe. Nobody charges again before the check. At once the check cannot know, for the yes may still
  // be on its way. Ten minutes on it finds the first refusal, not an open question for good.
  const none = await shared2('never'); writes = edge.writes.length; edge.dropNext()
  assert.equal((await (await none.confirm()).json()).status, 'uncertain')
  assert.equal((await send(none.page, 'pay', none.pay)).bills[0].status, 'checking')
  assert.match(await read(none.page), /Do not pay it again/)
  assert.equal((await own('collection.reconcile', { request: none.first.id })).status, 'uncertain')
  const settled = first + 10 * 60000
  edge.setTime(settled); await h.advanceClock(new Date(settled).toISOString())
  assert.equal((await own('collection.reconcile', { request: none.first.id })).status, 'declined')
  assert.equal((await send(none.page, 'pay', none.pay)).bills[0].status, 'refused')
  assert.deepEqual([edge.writes.length, await owed(none.invoice)], [writes, 10000])

  // The bank refuses the new card as well: that was the one other try.
  const twiceNo = await byHand('twice'), again = await bill(twiceNo.customer), no = await charge(again, 'insufficient_funds'), where = await portal(twiceNo.customer), other = await enter(where)
  edge.declineNext('insufficient_funds'); writes = edge.writes.length
  const answer = { setup: other.id, pay: [value(await read(where), 'pay')] }
  assert.equal((await send(where, 'replaced', answer)).bills[0].status, 'refused')
  assert.equal((await send(where, 'replaced', answer)).bills[0].status, 'refused')
  assert.equal((await rivalOf(h, owner, no.id)).status, 409)
  assert.deepEqual([edge.writes.length, await owed(again)], [writes + 1, 10000])

  // The box about later charges was left empty at signup. The customer agrees here, in the same words, and the card can be charged.
  const empty = await signup(plain.id, 'empty@example.test'), mine = await portal(empty.customer), asked = await read(mine)
  const ref = (await h.database.prepare('SELECT stripe_customer_ref FROM nc_stripe_customer_bindings WHERE customer_id=?').bind(empty.customer).first()).stripe_customer_ref
  assert.equal(inUse(ref), null)
  assert.match(asked, /the business may charge it for my later invoices; a person there confirms each charge/)
  // A second subscription: the page names both, and so does the evidence.
  await own('subscription.create', { customer: empty.customer, price: [price], start_date: '2026-11-01', anchor_day: 1 })
  const agree = { binding: value(asked, 'binding'), consent_hash: value(asked, 'consent_hash'), confirm: true }
  assert.equal((await send(mine, 'agree', agree, 409)).error, 'hosted_setup_consent_changed')
  const both = await read(mine)
  assert.match(both, /Pro plan, from October 1, 2026: a person at the business confirms each charge\./); assert.match(both, /Pro plan, from November 1, 2026/)
  agree.consent_hash = value(both, 'consent_hash')
  assert.equal((await send(mine, 'agree', { ...agree, confirm: false }, 400)).error, 'hosted_setup_confirmation_required')
  const agreed = await send(mine, 'agree', agree)
  assert.deepEqual(await send(mine, 'agree', agree), agreed, 'Sent twice, agreed once')
  const kept = await h.database.prepare('SELECT consent_json,accepted_at,default_choice FROM nc_hosted_setup_history WHERE id=?').bind(agreed.id).first(), consent = JSON.parse(kept.consent_json)
  assert.deepEqual([consent.covers.length, kept.default_choice, kept.accepted_at > 0], [2, 1, true])
  assert.match(await read(mine), /Your saved card is now in use for later invoices\./)
  const later = await bill(empty.customer); await charge(later)
  assert.deepEqual([charged(), await owed(later)], [inUse(ref), 0])

  // An agent prepares a link to the card page. It opens after a person's yes, for this customer and this page only, and it ends.
  const bearer = { bearer: (await own('credential.issue', { name: 'Agent', scopes: ['prepare'] })).key }
  const wanted = await byHand('link'), ask = () => h.api('proposal.create', bearer, { kind: 'amendment', title: 'New card', payload: { card_link: true, customer: 'link' } })
  const proposal = await ask(); assert.equal((await ask()).id, proposal.id, 'Asked twice, it waits once')
  assert.equal((await h.api(`proposals/${proposal.id}`, bearer)).cardLink, undefined)
  await h.api('proposal.decide', bearer, { proposal: proposal.id, decision: 'approved' }, 403)
  await own('proposal.decide', { proposal: proposal.id, decision: 'approved' })
  const { cardLink } = await h.api(`proposals/${proposal.id}`, bearer), address = new URL(cardLink.address), token = address.searchParams.get('token')
  assert.equal(cardLink.status, 'open')
  await own('access.give', { email: 'reader@example.test', name: 'Reader', role: 'accountant' })
  assert.equal((await h.api(`proposals/${proposal.id}`, await h.signIn('reader@example.test', { requested: true }))).cardLink.address, null, 'Who only reads cannot open the page')
  assert.match(await h.page(`/app/proposals/${proposal.id}`, owner), /End this link now/)
  const door = await read(address.pathname + address.search)
  assert.match(door, /sent you this page to put in a new card/); assert.ok(!door.includes('link@example.test'))
  const opened = async (proof, status = 303) => { const response = await h.raw('/portal/card', { form: new URLSearchParams({ token: proof }), headers: { origin: h.origin }, redirect: 'manual' }); assert.equal(response.status, status); return response.headers.get('location') }
  const only = await opened(token), page = await read(only)
  assert.match(page, /Save a card/)
  for (const gone of ['href="/portal?', 'automatic?', 'hand@example.test']) assert.ok(!page.includes(gone), gone)
  for (const path of ['/portal', '/portal/data', '/portal/privacy', '/portal/payment-methods/actions', '/portal/changes', '/portal/usage-alerts']) assert.equal((await h.raw(path + only.slice(only.indexOf('?')))).status, 401, path)
  const byLink = await enter(only); await send(only, 'replaced', { setup: byLink.id })
  assert.equal(inUse(wanted.ref), byLink.card)
  await opened(token, 401)
  assert.deepEqual(((state) => [state.status, state.address])((await h.api(`proposals/${proposal.id}`, bearer)).cardLink), ['ended', null])
  // Had they moved in from Stripe, whoever approves reads that the old subscription there could be charged to the new card.
  await h.database.prepare("UPDATE nc_customers SET origin='import',provider_ref='cus_link' WHERE id=?").bind(wanted.customer).run()
  const spare = await ask(); assert.notEqual(spare.id, proposal.id); assert.equal(proposal.impact.cardLink.warning, undefined)
  assert.match(spare.impact.cardLink.warning, /still running or an invoice still open there/); assert.match(await h.page(`/app/proposals/${spare.id}`, owner), /Stop those in Stripe before you send the link/)
  // Where owners need a second factor, the yes asks for it again, as a portal session does.
  const late = first + 20 * 60_000; await own('mfa.policy', { scope: 'roles', roles: ['owner'] }); edge.setTime(late); await h.advanceClock(new Date(late).toISOString())
  assert.equal((await own('proposal.decide', { proposal: spare.id, decision: 'approved' }, 403)).error, 'mfa_step_up_required')
  await own('mfa.verify', { code: totp(factor.secret, late) })
  const { cardLink: fresh } = await own('proposal.decide', { proposal: spare.id, decision: 'approved' }), held = await opened(new URL(fresh.address).searchParams.get('token'))
  await h.api('card_link.end', bearer, { proposal: spare.id }, 403)
  assert.equal((await own('card_link.end', { proposal: spare.id })).status, 'ended')
  assert.equal((await h.raw(held)).status, 401, 'Pages it opened end with it')

  // The agent reads whose card needs a new one and who put one in. The refused old cards are gone from it; the refused new one is there.
  const soon = await byHand('soon'); Object.assign(store.methods.get('pm_soon').card, { exp_month: 11, exp_year: 2026 })
  const small = await bill(soon.customer); await charge(small)
  const list = await h.api('card-attention', bearer), found = customer => list.attention.find(row => row.customer === customer)
  assert.deepEqual([found(hand.customer), found(slow.customer), found(empty.customer)], [undefined, undefined, undefined])
  assert.deepEqual([found(twiceNo.customer).reasons, found(twiceNo.customer).declineCode, found(soon.customer).reasons, found(soon.customer).declinedAt], [['declined'], 'insufficient_funds', ['expires_soon'], null])
  const changes = customer => list.changed.filter(row => row.customer === customer).map(row => [row.change, row.by])
  assert.deepEqual([changes(hand.customer), changes(empty.customer), changes(soon.customer)], [[['new_card', 'customer']], [['agreed', 'customer']], []])

  // Erasing one customer takes their link and card words, and leaves the same words of another customer's bank and link alone.
  const quit = await byHand('quit'), stay = await byHand('stay'), linked = async name => (await own('proposal.create', { kind: 'amendment', title: 'New card', payload: { card_link: true, customer: name } })).id
  for (const who of [quit, stay]) { edge.declineNext('stolen_card'); await charge(await bill(who.customer)) }
  const theirs = new URL((await own('proposal.decide', { proposal: await linked('quit'), decision: 'approved' })).cardLink.address).searchParams.get('token'), waits = await linked('stay')
  const forget = (await own('erasure.request', { customer: quit.customer })).id, sent = h.mails.findLast(mail => [mail.to].flat().includes('quit@example.test'))
  assert.equal((await h.raw(new URL(`${sent.text ?? ''} ${sent.html ?? ''}`.match(/https?:\/\/[^\s"<]+\/erase\/[a-f0-9]{64}/)[0]).pathname, { form: new URLSearchParams({ confirm: 'yes' }) })).status, 200)
  await own('erasure.approve', { request: forget, confirm: true }); await opened(theirs, 401)
  assert.equal((await own('proposal.decide', { proposal: waits, decision: 'approved' })).status, 'approved')
  assert.deepEqual((await own('card-attention')).attention.filter(row => ['quit', 'stay'].includes(row.externalId)).map(row => [row.externalId, row.declineCode]), [['stay', 'stolen_card']])

  // A card saved in the old way, with test keys, stays what it was: nothing real is offered for it.
  const old = await byHand('old'), saved = JSON.stringify({ methodRef: 'pm_old', kind: 'card', brand: 'visa', last4: '1111', expMonth: 12, expYear: 2030 }), before = await h.database.prepare('SELECT revision FROM nc_stripe_customer_bindings WHERE id=?').bind(old.binding).first()
  await h.database.prepare("INSERT INTO nc_hosted_setups(id,customer_id,binding_id,binding_revision,method,status,livemode,method_json,created_by,created_at,completed_at,account_ref,customer_ref,default_choice) VALUES('old-test',?,?,?,'card','complete',0,?,'owner@example.test',1,1,'acct_live',?,1)").bind(old.customer, old.binding, before.revision, saved, old.ref).run()
  const untouched = await read(await portal(old.customer))
  assert.ok(!untouched.includes('data-saved-card')); assert.ok(!untouched.includes('/replace?'))
  assert.equal((await send(await portal(old.customer), 'replace', { binding: old.binding, consent_hash: 'x', confirm: true }, 409)).error, 'payment_link_test_mode_required')
}
const rivalOf = (h, owner, request) => h.raw('/api/nectar/collection.recovery.prepare', { cookie: owner, body: { request } })
