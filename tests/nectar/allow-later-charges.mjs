// A member joins without allowing later charges. The page they finish on says the
// card cannot be charged and takes their permission. Runs on the saved-card list's installation.
import assert from 'node:assert/strict'

export async function allowLaterChargesFlow(h, owner, { edge, link }) {
  const own = path => h.api(path, owner)
  const shown = await (await h.raw(`/pay-links/${link}`, { headers: { accept: 'application/json' } })).json()
  const started = await h.raw(`/pay-links/${link}/start`, { body: { name: 'Empty Box', billing_email: 'empty-box@example.test', address: '10 Synthetic Lane', language: 'en',
    offer_hash: shown.offerHash, attempt_token: shown.attemptToken, confirm: true, make_default: false } })
  assert.equal(started.status, 201)
  const { id } = await started.json(), cookie = started.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  const post = (step, extra = { cookie }) => h.raw(`/pay-links/attempts/${id}/${step}`, { ...extra, body: { confirm: true } })
  const page = async () => (await h.raw(`/pay-links/attempts/${id}`, { cookie })).text()
  assert.equal((await post('allow')).status, 409, 'Nothing to allow before a card is saved')
  edge.complete(id)
  const { customer } = await (await post('finish')).json(), card = async () => (await own(`customers/${customer}/saved-card`)).state

  assert.match(await page(), /may not charge it yet.*Allow this card for my later invoices/s)
  assert.equal(await card(), 'saved_not_chosen')
  assert.equal((await post('allow', {})).status, 401, 'Only the browser that signed up may allow it')
  assert.equal((await h.raw(`/pay-links/attempts/${id}/allow`, { cookie, body: {} })).status, 400, 'Without the tick nothing is allowed')
  assert.equal(await card(), 'saved_not_chosen')

  const charged = edge.writes.filter(([kind]) => kind === 'charge').length
  assert.equal((await (await post('allow')).json()).defaultChoice, true)
  assert.equal((await post('allow')).status, 200, 'A repeated press changes nothing')
  assert.equal(await card(), 'chosen')
  const after = await page()
  assert.match(after, /You allowed the business to charge this card/); assert.doesNotMatch(after, /may not charge it yet/)
  assert.equal(edge.writes.filter(([kind]) => kind === 'charge').length, charged, 'Allowing moves no money')
  const kept = await h.database.prepare("SELECT action,detail FROM nc_audit WHERE subject=? AND action LIKE 'payment_link.default.%' ORDER BY seq").bind(id).all()
  assert.deepEqual(kept.results.map(row => row.action), ['payment_link.default.claim', 'payment_link.default.complete'])
  assert.match(JSON.parse(kept.results[0].detail).wording.text, /may charge this saved card for my later invoices/)
  await joinedTwice(h, { edge, link, email: 'empty-box@example.test' })
}

/** Somebody unsure whether it worked fills in the page again. Their own page says that nothing was added or charged. */
async function joinedTwice(h, { edge, link, email }) {
  const shown = await (await h.raw(`/pay-links/${link}`, { headers: { accept: 'application/json' } })).json()
  const started = await h.raw(`/pay-links/${link}/start`, { body: { name: 'Empty Box', billing_email: email, address: '10 Synthetic Lane', language: 'en',
    offer_hash: shown.offerHash, attempt_token: shown.attemptToken, confirm: true, make_default: true } })
  const { id } = await started.json(), cookie = started.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  edge.complete(id)
  const finished = await h.raw(`/pay-links/attempts/${id}/finish`, { cookie, form: new URLSearchParams({ confirm: 'true' }) })
  assert.deepEqual([finished.status, finished.headers.get('location')], [303, `/pay-links/attempts/${id}`])
  const page = await (await h.raw(`/pay-links/attempts/${id}`, { cookie })).text()
  assert.match(page, /already a record for this email address.*signup was not added, and the card you just entered is not charged/s)
  assert.doesNotMatch(page, /<button/, 'Nothing is left to press')
}
