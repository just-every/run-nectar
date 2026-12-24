// PAY-003: a buyer authorizes automatic charges at signup, and the minute job
// charges each issued invoice once. Only the Stripe network edge is faked.
import assert from 'node:assert/strict'
import { saidStopElsewhere } from './business-relay.mjs'
import { file } from './harness.mjs'
import { totp } from './mfa.mjs'
import { keys, standingEdge } from './standing-edge.mjs'
import { ordersReceiver } from './webhook-orders.mjs'

const DAY = 86400000, first = Date.parse('2026-10-01T17:00:00Z')
let edge, orders
export const harnessOptions = () => { edge = standingEdge(); orders = ordersReceiver(); return { stripeFetch: edge.fetch, webhookFetch: orders.fetch, stripeSecret: keys.test, localTime: new Date(first).toISOString() } }

export async function standingCollectionFlow(h, owner) {
  let instant = first, verified = 0, secret
  const own = (path, body, code) => h.api(path, owner, body, code)
  const move = async at => { instant = at; edge.setTime(at); await h.advanceClock(new Date(at).toISOString()) }
  const fresh = async () => { if (instant - verified > 10 * 60000) { await own('mfa.verify', { code: totp(secret, instant) }); verified = instant } }
  const minute = async () => {
    await move(instant + 60000)
    assert.equal((await h.raw(`/cdn-cgi/local/scheduled?time=${instant}&cron=${encodeURIComponent('* * * * *')}`)).status, 200)
  }
  const useKey = value => h.setBindings({ STRIPE_BILLING_SECRET: value })
  await move(first)
  const factor = await own('mfa.totp.start', {}); secret = factor.secret
  await own('mfa.totp.confirm', { factor: factor.factor, code: totp(secret, first) }); verified = first
  // The owner turns customer sign-in on and off from the page; another approved address and the brand stay.
  await own('portal.configure', { hosts: ['https://billing.example.test'], parents: [], brand_name: 'Cedar' })
  const press = async label => {
    const page = await h.page('/app/settings', owner), form = page.match(/<form[^>]*portal\.configure[\s\S]*?<\/form>/g).find(row => row.includes(`>${label}</button>`)), fields = {}
    for (const [, name, value] of form.matchAll(/name="([^"]*)" value="([^"]*)"/g)) (fields[name] ??= []).push(value)
    assert.equal((await h.submit('portal.configure', owner, fields)).searchParams.has('error'), false)
    return h.page('/app/settings', owner)
  }
  assert.match(await press('Turn on the customer portal'), /Turn off the customer portal/)
  assert.match(await press('Turn off the customer portal'), /nobody can replace a card/)
  await press('Turn on the customer portal')
  assert.deepEqual(await h.database.prepare('SELECT hosts_json,brand_name FROM nc_portal_policy').first(), { hosts_json: JSON.stringify(['https://billing.example.test', h.origin]), brand_name: 'Cedar' })
  const bearer = { bearer: (await own('credential.issue', { name: 'Offer agent', scopes: ['prepare'] })).key }
  const plan = { payment_link: true, months: 1, auto_renew: true, notice_days: 7, uplift_percent: '0' }
  const propose = (payload, code) => h.api('proposal.create', bearer, { kind: 'amendment', title: 'Offer', payload: { ...plan, ...payload } }, code)
  const approve = async proposal => { await fresh(); return (await own('proposal.decide', { proposal, decision: 'approved', confirm_single: true })).link }

  // The choice is stated exactly, belongs to a subscription, and is read by whoever approves it.
  const product = { code: 'pro', name: 'Pro', kind: 'flat', unit_amount: '49.00', taxable: false }
  assert.equal((await propose({ name: 'Pro', new_product: product, automatic_charges: 'yes' }, 400)).error, 'invalid_automatic_charges')
  assert.equal((await h.api('proposal.create', bearer, { kind: 'amendment', title: 'Seat', payload: { payment_link: true, name: 'Seat', kind: 'one_time', amount: '50', description: 'Seat', taxable: false, automatic_charges: true } }, 400)).error, 'unexpected_input')
  const offer = await propose({ name: 'Pro signup', new_product: product, automatic_charges: true })
  assert.deepEqual([offer.impact.offer.terms.debitAuthority, offer.impact.offer.terms.retry], [true, { maxAttempts: 8, windowDays: 14 }])
  assert.match(offer.impact.offer.approval, /charged to the card the buyer saves at signup, without another confirmation/)
  const review = await h.page(`/app/proposals/${offer.id}`, owner)
  assert.match(review, /without another confirmation by you or the buyer/); assert.match(review, /at most 8 attempts/); assert.match(review, /The buyer can stop it/)
  const link = await approve(offer.id), price = (await own('catalog')).prices[0].id
  await fresh()
  assert.equal((await own('payment_link.create', { name: 'Once', kind: 'one_time', amount: '50', description: 'Seat', confirm: true, automatic_charges: true }, 400)).error, 'payment_link_one_time_terms_invalid')
  const plain = await own('payment_link.create', { name: 'Plain signup', price: [price], quantity: ['1'], months: 1, auto_renew: true, notice_days: 7, uplift_percent: '0', confirm: true, confirm_single: true })
  const links = await own('payment-links')
  assert.deepEqual(['debitAuthority', 'retry'].map(key => links.find(row => row.id === plain.id).terms[key]), [false, undefined], 'A link without the choice keeps its terms')
  assert.match(await h.page('/app/payment-links', owner), /name="automatic_charges"/)

  // The buyer reads the exact words, in each language, beside a box of its own that is required.
  for (const [language, words] of [['en', 'I authorize Cedar Software Inc to charge the card I save now for each invoice'], ['es-US', 'Autorizo a Cedar Software Inc a cobrar en la tarjeta que guardo ahora cada factura']]) {
    const page = await h.page(`/pay-links/${link}?language=${language}`)
    assert.ok(page.includes(words)); assert.match(page, /name="automatic_charges" required/)
    assert.ok(!page.includes('make_default') && !page.includes('paymentLink.'))
  }
  assert.doesNotMatch(await h.page(`/pay-links/${link}`), /no automatic charge|requires separate authorization/)
  assert.match(await h.page(`/pay-links/${plain.id}`), /allow no automatic charge/)
  const signup = async (id, email, extra = { automatic_charges: true }, code = 201) => {
    const shown = await (await h.raw(`/pay-links/${id}${extra.quantity ? `?quantity=${extra.quantity}` : ''}`, { headers: { accept: 'application/json' } })).json()
    const response = await h.raw(`/pay-links/${id}/start`, { body: { name: 'Buyer', billing_email: email, address: '10 Synthetic Lane', language: 'en', offer_hash: shown.offerHash, attempt_token: shown.attemptToken, confirm: true, ...extra } })
    const started = await response.json(); assert.equal(response.status, code, JSON.stringify(started))
    if (code !== 201) return started
    edge.save(started.url)
    const cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
    const post = async (operation, status = 200) => {
      const done = await h.raw(`/pay-links/attempts/${started.id}/${operation}`, { cookie, body: { confirm: true } }), result = await done.json()
      assert.equal(done.status, status, JSON.stringify(result)); return result
    }
    return { ...await post('finish'), words: shown.automaticCharges, post, page: async () => (await h.raw(`/pay-links/attempts/${started.id}`, { cookie })).text() }
  }
  assert.equal((await signup(link, 'silent@example.test', {}, 400)).error, 'payment_link_charges_authorization_required')
  assert.equal((await signup(plain.id, 'silent@example.test', { automatic_charges: true }, 400)).error, 'payment_link_charges_not_offered')
  const ada = await signup(link, 'ada@example.test'), bo = await signup(link, 'bo@example.test'), cy = await signup(link, 'cy@example.test')
  const dee = await signup(plain.id, 'dee@example.test', { make_default: true })
  assert.deepEqual([ada, dee].map(row => [row.debitAuthority, row.defaultChoice]), [[true, true], [false, true]])
  const consent = JSON.parse((await h.database.prepare('SELECT consent_json FROM nc_payment_link_attempts WHERE id=?').bind(ada.id).first()).consent_json)
  assert.equal(consent.charges.text, ada.words, 'The consent record holds the words the buyer saw')
  assert.match(await ada.page(), /Each invoice of this subscription is charged/)
  // The buyer can stop it on the signup's own page too, while that is open.
  const fay = await signup(link, 'fay@example.test')
  assert.equal((await fay.post('stop-charges')).status, 'stopped'); assert.match(await fay.page(), /Automatic charges are stopped/)
  assert.equal((await dee.post('stop-charges', 404)).error, 'standing_charge_not_found')
  const seats = { kind: 'seat', taxable: false, billing_timing: 'advance' }, team = { trial_days: 14, seats_min: 1, seats_max: 10, automatic_charges: true }
  const monthly = await approve((await propose({ ...team, name: 'Team monthly', new_product: { ...seats, code: 'team', name: 'Team', unit_amount: '8.00' } })).id)
  const yearly = await approve((await propose({ ...team, name: 'Team yearly', months: 12, notice_days: 30, new_price: { ...seats, product: 'team', unit_amount: '84.00', interval: 'year' } })).id)
  const join = (id, email, quantity) => signup(id, email, { automatic_charges: true, quantity })
  const stays = await join(monthly, 'stays@example.test', 3), leaves = await join(monthly, 'leaves@example.test', 2), year = await join(yearly, 'year@example.test', 2)
  const cancel = new URL((await leaves.post('cancellation')).cancelUrl).pathname
  assert.match(await (await h.raw(cancel, { form: new URLSearchParams({ confirm: 'cancel' }) })).text(), /You will not be billed/)
  assert.deepEqual(edge.writes, [], 'Signing up charges nothing')
  assert.match((await h.api(`customers/${ada.customer}/saved-card`, bearer)).next, /by itself/)
  assert.match(await h.page(`/app/subscriptions/${ada.subscription}`, owner), /data-automatic-charges="active"/)

  // The owner issues the month's invoices and does nothing else.
  const bill = async issued => {
    await move(issued); await fresh()
    const run = await own('billrun.prepare', { period: new Date(issued).toISOString().slice(0, 7) }), rows = {}
    for (const { id } of (await own(`runs/${run.id}`)).invoices) {
      const invoice = await own(`invoices/${id}`)
      await own('invoice.approve', { invoice: id, acknowledge: true })
      await own('invoice.finalise', { invoice: id, issue_date: new Date(issued).toISOString().slice(0, 10) })
      rows[invoice.customer_id] = id
    }
    return rows
  }
  const balance = async id => (await own(`invoices/${id}`)).balanceCents
  const collections = async id => (await h.database.prepare('SELECT status,error_code,amount_cents FROM nc_automatic_collections WHERE invoice_id=?').bind(id).all()).results
  // After a free trial the first whole period is charged for the seats the buyer chose, by the month or by the year.
  // A buyer who cancelled inside the trial is never charged.
  const trial = await bill(Date.parse('2026-10-16T17:00:00Z'))
  await minute(); await minute()
  assert.deepEqual(edge.writes.splice(0).map(row => row.slice(1)).sort((a, b) => a[0] - b[0]), [[2400, 'paid'], [16800, 'paid']])
  assert.deepEqual([Object.keys(trial).length, trial[leaves.customer], await balance(trial[stays.customer]), await balance(trial[year.customer])], [2, undefined, 0, 0])
  assert.equal((await own(`invoices/${trial[year.customer]}`)).period_end, '2027-10-15')
  // The provider does not answer in the first minute. The charge waits; it is neither lost nor doubled.
  // Every bill is due at once, so the owner's list of saved cards meets the job. By hand: Ada, Bo and Cy agreed to automatic
  // charges, so the job has their bills. Fay stopped hers, so neither takes it. Dee allowed only charges a person confirms: the list.
  await own('business.configure', { ...await own('business'), payment_terms_days: 0 })
  const listed = async () => { const { asOf, ready, automatic } = await own('card-charges'); return [ready.filter(row => row.due <= asOf).map(row => row.customerId), automatic] }
  const october = await bill(Date.parse('2026-11-01T17:00:00Z'))
  assert.equal(Object.keys(october).length, 5)
  assert.deepEqual(await listed(), [[dee.customer], 4])
  assert.match(await h.page('/app/card-charges', owner), /4 more due bills belong to automatic charges/)
  edge.setDown(true); await minute(); edge.setDown(false)
  assert.deepEqual(await listed(), [[dee.customer], 4], 'A minute without an answer hands nothing over')
  assert.deepEqual([edge.writes, await collections(october[ada.customer])], [[], []])
  // A job that comes a day late still charges each invoice, once.
  await move(instant + DAY); await minute(); await minute()
  const owed = 4900
  assert.deepEqual(edge.writes, Array(3).fill(['test', owed, 'paid']))
  for (const buyer of [ada, bo, cy]) assert.equal(await balance(october[buyer.customer]), 0)
  assert.deepEqual([await balance(october[dee.customer]), await collections(october[dee.customer])], [owed, []], 'A chosen default without the authorization is never charged by itself')
  const story = (await own('audit')).filter(row => row.action === 'standing.collection.prepare')
  assert.equal(story.length, 5)

  // A declined card is tried again within the approved limits. A stop ends that, and every later charge.
  const portal = async customer => `/portal/payment-methods?session=${encodeURIComponent((await own('portal.session.issue', { customer, origin: h.origin, audience: 'hosted' })).token)}`
  const november = Date.parse('2026-12-01T17:00:00Z')
  await move(november); await fresh()
  // Closing the link stops new signups, not the customers who already signed up.
  await own('payment_link.deactivate', { link, revision: (await own('payment-links')).find(row => row.id === link).revision })
  const before = edge.writes.length
  // Ada and Bo tell another tool of the company to stop. That takes back neither the notice of a declined card below nor
  // their yes to automatic charges: one of them is charged by it again further on.
  await saidStopElsewhere(h, 'ada@example.test', 'bo@example.test')
  await own('standing.collection.withdraw', { subscription: cy.subscription }, 400)
  await h.api('standing.collection.withdraw', bearer, { subscription: cy.subscription, confirm: true }, 403)
  assert.equal((await own('standing.collection.withdraw', { subscription: cy.subscription, confirm: true })).status, 'stopped')
  assert.match(await h.page(`/app/subscriptions/${cy.subscription}`, owner), /Stopped by the owner/)
  const next = await bill(november), reviewed = []
  // The owner has both bills open for a charge by hand when the job takes them. The late confirmation charges neither.
  for (const buyer of [ada, bo]) reviewed.push(await own('collection.prepare', { invoice: next[buyer.customer] }))
  const byHand = () => own('collection.charge', { charges: reviewed.map(row => `${row.invoice_id}.${owed}.${row.payment_method_ref}`), confirm: true })
  edge.declineNext('insufficient_funds'); await minute(); await minute()
  await fresh()
  const late = (await byHand()).results
  assert.deepEqual(late.map(row => row.status), ['refused', 'refused'])
  assert.ok(late.some(row => row.reason === 'automatic_collection_managed'), 'The bill that waits for its retry is still the job\'s')
  assert.deepEqual(await listed(), [[dee.customer, dee.customer], 4], 'Fay twice, Cy, and the declined bill that is tried again')
  assert.deepEqual(edge.writes.slice(before).map(row => row[2]).sort(), ['insufficient_funds', 'paid'])
  assert.deepEqual(await collections(next[cy.customer]), [], 'A stopped authorization charges nothing')
  const [declined, paid] = await balance(next[ada.customer]) ? [ada, bo] : [bo, ada]
  assert.equal(await balance(next[paid.customer]), 0)
  await move(instant + 3 * DAY + 60000); edge.declineNext('insufficient_funds'); await minute(); await minute()
  assert.equal(edge.writes.length, before + 3, 'One retry after three days')
  // Without a person the customer hears of it, once for the invoice.
  const told = h.mails.filter(mail => /^Your card was declined/.test(mail.subject))
  assert.deepEqual(told.map(mail => [mail.to].flat()), [[declined === ada ? 'ada@example.test' : 'bo@example.test']])
  for (const said of ['Cedar Software Inc could not charge USD 49.00', 'tried again on December 4, 2026', `sign in at ${h.origin}/portal `]) assert.ok(told[0].text.includes(said), told[0].text)
  const page = await portal(declined.customer), shown = await (await h.raw(page)).text()
  assert.match(shown, /data-automatic-charges="active"/); assert.ok(shown.includes('Stop automatic charges'))
  const stop = page.replace('/payment-methods?', '/payment-methods/automatic?')
  assert.equal((await h.raw(stop, { body: { subscription: paid.subscription, confirm: true } })).status, 404, 'A customer stops only their own')
  assert.equal((await h.raw(stop, { body: { subscription: declined.subscription, confirm: true } })).status, 200)
  assert.match(await (await h.raw(page)).text(), /data-automatic-charges="stopped"/)
  await move(instant + 4 * DAY); await minute()
  assert.equal(edge.writes.length, before + 3, 'A stop cancels the scheduled retry')
  assert.equal(await balance(next[declined.customer]), owed)
  assert.equal((await collections(next[declined.customer]))[0].status, 'revoked')
  const stopped = await portal(paid.customer)
  assert.match(await (await h.raw(stopped)).text(), /data-automatic-charges="active"/)

  // Another card is not the card the buyer authorized. The refusal is on record, once, and nothing is charged.
  const store = edge.worlds[keys.test], own1 = store.customers.get((await h.database.prepare('SELECT stripe_customer_ref FROM nc_stripe_customer_bindings WHERE customer_id=?').bind(paid.customer).first()).stripe_customer_ref)
  store.methods.set('pm_other', { ...store.methods.get(own1.invoice_settings.default_payment_method), id: 'pm_other' }); own1.invoice_settings.default_payment_method = 'pm_other'
  const december = await bill(Date.parse('2027-01-02T17:00:00Z')); let quiet = edge.writes.length
  await minute(); await minute()
  assert.deepEqual(await collections(december[paid.customer]), [{ status: 'invalidated', error_code: 'standing_charge_card_changed', amount_cents: owed }])
  assert.equal((await own('audit')).filter(row => row.action === 'standing.collection.refuse').length, 1)
  assert.equal(edge.writes.length, quiet)

  // The customer replaces the card alone, in the portal, and automatic charges go on with the new one.
  const chargedCard = world => [...world.charges.values()].at(-1).payment_method
  const replace = async (buyer, { charges = true, back = true, saved = true } = {}) => {
    const at = await portal(buyer.customer), form = await (await h.raw(at)).text(), value = name => form.match(new RegExp(`name="${name}" value="([^"]+)"`))[1]
    assert.equal(form.includes('name="automatic_charges" required'), charges)
    const fields = { binding: value('binding'), consent_hash: value('consent_hash'), confirm: true, ...(charges ? { automatic_charges: true } : {}) }, send = (body, path = at.replace('?', '/replace?')) => h.raw(path, { body })
    if (charges) assert.equal((await (await send({ ...fields, automatic_charges: false })).json()).error, 'payment_link_charges_authorization_required')
    const response = await send(fields), started = await response.json()
    assert.equal(response.status, 200, JSON.stringify(started))
    if (!saved) return { id: started.id, at }
    edge.save(started.url)
    // Back from Stripe only the return cookie is there. The page shows the new card's button and changes nothing by itself.
    const cookie = back ? response.headers.getSetCookie().map(row => row.split(';')[0]).join('; ') : undefined, path = back ? '/portal/payment-methods' : at
    assert.ok((await (await h.raw(path, { cookie })).text()).includes('Use the new card'))
    const done = await h.raw(back ? `${path}/replaced` : at.replace('?', '/replaced?'), { cookie, ...(back ? { form: new URLSearchParams({ setup: started.id }), headers: { origin: h.origin } } : { body: { setup: started.id } }) }), text = await done.text()
    assert.equal(done.status, 200, text)
    if (back) assert.match(text, charges ? /Automatic charges continue with it/ : /Your new card is saved/)
    return { id: started.id, at, card: started.url.split('/').at(-1).replace('cs_', 'pm_') }
  }
  const left = await replace(paid, { saved: false }), early = await h.raw(left.at.replace('?', '/replaced?'), { body: { setup: left.id } })
  assert.deepEqual([early.status, (await early.json()).error, own1.invoice_settings.default_payment_method], [409, 'hosted_setup_pending', 'pm_other'], 'Nothing changes before the card is entered')
  const fresh1 = await replace(paid)
  assert.equal(own1.invoice_settings.default_payment_method, fresh1.card)
  assert.equal((await h.raw((await portal(declined.customer)).replace('?', '/replaced?'), { body: { setup: fresh1.id } })).status, 404, 'A customer finishes only their own')
  await minute(); await minute()
  assert.deepEqual(edge.writes.slice(quiet), [['test', owed, 'paid']], 'The invoice refused for its card is charged once, to the new card')
  assert.deepEqual([await balance(december[paid.customer]), chargedCard(store)], [0, fresh1.card])
  assert.match(await h.page(`/app/subscriptions/${paid.subscription}`, owner), /put in place of the earlier one/)
  assert.match((await h.api(`customers/${paid.customer}/saved-card`, bearer)).next, /by itself/)
  // Who stopped automatic charges can replace the card too, and nothing starts again.
  await replace(declined, { charges: false, back: false }); await minute()
  quiet += 1; assert.equal(edge.writes.length, quiet)

  // Real cards: the same journey under a live key, with the owner's live switch on.
  await useKey(keys.live); await fresh()
  await own('payment_link.live.enable', { account_ref: 'acct_live', confirm: true })
  await orders.connect(own)
  const live = await propose({ name: 'Live signup', prices: [{ price }], automatic_charges: true })
  assert.equal(live.impact.offer.mode, 'live')
  const eve = await signup(await approve(live.id), 'eve@example.test')
  assert.equal(eve.mode, 'live')
  const january = await bill(Date.parse('2027-02-02T17:00:00Z'))
  // With live links off nothing is charged. Turning them on again charges the waiting invoice once.
  await own('payment_link.live.disable', { confirm: true }); await minute()
  assert.deepEqual([edge.writes.length, await collections(january[eve.customer])], [quiet, []])
  assert.match(await h.page(`/app/subscriptions/${eve.subscription}`, owner), /data-automatic-charges="paused"/)
  await fresh(); await own('payment_link.live.enable', { account_ref: 'acct_live', confirm: true })
  await minute(); await minute()
  assert.equal(edge.writes.length, quiet + 1); assert.equal(edge.writes.at(-1)[0], 'live')
  assert.equal(await balance(january[eve.customer]), 0)
  assert.deepEqual((await h.api('changes?since=0', bearer)).data.filter(row => row.invoice === january[eve.customer]).map(row => row.mode).filter(mode => mode !== 'live'), [])

  // A live card the bank refuses for good is replaced by the customer. The invoice is tried on the new card, once
  // and then within the same limits, and the next month needs nobody.
  const march = await bill(Date.parse('2027-03-02T17:00:00Z')), real = edge.worlds[keys.live]
  edge.declineNext('stolen_card'); await minute(); await minute()
  const retry = async id => (await own(`invoices/${id}`)).retry_status
  assert.deepEqual([edge.writes.slice(quiet + 1), await retry(march[eve.customer])], [[['live', owed, 'stolen_card']], 'requires_new_method'])
  const second = await replace(eve)
  edge.declineNext('insufficient_funds'); await minute(); await minute()
  assert.deepEqual([edge.writes.slice(quiet + 2), chargedCard(real), await retry(march[eve.customer])], [[['live', owed, 'insufficient_funds']], second.card, 'scheduled'])
  await move(instant + 3 * DAY + 60000); await minute(); await minute()
  assert.deepEqual([edge.writes.slice(quiet + 3), chargedCard(real), await balance(march[eve.customer])], [[['live', owed, 'paid']], second.card, 0])
  const april = await bill(Date.parse('2027-04-02T17:00:00Z')); await minute(); await minute()
  assert.deepEqual([edge.writes.slice(quiet + 4), chargedCard(real), await balance(april[eve.customer])], [[['live', owed, 'paid']], second.card, 0])
  // Money an automatic charge took can go back to that card, also after a declined first try.
  for (const month of [march, april]) {
    const { stripe } = await own('invoice.refund.preview', { invoice: month[eve.customer], amount: '49.00', destination: 'original' })
    assert.deepEqual(stripe, { checked: true, refundedCents: 0, disputed: false, refundableCents: owed })
  }

  // Stripe took the money and its answer was lost. A transfer for the same invoice is typed in meanwhile. Both are in the
  // books once Stripe answers, and next month nothing is charged while the company holds what was paid twice.
  const may = await bill(Date.parse('2027-05-02T17:00:00Z'))
  edge.setLost(true); await minute(); await fresh()
  assert.equal((await collections(may[eve.customer]))[0].status, 'uncertain')
  const { payment } = await own('payment.record', { customer: eve.customer, amount: '49.00', received_on: '2027-05-02', method: 'bank_transfer', reference: 'WIRE 77' })
  await own('payment.allocate', { payment, invoice: may[eve.customer], amount: '49.00' })
  edge.setLost(false); await minute(); await minute()
  const paidIn = (await h.database.prepare('SELECT method,amount_cents FROM nc_payments WHERE customer_id=? ORDER BY received_on DESC,method DESC LIMIT 2').bind(eve.customer).all()).results
  assert.deepEqual([(await collections(may[eve.customer]))[0], await balance(may[eve.customer]), paidIn.map(row => row.amount_cents)], [{ status: 'collected', error_code: null, amount_cents: owed }, 0, [owed, owed]])
  const june = await bill(Date.parse('2027-06-02T17:00:00Z')), last = edge.writes.length
  await minute(); await minute()
  assert.deepEqual([edge.writes.length, await collections(june[eve.customer]), await balance(june[eve.customer])], [last, [], owed])
  // Kept apart from June's bill, that money no longer hides it, but the charge of the whole bill still waits for the owner.
  const held = (await own(`invoices/${june[eve.customer]}`)).heldMoney.basis
  await fresh(); await own('balance.keep_apart', { invoice: june[eve.customer], held }); await minute(); await minute()
  const waits = (await own(`invoices/${june[eve.customer]}`)).automaticCharge
  assert.deepEqual([edge.writes.length, waits.paused, waits.amountCents, (await own('card-charges')).paused.map(row => row.invoice)], [last, true, owed, [june[eve.customer]]])
  assert.ok((await h.page(`/app/invoices/${june[eve.customer]}`, owner)).includes('action="/app/do/automatic.charge.release"'))
  // That money stays apart until a person decides again with what they read now.
  await fresh(); assert.equal((await own('balance.apply', { invoice: june[eve.customer] }, 409)).error, 'held_money_kept_apart')
  assert.deepEqual([edge.writes.length, await balance(june[eve.customer])], [last, owed])
  await own('balance.apply', { invoice: june[eve.customer], held: (await own(`invoices/${june[eve.customer]}`)).heldMoney.basis }); await minute()
  assert.deepEqual([edge.writes.length, await balance(june[eve.customer])], [last, 0])
  // The other way round: the owner charges the bill by hand first, and the job leaves it alone.
  const july = await bill(Date.parse('2027-07-02T17:00:00Z')), hand = await own('collection.prepare', { invoice: july[eve.customer] })
  assert.equal((await own('collection.confirm', hand.instructions.confirm)).status, 'collected')
  await minute(); await minute()
  assert.deepEqual([edge.writes.slice(last), await collections(july[eve.customer]), await balance(july[eve.customer])], [[['live', owed, 'paid']], [], 0])
  const door = async () => (await h.api(`customers/${eve.customer}/saved-card`, bearer)).next
  assert.match(await door(), /by itself, so do not ask/)

  // An advertising tool counts each charge once, whoever made it. Gus allowed only charges a person confirms, so the list
  // of saved cards takes his bill. By hand, for Eve: January, March on its retry, April, May by card and by transfer, July
  // by hand and August. June took no money, a refused card is no order, and the months on test cards never were.
  await fresh()
  const byList = await own('payment_link.create', { name: 'Live, by hand', price: [price], quantity: ['1'], months: 1, auto_renew: true, notice_days: 7, uplift_percent: '0', confirm: true, confirm_single: true })
  const gus = await signup(byList.id, 'gus@example.test', { make_default: true }), august = await bill(Date.parse('2027-08-02T17:00:00Z')), before8 = edge.writes.length
  await minute()
  const { charge } = (await own('card-charges')).ready.find(row => row.invoice === august[gus.customer])
  for (const status of ['collected', 'refused']) assert.deepEqual((await own('collection.charge', { charges: [charge], confirm: true })).results.map(row => row.status), [status])
  await minute(); await minute()
  assert.deepEqual([edge.writes.slice(before8), await balance(august[eve.customer]), await balance(august[gus.customer])], [Array(2).fill(['live', owed, 'paid']), 0, 0])
  assert.deepEqual(await orders.table(h), [...Array(7).fill('eve@example.test: paid USD 4900'), 'gus@example.test: paid USD 4900'])
  await own('payment_link.live.disable', { confirm: true })
  assert.match(await door(), /charges nothing by itself now/)

  // The company's Stripe lists hold these customers and charges too. Brought in, they are the customers Nectar has.
  const list = rows => ({ object: 'list', has_more: false, data: rows }), day = instant / 1000 - 3600
  const files = { customers: list([...real.customers.values()].map(row => ({ ...row, created: day, address: null }))), products: list([]), prices: list([]), subscriptions: list([]), invoices: list([]), payments: list([...real.charges.values()]) }
  const manifest = { source: 'stripe', captured_at: new Date(day * 1000).toISOString(), files: Object.fromEntries(Object.entries(files).map(([name, { data }]) => [name, { count: data.length, has_more: false }])) }
  const preview = await own('import.preview', Object.fromEntries(Object.entries({ ...files, manifest }).map(([name, value]) => [name, file(`${name}.json`, JSON.stringify(value), 'application/json')])))
  assert.deepEqual([preview.create.customer, preview.create.history, preview.rejected], [0, 0, []])
}
