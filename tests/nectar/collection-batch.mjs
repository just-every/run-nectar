// A company with many members charges their saved cards from reviewed lists.
// Each card is charged once at most, and every bill keeps its own outcome. Part
// of the first-customer journey, on its own installation.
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
  const page = async (path, fields) => {
    const response = await h.raw(path, { cookie: owner, ...(fields ? { form: new URLSearchParams(fields) } : {}) })
    return { status: response.status, location: response.headers.get('location'), text: await response.text() }
  }
  const hiddenFields = text => [...text.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)].map(([, name, value]) => [name, value])
  const formTo = (text, step) => text.match(new RegExp(`<form method="post" action="/app/collect/${step}">.*?</form>`, 'gs'))
  const taken = () => edge.writes.filter(([kind]) => kind === 'charge').length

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
  assert.doesNotMatch((await page('/app')).text, /\d draft bill run/, 'A run without a bill asks for no review')
  const run = await own('billrun.prepare', { period: '2026-10' })
  assert.match((await page('/app')).text, /1 draft bill run to review/)
  await own('invoice.approve', { run: run.id, acknowledge: true })
  await own('invoice.finalise', { run: run.id, issue_date: '2026-10-26' })

  // Issued and not due: said, and not offered for a charge.
  const early = await own('native-collections/due')
  assert.deepEqual([early.ready.length, early.later], [0, { invoices: 8, first: '2026-11-25' }])
  assert.equal(await own('collection.batch.prepare', {}).then(review => review.confirm), null)
  assert.match((await page('/app/collect')).text, /8 more invoices fall due later, from Nov 25, 2026/)

  clock = Date.parse('2026-11-25T18:00:00Z')
  await h.advanceClock(new Date(clock).toISOString())
  owner = await h.signIn(h.vars.OWNER_EMAIL)
  await own('mfa.verify', { code: totp(secret, clock) })
  await own('mfa.policy', { scope: 'roles', roles: ['owner'] })
  clock += 20 * 60_000
  await h.advanceClock(new Date(clock).toISOString())
  assert.match((await page('/app/collect/review', {})).location, /\/app\/collect\?error=mfa_step_up_required/, 'A list needs the same fresh factor as one charge')
  await own('mfa.verify', { code: totp(secret, clock) })
  const due = await own('native-collections/due')
  assert.deepEqual([due.ready.length, due.ready.every(row => row.balance_cents === 2900), due.later.invoices], [8, true, 0])
  assert.match((await page('/app/collect')).text, /8 unpaid invoices due by Nov 25, 2026, \$232\.00 in all/)
  assert.match((await page('/app')).text, /8 due invoices to charge to saved cards/)

  // The review names every card and leaves out, with its reason, the member who allowed no later charge.
  const order = due.ready.map(row => members.indexOf(row.customer_id) + 1), first = order.slice(0, 5), chargedFirst = first.filter(n => n !== 2)
  const review = await page('/app/collect/review', {})
  assert.equal(review.status, 200)
  for (const n of chargedFirst) assert.ok(review.text.includes(`Leave out Member ${n}<`), `Member ${n}`)
  if (first.includes(2)) assert.match(review.text, /Left out, nothing charged.*Member 2.*chosen no default card/s)
  assert.ok(review.text.includes(`Charge exactly these ${chargedFirst.length} cards, $${29 * chargedFirst.length}.00 in all, once.`))
  assert.equal(taken(), 0, 'Reviewing charges nothing')
  const without = await page('/app/collect/review', [['leave_out', due.ready.find(row => row.customer_id === members[chargedFirst[0] - 1]).id]])
  assert.ok(!without.text.includes(`Leave out Member ${chargedFirst[0]}<`), 'The owner can leave a member out')

  // Nothing leaves without the tick, or with any total but the reviewed one.
  const [confirmForm] = formTo(review.text, 'confirm'), fields = hiddenFields(confirmForm)
  assert.match((await page('/app/collect/confirm', fields)).location, /error=native_collection_confirmation_required/)
  assert.match((await page('/app/collect/confirm', [...fields.map(([name, value]) => [name, name === 'total_cents' ? '2900' : value]), ['confirm', 'yes']])).location, /error=native_collection_confirmation_changed/)
  assert.equal(taken(), 0)

  // One declined card does not stop the others, and is not called paid.
  edge.declineNext()
  const done = await page('/app/collect/confirm', [...fields, ['confirm', 'yes']])
  assert.match(done.text, new RegExp(`${chargedFirst.length - 1} invoices paid, \\$${29 * (chargedFirst.length - 1)}\\.00`))
  assert.match(done.text, /1 invoice not paid/); assert.match(done.text, /Tried and still unpaid \(1\).*Card declined/s)
  assert.equal(taken(), chargedFirst.length)
  // The same form again, as after a lost answer, reads what happened and charges nobody.
  const repeated = await page('/app/collect/confirm', [...fields, ['confirm', 'yes']])
  assert.match(repeated.text, new RegExp(`${chargedFirst.length - 1} invoices paid`))
  assert.equal(taken(), chargedFirst.length)

  // The list goes on after the last invoice looked at, so nobody left out holds it up.
  const next = await page('/app/collect/review', hiddenFields(formTo(repeated.text, 'review')[0]))
  await page('/app/collect/confirm', [...hiddenFields(formTo(next.text, 'confirm')[0]), ['confirm', 'yes']])
  const after = await own('native-collections/due')
  assert.deepEqual([after.ready.map(row => row.customer_name), after.tried.map(row => row.outcome), taken()], [['Member 2'], ['declined'], 7])
  const payments = await own('payments')
  assert.deepEqual([payments.length, new Set(payments.map(row => row.customer_id)).size, payments.every(row => row.amount_cents === 2900 && row.unallocated_cents === 0)], [6, 6, true], 'Every paid invoice has its own recorded payment')
  await allowLaterChargesFlow(h, owner, { edge, link: link.id })
  console.log('Saved-card list: due and later bills, review, leave out, one confirmation, a decline, a repeated form and the next list passed')
}
