// A company with many members charges their saved cards from one list it reads
// first. Each card is charged once at most, and every bill keeps its own
// outcome. Part of the first-customer journey, on its own installation.
import assert from 'node:assert/strict'
import { allowLaterChargesFlow } from './allow-later-charges.mjs'
import { firstCustomerEdge } from './first-customer.mjs'
import { runIsolated } from './isolated.mjs'
import { totp } from './mfa.mjs'

const joinDay = '2026-10-26T10:00:00Z'
let edge, clock = Date.parse(joinDay)
export const harnessOptions = () => {
  clock = Date.parse(joinDay); edge = firstCustomerEdge(() => clock / 1000)
  return { stripeFetch: edge.fetch, stripeSecret: 'synthetic-nectar-1', localTime: joinDay }
}

export const collectionBatchJourney = () => runIsolated('collection-batch', 'collectionBatch', () => import('./collection-batch.mjs'))

export async function collectionBatch(h, firstOwner) {
  let owner = firstOwner
  const own = (path, body, code) => h.api(path, owner, body, code)
  const page = path => h.page(path, owner)
  const taken = () => edge.writes.filter(([kind]) => kind === 'charge').length
  const press = async (charges, returnTo = '/app/card-charges') => (await h.raw('/app/do/collection.charge', { cookie: owner, form: new URLSearchParams([['returnTo', returnTo], ...charges.map(charge => ['charges', charge]), ['confirm', 'true']]) })).headers.get('location')
  const ticked = text => [...text.matchAll(/<input type="checkbox" name="charges" value="([^"]+)" checked/g)].map(([, charge]) => charge)

  const { factor, secret } = await own('mfa.totp.start', {})
  await own('mfa.totp.confirm', { factor, code: totp(secret, clock) })
  const product = (await own('product.create', { code: 'circle', name: 'Circle' })).id
  const price = (await own('price.create', { product, kind: 'flat', unit_amount: '29', taxable: false, billing_timing: 'advance' })).id
  const link = await own('payment_link.create', { name: 'Circle', price: [price], quantity: ['1'], months: 1, auto_renew: true, notice_days: 7, uplift_percent: '0', confirm: true, confirm_single: true })
  const join = async n => {
    const shown = await (await h.raw(`/pay-links/${link.id}`, { headers: { accept: 'application/json' } })).json()
    const started = await h.raw(`/pay-links/${link.id}/start`, { body: { name: `Member ${n}`, billing_email: `member-${n}@example.test`, address: '10 Synthetic Lane', language: 'en',
      offer_hash: shown.offerHash, attempt_token: shown.attemptToken, confirm: true, make_default: n !== 2 } })
    assert.equal(started.status, 201)
    const { id } = await started.json(), cookie = started.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
    edge.complete(id)
    return (await (await h.raw(`/pay-links/attempts/${id}/finish`, { cookie, body: { confirm: true } })).json()).customer
  }
  const members = []
  for (let n = 1; n <= 8; n++) members.push(await join(n))
  await own('billrun.prepare', { period: '2026-09' })
  assert.doesNotMatch(await page('/app'), /\d draft bill run/, 'A run without a bill asks for no review')
  const run = await own('billrun.prepare', { period: '2026-10' })
  assert.match(await page('/app'), /1 draft bill run to review/)
  await own('invoice.approve', { run: run.id, acknowledge: true })
  await own('invoice.finalise', { run: run.id, issue_date: '2026-10-26' })

  // Issued and not due: shown, never ticked, and not on the front page.
  const early = await own('card-charges')
  assert.deepEqual([early.ready.length, early.ready.every(row => row.due > early.asOf), early.without.map(row => [row.customerId, row.why])], [7, true, [[members[1], 'no_card']]])
  const before = await page('/app/card-charges')
  assert.match(before, /No bill is due yet\. 7 bills more are due later and not ticked/); assert.deepEqual(ticked(before), [])
  assert.doesNotMatch(await page('/app'), /to charge to saved cards/)

  clock = Date.parse('2026-11-25T18:00:00Z')
  await h.advanceClock(new Date(clock).toISOString())
  owner = await h.signIn(h.vars.OWNER_EMAIL)
  await own('mfa.verify', { code: totp(secret, clock) })
  await own('mfa.policy', { scope: 'roles', roles: ['owner'] })
  const text = await page('/app/card-charges'), charges = ticked(text)
  assert.match(text, /7 bills due by Nov 25, 2026, \$203\.00 in all/); assert.equal(charges.length, 7)
  assert.match(text, /Owed, but not by card.*Member 2.*Stripe holds no default card/s)
  assert.match(await page('/app'), /8 due invoices to charge to saved cards/)
  clock += 20 * 60_000
  await h.advanceClock(new Date(clock).toISOString())
  assert.match(await press(charges), /error=mfa_step_up_required/, 'A list needs the same fresh factor as one charge')
  await own('mfa.verify', { code: totp(secret, clock) })

  // Nothing leaves without the yes, or for any amount but the one that was read.
  assert.equal((await own('collection.charge', { charges }, 400)).error, 'native_collection_confirmation_required')
  const other = await own('collection.charge', { charges: [charges[0].replace('.2900.', '.2800.')], confirm: true })
  assert.equal(other.results[0].reason, 'native_collection_confirmation_changed')
  assert.equal(taken(), 0)

  // The owner unticks one. A declined card does not stop the others, and is not called paid.
  const [waits, ...chosen] = charges
  edge.declineNext()
  let done = await own('collection.charge', { charges: chosen, confirm: true })
  const results = [...done.results]
  while (done.next) { done = await own(done.next.action, done.next.body); results.push(...done.results) }
  assert.deepEqual([results.filter(row => row.status === 'collected').length, results.filter(row => row.status === 'declined').length, taken()], [5, 1, 6])
  const after = await page('/app/card-charges')
  assert.deepEqual(ticked(after), [waits]); assert.match(after, /Card declined\. The bill is still owed\./)
  // The same list again, as after a lost answer, charges nobody. The page keeps the owner's choice: the bill they
  // unticked is not ticked again, and what one press did not reach is all that is.
  const back = after.match(/name="returnTo" value="([^"]+)"/)[1], done6 = await press(chosen, back)
  assert.equal(taken(), 6)
  const finished = await page(done6.split('#')[0])
  assert.deepEqual(ticked(finished), []); assert.match(finished, /Every bill you ticked is done/); assert.ok(finished.includes(waits))
  // Money the company holds for that member may already pay the bill: a fresh page does not tick it.
  const { customer_id: payer } = await own(`invoices/${waits.split('.')[0]}`)
  const { payment: extra } = await own('payment.record', { customer: payer, amount: '29.00', received_on: '2026-11-25', method: 'bank_transfer', reference: 'WIRE-6' })
  assert.deepEqual([ticked(await page('/app/card-charges')), (await own('card-charges')).ready.find(row => row.charge === waits).heldCents], [[], 2900])
  await own('balance.return', { customer: payer, payment: extra, amount: '29.00', returned_on: '2026-11-25', reference: 'WIRE-6-BACK', reason: 'Paid twice' })
  assert.deepEqual(ticked(await page('/app/card-charges')), [waits])
  const partly = await page(`/app/card-charges?left=${waits.slice(0, 10)}`)
  assert.deepEqual(ticked(partly), [waits]); assert.match(partly, /1 bill you ticked, \$29\.00, was not reached yet/)
  assert.match(await press([waits]), /notice=/)
  assert.equal(taken(), 7)
  // The declined bill is paid another way: the card's answer stays, and says so.
  const declined = results.find(row => row.status === 'declined').invoice, { customer_id: customer } = await own(`invoices/${declined}`)
  const { payment } = await own('payment.record', { customer, amount: '29.00', received_on: '2026-11-25', method: 'bank_transfer', reference: 'WIRE-7' })
  await own('payment.allocate', { payment, invoice: declined, amount: '29.00' })
  assert.match(await page('/app/card-charges'), /Card declined\. Nothing is owed on the bill any more\./)
  const payments = await own('payments')
  assert.deepEqual([payments.length, new Set(payments.map(row => row.customer_id)).size, payments.every(row => row.amount_cents === 2900 && row.unallocated_cents === 0)], [8, 7, true], 'Every paid invoice has its own recorded payment, beside the transfer that was sent back')
  await allowLaterChargesFlow(h, owner, { edge, link: link.id })
  console.log('Saved-card list: due and later bills, an unticked one, one confirmation, a decline, a repeated list and a bill paid another way passed')
}
