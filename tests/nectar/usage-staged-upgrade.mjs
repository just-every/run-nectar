// NECTAR_BASE_SERVER and NECTAR_INTERMEDIATE_SERVER point to the built
// v0.1.48 and v0.1.49 server directories. Use the current build in dist.
// node tests/nectar/sanity.mjs --clause usage-staged-upgrade stagedUsageFlow
import assert from 'node:assert/strict'
import { applyPolicy } from './policy-helper.mjs'
import { harnessOptions as upgrade } from './usage-replay-upgrade.mjs'

export const businessTimezone = 'UTC'
export function harnessOptions() {
  assert.ok(process.env.NECTAR_INTERMEDIATE_SERVER)
  return { ...upgrade(), localTime: '2020-04-01T12:00:00Z' }
}

const held = invoice => invoice.exceptions.some(e => e.code === 'usage_debit_held')
const evidence = i => [i.number, i.source_fingerprint, i.calculation, i.lines, i.credits, i.total_cents]
const sum = rows => rows.reduce((n, r) => n + r.amount_cents, 0)

export async function stagedUsageFlow(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  const read = id => api('invoices/' + id)
  const policy = disposition => applyPolicy(h, owner, 'usage.correction.policy', { disposition })
  await applyPolicy(h, owner, 'tax.declare', { tax_jurisdiction: 'CA', tax_mode: 'flat_rate', tax_rate: '10', tax_note: 'Capacity' })
  await api('tax.review', { revision: (await api('business')).revision })
  await policy('correcting_invoice')
  const source = await api('meter.create', { code: 'levels', name: 'Levels', unit_label: 'units' })
  const cases = {}
  for (const name of ['draft', 'refreshed', 'approved', 'pending', 'queued', 'accepted', 'mixed', 'valid', 'clean']) {
    const customer = (await api('customer.create', { external_id: name, name, billing_email: name + '@example.test' })).id
    const event = (id, quantity, day) => ({ event_id: name + '-' + id, customer: name, quantity, meter: source.code,
      occurred_at: day + 'T00:00:00Z', properties: { resource: 'one' } })
    await api('usage.submit', { events: [event('opening', '6', '2019-12-20'), event('rise', '14', '2020-01-16')] })
    cases[name] = { customer, name, opening: name + '-opening', late: event('late', '10', '2020-01-31'),
      increase: event('increase', '15', '2020-01-31'), issued: [] }
  }
  const all = Object.values(cases)
  const { draft, refreshed, approved, pending, queued, accepted, mixed, valid, clean } = cases
  const { request } = await api('meter.prepare', { code: 'capacity', name: 'Capacity', unit_label: 'units', source_meter: source.id,
    definition: { aggregation: 'time_weighted', entity_property: 'resource', time_unit: 'month' } })
  for (const period of ['2019-11', '2019-12', '2020-01']) await api('meter.preview', { request, customer: draft.customer, period })
  const metric = await api('meter.activate', { request })
  const product = (await api('product.create', { code: 'capacity', name: 'Capacity' })).id
  const price = (await api('price.create', { product, kind: 'unit', meter: metric.id, unit_amount: '2', taxable: true })).id
  for (const c of all) {
    const { id: subscription } = await api('subscription.create', { customer: c.customer, start_date: '2020-01-01', price: [price] })
    c.range = { subscription, from_period: '2020-01', through_period: '2020-02', void_event_ids: [], add_event_ids: [] }
  }
  const run = async period => api('runs/' + (await api('billrun.prepare', { period })).id)
  const bill = (batch, c) => batch.invoices.find(i => i.customer_id === c.customer)
  const prepare = (c, args, status) => api('usage.correction.prepare', { ...c.range, reason: 'Capacity', explanation: 'We checked capacity.', ...args }, status)
  const approve = (correction, status) => api('usage.correction.decide', { correction, decision: 'approved' }, status)
  const history = c => api('usage/corrections?subscription=' + c.range.subscription)
  const replay = c => api('usage.correction.preview', c.range)
  const page = c => h.page('/app/usage/replay?subscription=' + c.range.subscription, owner)
  for (const period of ['2020-01', '2020-02']) {
    const batch = await run(period)
    await api('invoice.approve', { run: batch.id, acknowledge: true })
    await api('invoice.finalise', { run: batch.id })
    for (const c of all) c.issued.push(bill(batch, c).id)
  }
  for (const c of all.filter(c => c !== clean)) {
    c.removal = (await prepare(c, { void_event_ids: [c.opening] })).id
    await approve(c.removal)
  }
  for (const c of [draft, refreshed, approved, pending, queued, accepted, mixed, valid]) {
    if (c === queued) await policy('next_invoice')
    const additions = c === valid ? [] : [c.opening]
    if (c === valid || c === mixed) {
      await api('usage.submit', { events: [c.increase] })
      additions.push(c.increase.event_id)
    }
    const proposal = await prepare(c, { add_event_ids: additions })
    c.correction = proposal.id
    if (c !== pending) c.target = (await approve(proposal.id)).invoice
  }
  // A legitimate debit followed by a void has its own matching credit.
  // Dropping that debit too would give the customer the same relief twice.
  await approve((await prepare(valid, { void_event_ids: [valid.increase.event_id] })).id)
  await h.restart(undefined, process.env.NECTAR_INTERMEDIATE_SERVER)
  await policy('correcting_invoice')
  for (const c of [approved, accepted]) {
    await api('usage.submit', { events: [c.late] })
    const change = await prepare(c, { add_event_ids: [c.late.event_id] })
    assert.deepEqual(change.plan.periods.map(p => p.totalCents), [-29, -880])
    await approve(change.id)
    assert.equal((await replay(c)).delta.totalCents, 0)
  }
  refreshed.target = (await api('invoice.correction.refresh', { invoice: refreshed.target })).id
  const old = await run('2020-03')
  assert.deepEqual([bill(old, queued).total_cents, bill(old, queued).exceptions, bill(old, accepted).total_cents], [3719, [], 2839])
  for (const invoice of [approved.target, bill(old, accepted).id, bill(old, clean).id]) await api('invoice.approve', { invoice })
  for (const c of [approved, accepted]) c.originals = await Promise.all(c.issued.map(async id => evidence(await read(id))))
  await api('report.schedule', { enabled: true, day: 1 })
  const reportTick = '/cdn-cgi/local/scheduled?time=' + Date.parse('2020-04-01T14:00:00Z') + '&cron=' + encodeURIComponent('0 14 * * *')
  assert.equal((await h.raw(reportTick)).status, 200)
  const delivery = (await api('report-schedule')).deliveries.find(d => d.period === '2020-03')
  const savedReport = await api('report-deliveries/' + delivery.id)
  // Round each entire January line before subtracting the void-free charge.
  // The mixed line includes the opening and the Jan 31 increase together.
  const january = (opening, last) => Math.round(200 * (15 * opening + 15 * 14 + last) / 31)
  const debit = (opening, last) => january(opening, last) - january(0, 14) + 200 * (last - 14)
  assert.equal(savedReport.reports.find(r => r.metric === 'unbilled').pendingCorrectionCents,
    2 * debit(6, 14) + debit(6, 15) + debit(0, 15))
  await h.restart(undefined, 'dist/server')
  await api('access.give', { email: 'reviewer@example.test', name: 'Reviewer', role: 'accountant' })
  const reviewer = await h.signIn('reviewer@example.test', { requested: true })
  const snapshot = async () => [await api('audit'), await api('number-register'), h.mails.length]
  const before = await snapshot()
  const pendingPage = await page(pending)
  assert.ok(pendingPage.match(/role="alert">[^<]+/g)?.some(alert => alert.includes(pending.opening)))
  assert.ok(!pendingPage.includes('name="decision" value="approved"'))
  let heldTitle
  assert.equal((await approve(pending.correction, 409)).error, 'correction_event_already_voided')
  await api('usage.correction.authorize', { correction: pending.correction }, 409)
  for (const c of [draft, refreshed, approved, queued, accepted, mixed]) {
    const invoice = c.target ?? bill(old, c).id
    const saved = await read(invoice)
    assert.ok(held(saved))
    const detail = await h.page('/app/invoices/' + invoice, owner)
    assert.ok(detail.includes('/app/usage/replay?subscription=' + c.range.subscription))
    for (const action of ['invoice.approve', 'invoice.finalise', 'invoice.correction.refresh']) {
      assert.ok(!detail.includes('/app/do/' + action))
    }
    if (c === queued) {
      const message = saved.exceptions.find(e => e.code === 'usage_debit_held').message
      heldTitle = [...detail.matchAll(/<strong>([^<]+)<\/strong><span>([^<]+)<\/span>/g)].find(m => m[2] === message)?.[1]
      assert.ok(heldTitle)
    }
    if (c.target) await api('invoice.correction.refresh', { invoice }, 409)
    if (saved.status === 'approved') assert.equal((await api('invoice.finalise', { invoice }, 409)).error, 'usage_debit_held')
    else assert.equal((await api('invoice.approve', { invoice, acknowledge: true }, 409)).error, 'blocking_exception')
    const record = (await history(c)).find(r => r.id === c.correction)
    const [debit] = record.stagedDebits
    assert.deepEqual((await replay(c)).heldDebits, record.stagedDebits)
    assert.deepEqual(debit.voids, [{ event: c.opening, correction: c.removal }])
    assert.equal(debit.target, c.target)
    const review = await page(c)
    assert.ok(review.includes('href="#correction-' + c.correction + '"'))
    assert.ok(review.includes('href="#correction-' + c.removal + '">' + c.opening + '</a>'))
    if (c === mixed) {
      assert.ok(record.stagedDebits.every(d => d.reviewBasis === null))
      assert.ok(!review.includes('/app/do/usage.correction.retire'))
    } else {
      assert.deepEqual([debit.subtotalCents, debit.taxCents, debit.totalCents], [581, 58, 639])
      assert.ok(review.includes(debit.reviewBasis))
      c.retire = { adjustment: debit.id, review_basis: debit.reviewBasis }
      await h.api('usage.correction.retire', reviewer, c.retire, 403)
    }
    await api('usage.correction.retire', { adjustment: debit.id, review_basis: 'incorrect' }, 409)
  }
  assert.equal((await prepare(queued, { void_event_ids: ['queued-rise'] }, 409)).error, 'usage_debit_held')
  assert.deepEqual(await snapshot(), before)
  const result = await api('invoice.finalise', { run: old.id })
  assert.equal(result.issued.length, 1)
  assert.deepEqual(result.refused, [{ invoice: bill(old, accepted).id, reason: 'usage_debit_held' }])
  assert.equal((await read(bill(old, clean).id)).status, 'issued')
  const unbilled = c => api('reports/unbilled?period=2020-03&customer=' + c.customer)
  assert.equal((await unbilled(queued)).pendingCorrectionCents, 0)
  assert.equal((await unbilled(valid)).pendingCorrectionCents, 207)
  const automation = await api('invoice.automation.prepare', { enabled: true, hour: 6 })
  await api('invoice.automation.decide', { request: automation.request, decision: 'approved', confirm_single: true })
  const tick = async instant => {
    await h.restart(instant)
    assert.equal((await h.raw('/cdn-cgi/local/scheduled?time=' + Date.parse(instant) + '&cron=' + encodeURIComponent('* * * * *'))).status, 200)
  }
  await tick('2020-04-01T19:00:00Z')
  const evening = await h.page('/app/billing', owner)
  assert.ok(evening.split('</tr>').some(row => row.includes(queued.customer) && row.includes(heldTitle)))
  await tick('2020-04-02T06:00:00Z')
  const march = async () => api('runs/' + (await api('runs')).find(r => r.period === '2020-03' && r.kind === 'recurring').id)
  const fresh = await march()
  for (const [c, level] of [[queued, 14], [accepted, 10], [mixed, 15]]) {
    const i = bill(fresh, c)
    assert.ok(held(i))
    assert.deepEqual([i.status, i.total_cents], ['draft', 200 * level + 20 * level])
    assert.ok(!(await read(i.id)).lines.some(l => l.kind === 'usage_correction'))
  }
  const legitimate = await read(bill(fresh, valid).id)
  assert.deepEqual([legitimate.status, legitimate.total_cents, legitimate.balanceCents], ['issued', 3307, 3080])
  assert.equal((await unbilled(valid)).pendingCorrectionCents, 0)
  assert.equal(bill(fresh, pending).status, 'draft')
  await api('usage.correction.decide', { correction: pending.correction, decision: 'rejected' })
  const [, numbers, messages] = await snapshot()
  await h.submit('usage.correction.retire', owner, approved.retire)
  await api('usage.correction.retire', accepted.retire)
  await h.restart()
  for (const c of [approved, accepted]) {
    await api('usage.correction.retire', c.retire, 409)
    const retired = (await history(c)).find(r => r.id === c.correction).stagedDebits[0]
    assert.ok(retired.retiredAt && !retired.reviewBasis)
    const reviewed = await page(c)
    assert.ok(reviewed.includes('href="#correction-' + c.correction + '"'))
    assert.ok(!reviewed.includes('/app/do/usage.correction.retire'))
    assert.equal((await replay(c)).heldDebits, undefined)
    assert.deepEqual(await Promise.all(c.issued.map(async id => evidence(await read(id)))), c.originals)
  }
  assert.equal((await read(approved.target)).status, 'discarded')
  assert.deepEqual((await snapshot()).slice(1), [numbers, messages])
  await api('invoice.approve', { invoice: bill(fresh, accepted).id, acknowledge: true }, 409)
  const renewed = await run('2020-03')
  await api('invoice.approve', { run: renewed.id, acknowledge: true })
  await api('invoice.finalise', { run: renewed.id })
  await h.restart()
  for (const c of [queued, mixed]) assert.equal(bill(await march(), c).status, 'draft')
  const issued = await read(bill(renewed, accepted).id)
  assert.deepEqual([issued.status, issued.total_cents], ['issued', 2200])
  accepted.issued.push(issued.id)
  // A dedicated debit holds only its own draft. Its regular March bill
  // has already issued at level 14. Correct the genuine reading *after*
  // retirement here, and compare with the earlier, superseding replay.
  assert.equal(bill(fresh, draft).status, 'issued')
  draft.issued.push(bill(fresh, draft).id)
  await api('usage.correction.retire', draft.retire)
  await api('usage.submit', { events: [draft.late] })
  const genuine = await prepare(draft, { through_period: '2020-03', add_event_ids: [draft.late.event_id] })
  assert.deepEqual(genuine.plan.periods.map(p => p.totalCents), [-29, -880, -880])
  await approve(genuine.id)
  await h.restart('2020-06-01T12:00:00Z')
  for (const period of ['2020-04', '2020-05']) {
    const batch = await run(period)
    for (const c of [draft, accepted]) {
      const invoice = bill(batch, c)
      assert.deepEqual([invoice.subtotal_cents, invoice.tax_cents, invoice.total_cents], [2000, 200, 2200])
      await api('invoice.approve', { invoice: invoice.id, acknowledge: true })
      await api('invoice.finalise', { invoice: invoice.id })
      c.issued.push(invoice.id)
    }
  }
  await h.restart()
  for (const c of [draft, accepted]) {
    const months = await Promise.all(c.issued.map(read))
    const net = months.map(i => i.total_cents - sum(i.credits))
    assert.deepEqual(net, [1561, 2200, 2200, 2200, 2200])
    assert.equal(net.reduce((a, b) => a + b), 10361)
    assert.equal((await api('usage.correction.preview', { ...c.range, through_period: '2020-05' })).delta.totalCents, 0)
  }
  assert.deepEqual(await api('report-deliveries/' + delivery.id), savedReport)
  const decisions = (await api('audit')).filter(e => e.action === 'usage.correction.retire')
  assert.deepEqual(decisions.map(d => d.subject).sort(), [approved, accepted, draft].map(c => c.retire.adjustment).sort())
  console.log('USE-004 staged debits held across upgrade, scheduled issue and replay. Reviewed net through May 10361.')
}
