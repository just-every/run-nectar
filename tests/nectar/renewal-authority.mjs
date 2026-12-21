// Compare two staff resolutions with a disputed renewal left on hold.
// Each subscription has one direct receipt. No buyer signs a renewal here.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { workspace } from './renewal-review.mjs'
export { harnessOptions } from './renewal-review.mjs'

// Drop the complete response at the loopback network edge after the Worker
// has handled the request. The caller must recover through a separate read.
async function loseResponse(origin, action, options) {
  const path = '/api/nectar/' + action
  let upstreamError
  const relay = createServer(async (request, response) => {
    try {
      const result = await fetch(origin + path, {
        method: 'POST', headers: request.headers, body: request, duplex: 'half', redirect: 'manual',
      })
      await result.arrayBuffer()
      assert.equal(result.status, 200)
    } catch (error) { upstreamError = error }
    finally { response.destroy() }
  })
  relay.listen(0, '127.0.0.1')
  try {
    await once(relay, 'listening')
    await assert.rejects(fetch(`http://127.0.0.1:${relay.address().port}${path}`, {
      method: 'POST', headers: { origin, cookie: options.cookie, 'content-type': 'application/json', ...options.headers },
      body: JSON.stringify(options.body),
    }), error => error.cause?.code === 'UND_ERR_SOCKET')
    if (upstreamError) throw upstreamError
  } finally { await new Promise(resolve => relay.close(resolve)) }
}

export async function renewalAuthorityFlow(h, owner) {
  const { api, create, runs, pay, schedule } = await workspace(h, owner)
  const disputed = await create('disputed'), assertion = await create('assertion'), documented = await create('documented')
  const current = await runs('2026-01')
  for (const sub of [disputed, assertion, documented]) await pay(sub, current)
  const automation = await api('invoice.automation.prepare', { enabled: true, hour: 6 })
  await api('invoice.automation.decide', { request: automation.request, decision: 'approved', confirm_single: true })
  const request = await disputed.request()
  const receipts = async () => (await api('customers/' + disputed.customer)).billingRecord.receipts
  const original = await receipts()
  assert.equal(original.length, 1)
  assert.equal(original[0].payment, request.receipt)
  assert.deepEqual(original[0].allocations.map(a => [a.invoice, a.amountCents]), [[request.invoice, 10000]])
  const invoice = () => api('invoices/' + request.invoice)
  const paid = await invoice()
  const keyed = (body, key) => ({ cookie: owner, body, headers: { 'idempotency-key': key } })
  const options = keyed(request, 'disputed-renewal')
  await api('term.hold', { ...request, revision: 'wrong-revision' }, 409)
  assert.deepEqual(await disputed.request(), request)
  await loseResponse(h.origin, 'term.hold', options)
  await h.restart('2026-10-23T17:00:00Z')
  const held = await disputed.review()
  assert.equal(held.reviews.length, 1)
  assert.equal(held.reviews[0].status, 'held')
  assert.equal(held.reviews[0].instruction, request.instruction)
  assert.equal(held.target.receipt, request.receipt)
  assert.notEqual(held.target.revision, request.revision)
  assert.notEqual(held.target.term_revision, request.term_revision)
  const replay = await h.raw('/api/nectar/term.hold', options)
  assert.equal(replay.status, 200)
  assert.equal(replay.headers.get('idempotent-replayed'), 'true')
  assert.equal((await replay.json()).hold, held.hold)
  const restore = (review, evidence) => ({ ...review.target, hold: review.hold, decision: 'restore',
    evidence, confirm: true, customer_reaffirmed: true })
  const staffOnly = 'Staff assumption only. No new instruction from the customer.'
  const decision = restore(held, staffOnly)
  await api('term.resolve', { ...decision, customer_reaffirmed: undefined }, 400)
  await api('term.resolve', { ...decision, evidence: '  ' }, 400)
  for (const field of ['revision', 'term_revision', 'customer_revision'])
    await api('term.resolve', { ...decision, [field]: 'wrong-revision' }, 409)
  assert.deepEqual(await disputed.review(), held)

  // Even a scoped customer session has no restore action. Cancellation is
  // independent and defeats both the old form and a newly read staff request.
  const portal = await disputed.portal()
  const { basis } = await (await h.raw(portal, { headers: { accept: 'application/json' } })).json()
  assert.equal((await h.raw(portal, { body: { basis, confirm: 'restore' } })).status, 400)
  assert.deepEqual(await disputed.review(), held)
  const cancelled = await h.raw(portal, { body: { basis, confirm: 'cancel' } })
  assert.equal(cancelled.status, 200)
  assert.equal((await cancelled.json()).end, request.renewal_date)
  const after = await disputed.review()
  assert.ok(after.cancelledAt)
  assert.equal(after.canRestore, false)
  assert.equal((await h.raw('/api/nectar/term.hold', options)).status, 409)
  await api('term.resolve', decision, 409)
  await api('term.resolve', restore(after, staffOnly), 409)

  // Negative control for provenance. The second record models a separately
  // verified instruction. Nectar sees only what the reviewer types in either case.
  for (const sub of [assertion, documented]) await api('term.hold', await sub.request())
  await h.advanceClock('2026-10-24T17:00:00Z')
  const resolutions = []
  for (const sub of [assertion, documented]) {
    const open = await sub.review()
    const evidence = sub === assertion ? staffOnly :
      `Synthetic follow-up on Oct 24, verified separately by staff for ${sub.subscription}: renew on 2027-01-01 for USD 100 for one year.`
    const resolution = keyed(restore(open, evidence), 'resolution-' + open.hold)
    resolutions.push(resolution)
    await loseResponse(h.origin, 'term.resolve', resolution)
    const [row] = (await sub.review()).reviews
    assert.equal(row.id, open.hold)
    assert.equal(row.status, 'restored')
    assert.equal(row.resolver, h.vars.OWNER_EMAIL)
    assert.equal(row.evidence, evidence)
    assert.match(await h.page(sub.page, owner), /Restored on staff attestation/)
    const repeated = await h.raw('/api/nectar/term.resolve', resolution)
    assert.equal(repeated.status, 200)
    assert.equal(repeated.headers.get('idempotent-replayed'), 'true')
    assert.equal((await repeated.json()).paymentAuthority, false)
    assert.equal((await sub.detail()).renewal.terms[0].auto_renew, 1)
  }
  await h.advanceClock('2026-12-02T17:00:00Z')
  await schedule('2026-12-02T17:00:00Z')
  await h.restart('2027-01-01T07:59:59Z')
  assert.equal(await disputed.access('2026-12-31'), true)
  await h.advanceClock('2027-01-01T14:00:00Z')
  await schedule('2027-01-01T14:00:00Z')
  await schedule('2027-01-01T14:01:00Z', '* * * * *')
  const stopped = await disputed.detail()
  assert.equal(stopped.end_date, request.renewal_date)
  assert.equal(stopped.renewal.terms[0].cancelled_at, after.cancelledAt)
  assert.equal(stopped.renewal.terms[0].auto_renew, 0)
  assert.deepEqual(stopped.renewal.events, [])
  assert.deepEqual(stopped.renewal.notices, [])
  assert.deepEqual(stopped.invoices.map(i => i.id), [request.invoice])
  assert.equal(await disputed.access('2027-01-01'), false)
  assert.deepEqual(await receipts(), original)
  assert.deepEqual(await invoice(), paid)
  assert.equal((await disputed.review()).reviews[0].status, 'held')
  for (const sub of [assertion, documented]) {
    const detail = await sub.detail()
    assert.equal(detail.renewal.notices.length, 1)
    assert.deepEqual(detail.renewal.events.map(e => e.kind), ['renew'])
    const next = detail.invoices.filter(i => i.period_start === '2027-01-01')
    assert.deepEqual(next.map(i => [i.status, i.total_cents]), [['issued', 10000]])
    assert.equal((await api('invoices/' + next[0].id)).paidCents, 0)
  }
  const audit = await api('audit')
  for (const resolution of resolutions) {
    assert.equal((await h.raw('/api/nectar/term.resolve', resolution)).status, 409)
    assert.equal(audit.filter(e => e.action === 'term.resolve' && e.subject === resolution.body.subscription).length, 1)
  }
  assert.equal(audit.filter(e => e.action === 'term.hold' && e.subject === disputed.subscription).length, 1)
  assert.equal(audit.filter(e => e.action === 'term.resolve' && e.subject === disputed.subscription).length, 0)
  assert.deepEqual(await api('automatic-collections'), [])
  assert.deepEqual(await api('native-collections'), [])
  console.log('SUB-004 response loss, paid boundary, cancellation and the limits of staff attestation passed')
}

// A code-only undo to the first 0183 build retains the hold but predates
// the queue check. Keep all jobs and business writes off on the older code.
export async function renewalQueuedUndoFlow(h, owner) {
  const base = process.env.NECTAR_BASE_SERVER
  assert.ok(base, 'Supply the original 0183 Worker directory')
  const { api, create, runs, pay } = await workspace(h, owner)
  const sub = await create('drafted'), sibling = await create('clear', undefined, sub.customer)
  const ending = await create('ending')
  const current = await runs('2026-01')
  for (const account of [sub, sibling, ending]) await pay(account, current)
  await api('term.hold', await sibling.request())
  const target = await sub.request(), endingRequest = await ending.request()
  const receipt = () => api('payments/' + target.receipt + '/receipt')
  const original = await receipt()
  // Stage only an unapproved draft, using the disposable Worker clock.
  await h.advanceClock('2027-01-01T08:00:00Z')
  const future = await runs('2027-01')
  assert.deepEqual(future.map(i => i.subscription_id).sort(), [sub.subscription, ending.subscription].sort())
  assert.ok(future.every(i => i.status === 'draft'))
  const invoice = future.find(i => i.subscription_id === sub.subscription).id
  const now = '2026-10-23T17:00:00Z'
  await h.advanceClock(now)
  await api('term.hold', target)
  const held = await sub.review(), detail = await sub.detail()
  assert.equal(held.canRestore, false)
  assert.equal((await sibling.review()).canRestore, true)
  assert.equal(detail.renewal.terms[0].auto_renew, 0)
  const restore = { ...held.target, hold: held.hold, decision: 'restore', confirm: true, customer_reaffirmed: true,
    evidence: 'Synthetic reviewer reports a new instruction for this renewal.' }
  await api('term.resolve', restore, 409)
  assert.match(await h.page(sub.page, owner), /Reconcile queued billing/)
  await h.restart(now, base)
  const prior = await sub.review()
  console.log('Earlier Worker offers restoration with a queued draft:', prior.canRestore)
  assert.deepEqual(prior.reviews, held.reviews)
  assert.deepEqual(await sub.detail(), detail)
  assert.deepEqual(await receipt(), original)
  assert.equal((await api('job-runs')).runs.length, 0)
  await h.restart(now, 'dist/server')
  assert.deepEqual(await sub.review(), held)
  await api('term.resolve', restore, 409)
  // Queued work must never block a hold, cancellation or nonrenewal.
  await api('term.hold', endingRequest)
  const path = await ending.portal()
  const { basis } = await (await h.raw(path, { headers: { accept: 'application/json' } })).json()
  assert.equal((await h.raw(path, { body: { basis, confirm: 'cancel' } })).status, 200)
  const cancelled = await ending.review()
  assert.ok(cancelled.cancelledAt)
  const closed = await api('term.resolve', { ...cancelled.target, hold: cancelled.hold,
    decision: 'nonrenewal', confirm: true, evidence: 'Confirmed portal cancellation.' })
  assert.equal(closed.status, 'nonrenewal')
  assert.equal((await ending.detail()).end_date, endingRequest.renewal_date)
  // Ordinary replacement on this isolated run discards the draft while
  // renewal is still off. No permission transfers to any future invoice.
  assert.deepEqual(await runs('2027-01'), [])
  assert.equal((await api('invoices/' + invoice)).status, 'discarded')
  const fresh = await sub.review()
  assert.equal(fresh.canRestore, true)
  const result = await api('term.resolve', { ...restore, ...fresh.target, hold: fresh.hold,
    evidence: 'Synthetic staff verification after reconciliation for the original Jan 1 renewal.' })
  assert.equal(result.status, 'restored')
  assert.equal(result.paymentAuthority, false)
  await api('invoice.approve', { invoice, acknowledge: true }, 409)
  assert.equal((await sibling.review()).reviews[0].status, 'held')
  assert.deepEqual(await receipt(), original)
  assert.equal((await api('job-runs')).runs.length, 0)
  console.log('SUB-004 queued draft, same-account isolation, retained 0183 undo and reconciliation passed')
}
