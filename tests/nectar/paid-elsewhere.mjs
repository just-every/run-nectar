// A member who already paid another service for this month agrees again here.
// Their first bill covers the first day they have not paid for, and no day
// twice. Runs inside the first-customer journey, on 26 October 2026.
import assert from 'node:assert/strict'

export async function paidElsewhereFlow(h, owner, { api, decide, edge, price, plainLink }) {
  const own = (path, body, code) => h.api(path, owner, body, code)
  const shown = async (link, query, code = 200) => {
    const response = await h.raw(`/pay-links/${link}?${query}`, { headers: { accept: 'application/json' } })
    assert.equal(response.status, code, `${query} answers ${code}`)
    return response.json()
  }
  const terms = { payment_link: true, name: 'Moving members', prices: [{ price }], months: 1, auto_renew: true, notice_days: 7, uplift_percent: '0' }
  const propose = (payload, code) => api('proposal.create', { kind: 'amendment', title: 'Moving members', payload }, code)
  assert.equal((await propose({ ...terms, start_within_days: 0 }, 400)).error, 'invalid_start_within_days')
  const offer = await propose({ ...terms, start_within_days: 31 })
  assert.equal(offer.impact.offer.terms.startWithinDays, 31, 'The owner approves how far ahead a start may lie')
  const { link } = await decide(offer.id)

  // The member's own link carries the day the old service charges next. Once that day is here,
  // the old service has charged it, and the first unpaid day is a month later.
  for (const [renews, start] of [['2026-11-09', '2026-11-09'], ['2026-10-26', '2026-11-26'], ['2026-10-20', '2026-11-20']]) {
    assert.equal((await shown(link, `renews=${renews}`)).start, start)
  }
  assert.equal((await shown(link, '')).start, '2026-10-26', 'Nothing said means today')
  for (const query of ['renews=2026-12-24', 'start=2026-10-25']) assert.equal((await shown(link, query, 409)).error, 'payment_link_start_out_of_range')
  assert.equal((await shown(plainLink, 'renews=2026-11-09', 409)).error, 'payment_link_start_not_offered', 'A link without the choice never drops the day silently')
  const page = await (await h.raw(`/pay-links/${link}?renews=2026-11-09`)).text()
  assert.match(page, /November 9, 2026/); assert.match(page, /name="start" value="2026-11-09" min="2026-10-26" max="2026-11-26"/)

  const accepted = await shown(link, 'renews=2026-11-09')
  const begin = async (start, code) => {
    const response = await h.raw(`/pay-links/${link}/start`, { body: { name: 'Mover', billing_email: 'mover@example.test', address: '10 Synthetic Lane', language: 'en',
      start, offer_hash: accepted.offerHash, attempt_token: accepted.attemptToken, confirm: true, make_default: true } })
    assert.equal(response.status, code)
    return { ...await response.json(), cookie: response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ') }
  }
  assert.equal((await begin('2026-11-20', 409)).error, 'payment_link_terms_changed', 'Only the day that was shown is accepted')
  const attempt = await begin('2026-11-09', 201)
  edge.complete(attempt.id)
  const joined = await (await h.raw(`/pay-links/attempts/${attempt.id}/finish`, { cookie: attempt.cookie, body: { confirm: true } })).json()
  assert.equal(joined.status, 'complete', JSON.stringify(joined))
  assert.equal((await own(`subscriptions/${joined.subscription}`)).start_date, '2026-11-09')
  assert.match(await (await h.raw(`/pay-links/attempts/${attempt.id}`, { cookie: attempt.cookie })).text(), /Service starts<\/dt><dd>November 9, 2026/, 'The last page repeats the first day, so nobody wonders whether they pay twice')

  // October stays with the old service; the first bill here waits for the first unpaid day.
  const mover = async period => {
    const { summary } = await own('billrun.prepare', { period }), mine = rows => rows.filter(row => row.subscription === joined.subscription)
    return [mine(summary.open).map(row => [row.dueDate, row.periodEnd]), mine(summary.skipped).length]
  }
  assert.deepEqual(await mover('2026-10'), [[], 1])
  assert.deepEqual(await mover('2026-11'), [[['2026-11-09', '2026-12-09']], 0])
  const november = (await own('runs')).find(run => run.period === '2026-11')
  assert.match(await h.page(`/app/billing/${november.id}`, owner), /Not due yet, so not drafted:[^<]*Mover \(due Nov 9, 2026\)/, 'The owner reads the day the bill comes, not the end of the month it pays for')

  // A member who changes their mind before the first day leaves without a bill for a day that never ran.
  const leaving = await api('proposal.create', { kind: 'amendment', title: 'Stays with the old service', payload: { subscription_cancel: true, subscription: joined.subscription, mode: 'immediate', reason: 'Changed their mind' } })
  assert.deepEqual([leaving.impact.cancellation.endDate, leaving.impact.cancellation.neverBegins, leaving.impact.cancellation.items.length], ['2026-11-09', true, 1])
  assert.match(await h.page(`/app/proposals/${leaving.id}`, owner), /It never begins and nothing is billed for it/)
  await decide(leaving.id)
  assert.deepEqual((await mover('2026-11'))[0], [])
  assert.deepEqual((await mover('2026-12'))[0], [])
  await own('payment_link.deactivate', { link, revision: (await own('payment-links')).find(row => row.id === link).revision })
}
