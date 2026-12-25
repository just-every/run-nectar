// A company with many card customers links them and charges a day's bills with
// one yes each. Stripe is a fake at the network edge; everything else is real.
import assert from 'node:assert/strict'
import { edge } from './native-collection.mjs'

const PEOPLE = 60, account = 'synthetic-nectar-native-account-1', stripeOf = n => `synthetic-nectar-book-customer-${n}`
const escape = text => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;')

export async function cardChargesFlow(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  for (let n = 1; n <= PEOPLE; n++) edge.customers.set(stripeOf(n), { account: 1, method: `synthetic-nectar-book-card-${n}` })
  const people = [], bills = [], began = edge.calls.length, taken = edge.intents.size
  for (let n = 1; n <= PEOPLE; n++) people.push((await api('customer.create', { external_id: `card-${n}`, name: `Card customer ${n}`, billing_email: `card-${n}@example.test` })).id)
  for (const customer of people) {
    const { charge } = await api('charge.add', { customer, amount: '29', description: 'Team plan', effective_date: '2026-10-20', taxable: false })
    const draft = await api('invoice.manual', { customer, charges: [charge], service_date: '2026-10-20' })
    await api('invoice.approve', { invoice: draft.id, acknowledge: true }); await api('invoice.finalise', { invoice: draft.id })
    bills.push(draft.id)
  }
  // Nobody is linked: every bill says so, and none can be charged.
  const mine = async () => { const { ready, without } = await api('card-charges'), own = row => bills.includes(row.invoice); return { ready: ready.filter(own), without: without.filter(own) } }, before = await mine()
  assert.deepEqual([before.ready.length, before.without.length, new Set(before.without.map(row => row.why))], [0, PEOPLE, new Set(['not_linked'])])

  // One yes links the whole list; it goes on where a request stops, and a wrong row holds back no other.
  const list = people.map((id, index) => `${id} ${account} ${stripeOf(index + 1)}`), wrong = `${people[0]} ${account} synthetic-nectar-nobody`
  await api('collection.customers.bind', { customers: list }, 400)
  let answer = await api('collection.customers.bind', { customers: [wrong, ...list], confirm: true }), linked = answer.linked
  assert.deepEqual(answer.refused, [{ customer: people[0], reason: 'native_collection_provider_unavailable' }])
  for (let goes = 0; answer.next; goes++) { assert.ok(goes < 5); assert.equal(answer.next.action, 'collection.customers.bind'); answer = await api(answer.next.action, answer.next.body); linked += answer.linked }
  assert.equal(linked, PEOPLE)
  assert.equal(edge.calls.slice(began).filter(call => call.method === 'POST').length, 0, 'Linking charges nothing')

  // The page lists what each card would pay. One card has gone, one bill waits, the rest go together.
  edge.customers.get(stripeOf(3)).method = null
  const { ready, without } = await mine()
  assert.deepEqual([ready.length, without.map(row => [row.invoice, row.why])], [PEOPLE - 1, [[bills[2], 'no_card']]])
  assert.ok(ready.every(row => row.amountCents === 2900 && row.card.last4 === '4242'))
  const page = await h.page('/app/card-charges', owner)
  for (const row of ready) assert.ok(page.includes(`value="${escape(row.charge)}"`))
  assert.ok(page.includes('Stripe holds no default card for them.'))
  const waits = ready.find(row => row.invoice === bills[4]), charges = ready.filter(row => row !== waits).map(row => row.charge)
  // Another amount or card than the one that was read is refused, and nothing is charged for it.
  const stale = await api('collection.charge', { charges: [waits.charge.replace('.2900.', '.2800.')], confirm: true })
  assert.deepEqual([stale.collected, stale.results], [0, [{ invoice: bills[4], status: 'refused', reason: 'native_collection_confirmation_changed' }]])
  const { key } = await api('credential.issue', { name: 'Preparing agent', scopes: ['prepare'] })
  await h.api('collection.charge', { bearer: key }, { charges, confirm: true }, 403)
  assert.equal(edge.intents.size, taken)

  edge.refuseNext('card_declined', 'insufficient_funds')
  const results = []
  let given = charges, goes = 0
  for (let body = { charges, confirm: true }; body;) {
    const part = await api('collection.charge', body)
    results.push(...part.results); given = part.next?.body.charges ?? []; body = part.next?.body; assert.ok(++goes < 10)
    assert.equal(results.length + given.length, charges.length)
  }
  assert.ok(goes > 1, 'The list is longer than one request may work')
  const count = status => results.filter(row => row.status === status).length
  assert.deepEqual([count('collected'), count('declined')], [charges.length - 1, 1])
  // Sent again, the same list charges nobody twice.
  const again = await api('collection.charge', { charges, confirm: true })
  assert.equal(again.collected, 0); assert.ok(again.results.every(row => row.status === 'refused'))
  assert.equal(edge.intents.size, taken + charges.length)
  const declined = results.find(row => row.status === 'declined').invoice
  for (const id of bills) assert.equal((await api(`invoices/${id}`)).balanceCents, [bills[2], bills[4], declined].includes(id) ? 2900 : 0)
  const after = await h.page('/app/card-charges', owner)
  assert.ok(after.includes(escape(waits.charge)) && !charges.some(charge => after.includes(escape(charge)))); assert.match(after, /Card declined\. The bill is still owed\.<span class="sub">insufficient funds</, 'The owner reads why, and so whether the same card may be tried again')

  // Stripe turns requests away when a long list asks too much. Nothing was sent, so the bill is offered again and charged once.
  const spare = waits.charge.split('.')
  for (const refuses of [(method, path) => method === 'GET' && path.startsWith('/payment_methods/') && edge.calls.filter(call => call.path === path).length > 2, (method, path) => method === 'POST' && path === '/payment_intents']) {
    edge.calls.length = 0; edge.turnAway(refuses)
    const [row] = (await api('collection.charge', { charges: [waits.charge], confirm: true })).results
    edge.turnAway(null)
    assert.deepEqual([row.invoice, row.status, row.error], [spare[0], 'uncertain', 'native_payment_not_sent'])
    assert.equal((await api('collection.reconcile', { request: row.request })).error_code, 'native_payment_not_sent', 'Looking for a charge that was never sent does not lock the bill')
    assert.equal(edge.intents.size, taken + charges.length)
    const page = await h.page('/app/card-charges', owner)
    assert.ok(page.includes(escape(waits.charge)), 'A bill whose charge never reached Stripe is offered again'); assert.match(page, /Not charged:/)
  }
  // A bill Stripe never received is not held for that charge: when the customer's card changed since, it is paid another way.
  edge.customers.get(stripeOf(3)).method = 'synthetic-nectar-book-card-3'
  const third = async () => (await mine()).ready.find(row => row.invoice === bills[2]).charge
  edge.turnAway((method, path) => method === 'POST' && path === '/payment_intents')
  assert.equal((await api('collection.charge', { charges: [await third()], confirm: true })).results[0].error, 'native_payment_not_sent')
  edge.turnAway(null); edge.customers.get(stripeOf(3)).method = 'synthetic-nectar-book-card-new'
  assert.equal((await api('collection.charge', { charges: [await third()], confirm: true })).results[0].reason, 'native_collection_confirmation_changed')
  assert.ok((await api('proposal.create', { kind: 'amendment', title: 'Pay page', payload: { payment_link: true, invoice: bills[2] } })).id, 'Its pay page can be made')
  // The same yes from the page itself. Stripe takes the charge, its answer is lost and so is the note of that: the charge is
  // never called refused, sent again charges nothing more, and a look at Stripe settles it.
  edge.losePayment(); await h.rejectAudit('collection.uncertain')
  const [unclear] = (await api('collection.charge', { charges: [waits.charge], confirm: true })).results
  await h.rejectAudit(null)
  assert.deepEqual([unclear.status, unclear.error, unclear.uncertain], ['uncertain', 'native_payment_unconfirmed', true])
  const posted = await h.raw('/app/do/collection.charge', { cookie: owner, form: new URLSearchParams({ returnTo: '/app/card-charges', charges: waits.charge, confirm: 'true' }) })
  assert.equal(posted.status, 303); assert.match(posted.headers.get('location'), /notice=/)
  assert.equal((await api('collection.reconcile', { request: unclear.request })).status, 'collected')
  assert.equal((await api(`invoices/${bills[4]}`)).balanceCents, 0)
  assert.equal(edge.intents.size, taken + charges.length + 1)
  console.log(`Linked ${PEOPLE} saved cards and charged ${charges.length} bills in ${goes} requests, once each; one decline stays owed`)
}
