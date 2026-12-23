// A small company sells one product per person, by the month or by the year.
// The buyer says how many people, tries it free, then is billed a whole period
// from the day the trial ends, or nothing after cancelling inside it. Part of
// the first-customer journey, on its own installation.
import assert from 'node:assert/strict'
import { relayBindings } from './business-relay.mjs'
import { totp } from './mfa.mjs'
import { paymentLinksEdge } from './payment-links.mjs'

const opened = '2026-10-26T18:00:00Z'
let edge
export const harnessOptions = () => {
  edge = paymentLinksEdge()
  return { stripeFetch: edge.fetch, stripeSecret: 'synthetic-nectar-1', localTime: opened }
}

export async function signupPlansFlow(h, owner) {
  const own = (path, body, status) => h.api(path, owner, body, status)
  await h.advanceClock(opened)
  const factor = await own('mfa.totp.start', {})
  await own('mfa.totp.confirm', { factor: factor.factor, code: totp(factor.secret, Date.parse(opened)) })
  const agent = { bearer: (await own('credential.issue', { name: 'Plans agent', scopes: ['prepare'] })).key }
  const propose = (payload, status) => h.api('proposal.create', agent, { kind: 'amendment', title: payload.name, payload: { payment_link: true, trial_days: 14, auto_renew: true, uplift_percent: '0', ...payload } }, status)
  const approve = async proposal => own('proposal.decide', { proposal: proposal.id, decision: 'approved', confirm_single: true })

  const price = { kind: 'seat', taxable: false, billing_timing: 'advance' }
  const starter = { name: 'Starter monthly', months: 1, notice_days: 7, seats_min: 1, seats_max: 10,
    new_product: { ...price, code: 'starter', name: 'Starter', unit_amount: '8.00', features: ['rotas'] } }
  assert.equal((await propose({ ...starter, seats_max: undefined }, 400)).error, 'missing_seats_max')
  const monthly = await approve(await propose(starter))
  const yearlyOffer = { name: 'Starter yearly', months: 12, notice_days: 30, seats_min: 1, seats_max: 10,
    new_price: { ...price, product: 'starter', unit_amount: '84.00', interval: 'year' } }
  assert.equal((await propose({ ...yearlyOffer, months: 1, notice_days: 7 }, 409)).error, 'payment_link_yearly_term_required')
  const prepared = await propose(yearlyOffer)
  const review = await h.page(`/app/proposals/${prepared.id}`, owner)
  assert.match(review, /Yearly signup link/)
  assert.match(review, /version 2: USD 84\.00 per seat each year/)
  assert.match(review, /from 1 to 10/)
  // One yes sends the emails too, so their words stand on the page that asks for it.
  assert.match(review, /two emails.*“Your subscription with Cedar Software Inc”.*You signed up with Cedar Software Inc:.*1 × USD 84\.00.*Cancel before \[day the trial ends\] and you pay nothing.*“Your trial ends on \[day the trial ends\]”/s)
  const yearly = await approve(prepared)
  assert.equal((await own('catalog')).products.filter(row => row.code === 'starter').length, 1, 'the yearly plan is a price of the same product')

  const shown = async (link, quantity, status = 200) => {
    const response = await h.raw(`/pay-links/${link}${quantity ? `?quantity=${quantity}` : ''}`, { headers: { accept: 'application/json' } })
    assert.equal(response.status, status)
    return response.json()
  }
  assert.equal((await shown(monthly.link, 11, 400)).error, 'payment_link_quantity_out_of_range')
  const page = await h.page(`/pay-links/${monthly.link}?quantity=3`)
  assert.match(page, /Seats in this signup: 3\. Total: USD 24\.00/)
  assert.match(page, /Cancel before November 9, 2026 and you pay nothing/)
  assert.match(await h.page(`/pay-links/${yearly.link}?quantity=2`), /Full yearly total before promotion<\/dt><dd>USD 168\.00/)

  const join = async (link, quantity, email) => {
    const offer = await shown(link, quantity)
    const body = { name: email, billing_email: email, address: '10 Synthetic Lane', language: 'en', quantity, offer_hash: offer.offerHash, attempt_token: offer.attemptToken, confirm: true }
    const refused = await h.raw(`/pay-links/${link}/start`, { body: { ...body, quantity: quantity + 1 } })
    assert.equal(refused.status, 409, 'accepted terms cover only the number of seats that was shown')
    const response = await h.raw(`/pay-links/${link}/start`, { body })
    assert.equal(response.status, 201)
    const attempt = await response.json(), cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
    const post = async operation => {
      const answer = await h.raw(`/pay-links/attempts/${attempt.id}/${operation}`, { cookie, body: { confirm: true } }), result = await answer.json()
      assert.equal(answer.status, 200, result.error)
      return result
    }
    edge.complete(attempt.id)
    return { ...await post('finish'), post }
  }
  const [stays, leaves, year] = [await join(monthly.link, 3, 'stays@example.test'), await join(monthly.link, 2, 'leaves@example.test'), await join(yearly.link, 2, 'year@example.test')]
  assert.equal((await own(`subscriptions/${stays.subscription}`)).items[0].quantity, 3)

  // The buyer's own page closes after a day. The emails keep the terms and a link that cancels.
  const minute = async clock => { await h.advanceClock(clock); assert.equal((await h.raw(`/cdn-cgi/local/scheduled?time=${Date.parse(clock)}&cron=${encodeURIComponent('* * * * *')}`)).status, 200) }
  const mailed = to => h.mails.filter(mail => [mail.to].flat().includes(to)).map(mail => [mail.subject, mail.text])
  // At the relay's sending limit the email waits past the day of the signup, then goes once. Neither carries an offer, so both reach a buyer who left the newsletter.
  await h.setBindings(relayBindings)
  h.relay.limited.set('year@example.test', 25 * 3600)
  h.relay.optedOut.add('leaves@example.test')
  await minute('2026-10-26T18:05:00Z'); await minute('2026-10-26T18:06:00Z')
  assert.deepEqual(mailed('year@example.test'), [])
  await minute('2026-10-27T19:06:00Z'); await minute('2026-10-27T19:07:00Z')
  const [[subject, agreed], ...more] = mailed('year@example.test')
  assert.equal(more.length, 0, 'one email for one signup')
  assert.equal(subject, 'Your subscription with Cedar Software Inc')
  for (const said of [/2 × USD 84\.00/, /Full yearly total before promotion: USD 168\.00/, /Your first bill comes on November 9, 2026/, /Cancel before November 9, 2026 and you pay nothing/, /\/renewal\/[a-f0-9]{64}/]) assert.match(agreed, said)
  await minute('2026-11-02T18:00:00Z'); await minute('2026-11-03T18:00:00Z')
  const reminded = mailed('leaves@example.test')
  assert.deepEqual(reminded.map(row => row[0]), ['Your subscription with Cedar Software Inc', 'Your trial ends on November 9, 2026'])

  // The page that cancels says what it costs, and the subscription does as it says.
  // The link in the first email still works after the second one went, and one cancel ends both.
  const [cancelPath, later] = reminded.map(row => row[1].match(/\/renewal\/[a-f0-9]{64}/)[0])
  assert.equal((await h.raw(later)).status, 200)
  assert.match(await h.page(cancelPath), /Your trial runs until November 9, 2026\. If you cancel before then, your subscription ends that day and you pay nothing/)
  const left = await h.raw(cancelPath, { form: new URLSearchParams({ confirm: 'cancel' }) })
  assert.match(await left.text(), /ends with your trial on November 9, 2026\. You will not be billed/)
  assert.equal((await h.raw(later)).status, 404)

  const billed = async (period, clock) => {
    await h.advanceClock(clock)
    const run = await own('billrun.prepare', { period })
    const detail = await own(`runs/${run.id}`)
    return Object.fromEntries(detail.invoices.map(row => [row.customer_id, [row.period_start, row.period_end, row.total_cents]]))
  }
  const first = await billed('2026-11', '2026-11-10T18:00:00Z')
  assert.deepEqual(first[stays.customer], ['2026-11-09', '2026-12-09', 2400], 'the first bill is a whole month from the end of the trial')
  assert.deepEqual(first[year.customer], ['2026-11-09', '2027-11-09', 16800])
  assert.equal(first[leaves.customer], undefined, 'a customer who left inside the trial is not billed')

  // The term ends on the day of the next bill and renews by itself, so that bill is foreseen, not refused.
  const coming = await own(`subscriptions/${year.subscription}/upcoming?period=2027-11`)
  assert.deepEqual([coming.state, coming.billingDueDate, coming.calculation.totalCents], ['preview', '2027-11-09', 16800])

  // Two more people from the next bill, approved. That bill is no surprise, so nothing holds it back from automatic invoices.
  const bill = async period => (await own(`runs/${(await own('billrun.prepare', { period })).id}`)).invoices.find(row => row.customer_id === stays.customer)
  const { id: invoice } = await bill('2026-11')
  await own('invoice.approve', { invoice }); await own('invoice.finalise', { invoice, issue_date: '2026-11-10' })
  await own('change.prepare', { subscription: stays.subscription, item: (await own(`subscriptions/${stays.subscription}`)).items[0].id, quantity: 5, effective_date: '2026-12-09' })
  await own('change.decide', { change: (await own(`subscriptions/${stays.subscription}`)).changes[0].id, decision: 'approved' })
  await h.advanceClock('2026-12-09T18:00:00Z')
  const grown = await bill('2026-12')
  assert.deepEqual([grown.total_cents, grown.exceptions], [4000, []])
}
