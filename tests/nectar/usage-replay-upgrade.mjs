// Build v0.1.48 separately and pass its dist/server in NECTAR_BASE_SERVER.
// node tests/nectar/sanity.mjs --clause usage-replay-upgrade retainedUsageFlow
// node tests/nectar/sanity.mjs --clause usage-replay-upgrade retainedAllocationFlow
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyPolicy } from './policy-helper.mjs'

export const businessTimezone = 'UTC'
export function harnessOptions() {
  const serverDirectory = process.env.NECTAR_BASE_SERVER
  assert.ok(serverDirectory, 'Supply a built Worker that still allowed the voided opening event to be added again')
  const persistence = mkdtempSync(join(tmpdir(), 'nectar-usage-upgrade-'))
  process.once('exit', () => rmSync(persistence, { recursive: true, force: true }))
  return { persistence, serverDirectory }
}

const evidence = invoice => [invoice.number, invoice.source_fingerprint, invoice.issued_at, invoice.calculation,
  invoice.lines, invoice.subtotal_cents, invoice.tax_cents, invoice.total_cents]
const sum = (rows, field) => rows.reduce((n, row) => n + row[field], 0)
const delta = (subtotalCents, taxCents) => ({ subtotalCents, taxCents, totalCents: subtotalCents + taxCents })

export async function retainedUsageFlow(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  const policy = disposition => applyPolicy(h, owner, 'usage.correction.policy', { disposition })
  await applyPolicy(h, owner, 'tax.declare', { tax_jurisdiction: 'CA', tax_mode: 'flat_rate', tax_rate: '10', tax_note: 'Capacity' })
  await api('tax.review', { revision: (await api('business')).revision })
  await policy('correcting_invoice')
  const source = await api('meter.create', { code: 'levels', name: 'Levels', unit_label: 'units' })
  const cases = []
  for (const name of ['hand', 'open', 'partial', 'pending', 'february', 'outage', 'part', 'split', 'mixed',
    'new-note', 'goodwill', 'next-hand', 'next-open', 'next-unrelated']) {
    const customer = (await api('customer.create', { external_id: name, name, billing_email: name + '@example.test' })).id
    const event = (id, quantity, day) => ({ event_id: name + '-' + id, customer: name, quantity, meter: source.code,
      occurred_at: day + 'T00:00:00Z', properties: { resource: 'one' } })
    await api('usage.submit', { events: [event('opening', '6', name === 'february' ? '2019-12-20' : '2019-12-31'), event('rise', '14', '2020-01-16')] })
    cases.push({ customer, name, issued: [], next: name.startsWith('next-'), late: event('late', '10', '2020-01-31') })
  }
  const request = await api('meter.prepare', { code: 'capacity', name: 'Capacity', unit_label: 'units', source_meter: source.id,
    definition: { aggregation: 'time_weighted', entity_property: 'resource', time_unit: 'month' } })
  for (const period of ['2019-11', '2019-12', '2020-01']) await api('meter.preview', { request: request.request, customer: cases[0].customer, period })
  const metric = await api('meter.activate', { request: request.request })
  const product = (await api('product.create', { code: 'capacity', name: 'Capacity' })).id
  const price = (await api('price.create', { product, kind: 'unit', meter: metric.id, unit_amount: '2', taxable: true })).id
  for (const c of cases) {
    const { id: subscription } = await api('subscription.create', { customer: c.customer, start_date: '2020-01-01', price: [price] })
    c.range = { subscription, from_period: '2020-01', through_period: '2020-02', void_event_ids: [], add_event_ids: [] }
  }
  const read = id => api('invoices/' + id)
  async function issue(c, invoice) {
    await api('invoice.approve', { invoice, acknowledge: true })
    await api('invoice.finalise', { invoice })
    const issued = await read(invoice)
    c.issued.push(issued)
    return issued
  }
  async function month(period) {
    const run = await api('billrun.prepare', { period })
    const { invoices } = await api('runs/' + run.id)
    for (const c of cases) await issue(c, invoices.find(i => i.customer_id === c.customer).id)
  }
  const preview = (c, args = {}, status) => api('usage.correction.preview', { ...c.range, ...args }, status)
  const prepare = (c, args, status) => api('usage.correction.prepare', { ...c.range, reason: 'Capacity', explanation: 'We checked the capacity readings.', ...args }, status)
  const approve = (correction, review_basis, status) => api('usage.correction.decide', { correction, review_basis, decision: 'approved' }, status)
  const reject = correction => api('usage.correction.decide', { correction, decision: 'rejected' })
  const credit = (c, amount, bill = c.carrier) => api('credit.issue', { invoice: bill.id, amount, reason: 'Adjustment' })
  await month('2020-01')
  await month('2020-02')
  for (const c of cases) {
    assert.deepEqual(c.issued.map(i => i.total_cents), [2229, 3080])
    const removal = await prepare(c, { void_event_ids: [c.name + '-opening'] })
    assert.deepEqual(removal.plan.delta, delta(-581, -58))
    await approve(removal.id)
    c.void = removal.id
  }
  for (const c of cases) {
    if (c.name === 'next-hand') await policy('next_invoice')
    const duplicate = await prepare(c, { add_event_ids: [c.name + '-opening'] })
    assert.deepEqual(duplicate.plan.delta, delta(581, 58))
    c.duplicate = duplicate.id
    const result = await approve(duplicate.id)
    if (!c.next) c.carrier = await issue(c, result.invoice)
  }
  await month('2020-03')
  await policy('correcting_invoice')
  for (const c of cases) {
    if (c.next) c.carrier = c.issued.at(-1)
    assert.equal(c.carrier.total_cents, c.next ? 3719 : 639)
    assert.equal(c.carrier.lines.find(l => l.evidence.correction === c.duplicate).amount_cents, 581)
    c.range.through_period = '2020-03'
    if (c.name.endsWith('hand') || c.name.endsWith('unrelated')) c.note = await credit(c, '6.39')
    if (c.name === 'partial') c.note = await credit(c, '2.20')
    const elsewhere = { february: '6.39', outage: '6.39', part: '2.20', split: '2.20', mixed: '10.00' }
    if (elsewhere[c.name]) c.note = await credit(c, elsewhere[c.name], c.issued[1])
    if (c.name === 'split') c.second = await credit(c, '4.19', c.issued.at(-1))
    assert.deepEqual((await preview(c)).delta, delta(-581, -58), 'Old empty replay would reverse even an already credited line')
    await api('usage.submit', { events: [c.late] })
    c.change = { add_event_ids: [c.late.event_id] }
    if (c.name === 'pending') c.pending = await prepare(c, c.change)
  }
  await h.restart(undefined, 'dist/server')
  for (const c of cases) {
    if (c.name === 'next-hand') await policy('next_invoice')
    if (c.pending) {
      assert.equal((await approve(c.pending.id, c.pending.basis, 409)).error, 'correction_stale')
      await reject(c.pending.id)
    }
    const empty = await preview(c)
    assert.deepEqual(empty.delta, c.note ? delta(0, 0) : delta(-581, -58))
    const [charge] = empty.review.charges
    assert.deepEqual([charge.original, charge.invoice, charge.correction, charge.nextInvoice], [c.issued[0].id, c.carrier.id, c.duplicate, c.next])
    assert.deepEqual(charge.voids, [{ event: c.name + '-opening', correction: c.void }])
    assert.equal((await preview(c, { add_event_ids: [c.name + '-opening'] }, 409)).error, 'correction_event_already_voided')
    assert.equal(empty.review.customer, c.customer)
    assert.deepEqual(empty.review.bills.map(i => i.id).sort(), c.issued.map(i => i.id).sort())
    assert.deepEqual(empty.review.linkedCredits.map(n => [n.kind, n.totalCents]), [['usage correction', 639]])
    const unrelated = c.name === 'next-unrelated' || c.name === 'outage'
    const choice = note => note.credit + ':' + (unrelated ? 'unrelated' : charge.id)
    if (c.note) {
      assert.equal(empty.review.required, true)
      assert.deepEqual(empty.review.credits.map(n => n.number).sort(), [c.note, c.second].filter(Boolean).map(n => n.number).sort())
      assert.equal(charge.outstandingCents, null)
      assert.equal((await preview(c, { credit_review: [empty.review.linkedCredits[0].id + ':unrelated'] }, 409)).error, 'invalid_duplicate_credit_review')
      assert.equal((await prepare(c, c.change, 409)).error, 'duplicate_credit_review_required')
      for (const answers of [[choice(c.note), choice(c.note)], [c.note.credit + ':unknown'], ['foreign:unrelated']]) {
        assert.equal((await prepare(c, { ...c.change, credit_review: answers }, 409)).error, 'invalid_duplicate_credit_review')
      }
      c.change.credit_review = [choice(c.note)]
      if (c.second) {
        assert.equal((await preview(c, c.change)).review.required, true)
        c.change.credit_review.push(choice(c.second))
      }
      const form = new URLSearchParams({ ...c.range, add_ids: c.late.event_id })
      const page = async () => (await h.raw('/app/usage/replay', { cookie: owner, form })).text()
      const review = await page()
      assert.ok(review.includes(c.note.number) && review.includes(c.carrier.number) && review.includes('name="credit_review"') && review.includes(choice(c.note)))
      assert.ok(!review.includes('/app/do/usage.correction.prepare'))
      if (c.name === 'mixed') {
        const target = choice(c.note), other = c.note.credit + ':unrelated'
        const first = target + ':581:58'
        assert.equal((await prepare(c, c.change, 409)).error, 'duplicate_credit_exceeds_charge')
        const held = await preview(c, { credit_review: [first] })
        assert.deepEqual(held.review.credits[0].unresolved, delta(328, 33))
        assert.equal(held.review.charges[0].outstandingCents, null)
        assert.equal((await prepare(c, { ...c.change, credit_review: [first] }, 409)).error, 'duplicate_credit_review_required')
        for (const answers of [[first, first], [first, other + ':328:34'], [first, other + ':329:32'],
          [target + ':1.5:0'], [target + ':0:0'], [target + ':-1:0'], [target, other + ':1:0'], [cases[0].note.credit + ':unrelated']]) {
          assert.equal((await prepare(c, { ...c.change, credit_review: answers }, 409)).error, 'invalid_duplicate_credit_review')
        }
        assert.equal((await preview(c, { credit_review: [target + ':580:59', other + ':329:32'] }, 409)).error, 'duplicate_credit_exceeds_charge')
        assert.ok(review.includes('name="part_target" value="' + target + '"') && review.includes('name="part_tax"') && review.includes(c.issued[1].number))
        for (const [id, subtotal, tax] of [[target, '5.81', '0.58'], [other, '3.28', '0.33']]) {
          form.append('part_target', id)
          form.append('part_subtotal', subtotal)
          form.append('part_tax', tax)
        }
        c.change.credit_review = [first, other + ':328:33']
        const reviewed = await page()
        assert.ok(reviewed.includes(other) && /<p>[^<]+\$3\.28[^<]+\$0\.33[^<]*<\/p>/.test(reviewed))
        for (const answer of c.change.credit_review) assert.ok(reviewed.includes('name="credit_review" value="' + answer + '"'))
      } else for (const answer of c.change.credit_review) form.append('credit_review', answer)
      assert.ok((await page()).includes('/app/do/usage.correction.prepare'))
    }
    if (c.name === 'goodwill') {
      const stale = await prepare(c, c.change)
      await api('balance.goodwill', { customer: c.customer, amount: '6.39', reason: 'Adjustment' })
      assert.equal((await approve(stale.id, stale.basis, 409)).error, 'correction_stale')
      await reject(stale.id)
      const held = await preview(c)
      const [grant] = held.review.otherRelief
      assert.equal(grant.kind, 'goodwill')
      assert.equal(held.review.required, true)
      assert.equal((await prepare(c, c.change, 409)).error, 'duplicate_credit_review_required')
      assert.equal((await preview(c, { credit_review: [grant.id + ':' + charge.id] }, 409)).error, 'invalid_duplicate_credit_review')
      c.change.credit_review = [grant.id + ':unrelated']
      const reviewed = await prepare(c, c.change)
      await api('balance.apply', { invoice: c.carrier.id })
      assert.equal((await approve(reviewed.id, reviewed.basis, 409)).error, 'correction_stale')
      await reject(reviewed.id)
      assert.deepEqual((await preview(c)).review.otherRelief.map(g => g.appliedCents), [639])
    }
    if (c.name === 'partial' || c.name === 'pending' || c.name === 'new-note') {
      const stale = await prepare(c, c.change)
      const note = await credit(c, c.note ? '1.10' : '6.39', c.name === 'new-note' ? c.issued[1] : c.carrier)
      const before = [await api('number-register'), await api('audit'), h.mails.length]
      assert.equal((await api('usage.correction.authorize', { correction: stale.id, review_basis: stale.basis }, 409)).error, 'correction_stale')
      assert.equal((await approve(stale.id, stale.basis, 409)).error, 'correction_stale')
      assert.deepEqual([await api('number-register'), await api('audit'), h.mails.length], before)
      await reject(stale.id)
      c.change.credit_review = [...(c.change.credit_review ?? []), choice(note)]
    }
    const late = await preview(c, c.change)
    const remaining = c.name === 'partial' ? 309 : c.name === 'part' ? 419 :
      c.name.endsWith('open') || unrelated || c.name === 'goodwill' ? 639 : 0
    const expected = { 0: delta(-1626, -163), 309: delta(-1907, -191), 419: delta(-2007, -201), 639: delta(-2207, -221) }[remaining]
    assert.equal(late.review.charges[0].outstandingCents, remaining)
    assert.deepEqual(late.delta, expected)
    let proposal
    if (c.name === 'hand') {
      await h.submit('usage.correction.prepare', owner, { subscription: c.range.subscription, from_period: '2020-01',
        through_period: '2020-03', void_ids: '', add_ids: c.late.event_id, credit_review: c.change.credit_review,
        reason: 'Capacity', explanation: 'We checked the capacity readings.' })
      proposal = (await api('usage/corrections?subscription=' + c.range.subscription)).find(p => p.status === 'pending')
      assert.ok(proposal)
    } else proposal = await prepare(c, c.change)
    assert.deepEqual(proposal.plan.delta, expected)
    assert.deepEqual(proposal.plan.review, late.review)
    assert.deepEqual(proposal.plan.periods.map(p => p.totalCents), [-29 - remaining, -880, -880])
    assert.equal((await approve(proposal.id, undefined, 409)).error, 'confirm_duplicate_credit_review')
    assert.equal((await approve(proposal.id, 'wrong', 409)).error, 'confirm_duplicate_credit_review')
    assert.ok((await h.page('/app/usage/replay?subscription=' + c.range.subscription, owner)).includes('name="review_basis"'))
    const sent = h.mails.length
    if (c.name === 'hand') {
      await h.submit('usage.correction.decide', owner, { correction: proposal.id, decision: 'approved', review_basis: proposal.basis })
    } else await approve(proposal.id, proposal.basis)
    assert.equal((await approve(proposal.id, proposal.basis, 409)).error, 'correction_already_decided')
    assert.equal(h.mails.length, sent + 1)
    assert.deepEqual((await preview(c)).delta, delta(0, 0))
    assert.equal((await preview(c)).review, undefined)
    assert.equal((await prepare(c, c.change, 409)).error, 'correction_addition_already_billed')
    const invoices = await Promise.all(c.issued.map(i => read(i.id)))
    assert.deepEqual(invoices.map(evidence), c.issued.map(evidence))
    const notes = invoices.flatMap(i => i.credits)
    const carried = sum((await api('customers/' + c.customer)).ledger.carriedUsageCredits, 'availableCents')
    // January has 15 days at 14 and one at 10. Round each month's line,
    // then tax, independently of the replay and outstanding-balance views.
    const months = [Math.round(200 * (15 * 14 + 10) / 31), 2000, 2000]
    const subtotal = months.reduce((a, b) => a + b) - (unrelated ? 581 : c.name === 'mixed' ? 328 : 0)
    const tax = months.reduce((n, v) => n + Math.round(v / 10), 0) - (unrelated ? 58 : c.name === 'mixed' ? 33 : 0)
    assert.equal(sum(invoices, 'subtotal_cents') - sum(notes, 'subtotal_cents'), subtotal)
    assert.equal(sum(invoices, 'tax_cents') - sum(notes, 'tax_cents'), tax)
    assert.equal(sum(invoices, 'total_cents') - sum(notes, 'amount_cents'), subtotal + tax)
    assert.equal(sum(invoices, 'balanceCents') - carried, subtotal + tax - (c.name === 'goodwill' ? 639 : 0))
    c.net = subtotal + tax
    assert.equal(late.review.totals.netCents + expected.totalCents, c.net)
    assert.equal(carried, c.next ? -expected.totalCents : 0)
    c.carried = carried
    console.log('USE-004 retained', c.name, { subtotal, tax, net: subtotal + tax, carried })
  }
  for (const period of ['2020-04', '2020-05']) {
    await month(period)
    for (const c of cases) {
      const next = c.issued.at(-1), applied = Math.min(c.carried, 2200)
      assert.deepEqual([next.subtotal_cents, next.tax_cents, next.total_cents], [2000, 200, 2200])
      assert.equal(sum(next.carriedApplications, 'amount_cents'), applied)
      assert.equal(next.balanceCents, 2200 - applied)
      c.carried -= applied
      c.net += 2200
      const invoices = await Promise.all(c.issued.map(i => read(i.id)))
      assert.equal(sum(invoices, 'total_cents') - sum(invoices.flatMap(i => i.credits), 'amount_cents'), c.net)
      assert.equal(sum((await api('customers/' + c.customer)).ledger.carriedUsageCredits, 'availableCents'), c.carried)
    }
  }
  assert.ok(cases.every(c => c.carried === 0), 'April and May exhausted the credits exactly once')
}

// One re-addition affects January and February. Another subscription on the
// same account competes for the same note. Only an approval uses its cents.
export async function retainedAllocationFlow(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  await applyPolicy(h, owner, 'tax.declare', { tax_jurisdiction: 'CA', tax_mode: 'flat_rate', tax_rate: '10', tax_note: 'Capacity' })
  await api('tax.review', { revision: (await api('business')).revision })
  await applyPolicy(h, owner, 'usage.correction.policy', { disposition: 'correcting_invoice' })
  const customer = (await api('customer.create', { external_id: 'shared', name: 'Shared', billing_email: 'shared@example.test' })).id
  const prepare = (range, change, status) => api('usage.correction.prepare', {
    ...range, reason: 'Capacity', explanation: 'We checked your readings.', ...change,
  }, status)
  const approve = (p, status) => api('usage.correction.decide', { correction: p.id, review_basis: p.basis, decision: 'approved' }, status)
  async function issue(invoice) {
    await api('invoice.approve', { invoice, acknowledge: true })
    await api('invoice.finalise', { invoice })
    return api('invoices/' + invoice)
  }
  const subscriptions = []
  for (const code of ['first', 'second']) {
    const source = await api('meter.create', { code, name: code, unit_label: 'units' })
    const month = code === 'first' ? '02' : '01'
    const event = (id, quantity, day) => ({ event_id: code + id, customer: 'shared', quantity, meter: code,
      occurred_at: day + 'T00:00:00Z', properties: { resource: code } })
    await api('usage.submit', { events: [event('opening', '6', '2019-12-20'), event('rise', '14', '2020-' + month + '-16')] })
    const { request } = await api('meter.prepare', { code: code + 'capacity', name: code, unit_label: 'units', source_meter: source.id,
      definition: { aggregation: 'time_weighted', entity_property: 'resource', time_unit: 'month' } })
    for (const period of ['2019-12', '2020-01', '2020-02']) await api('meter.preview', { request, customer, period })
    const meter = (await api('meter.activate', { request })).id
    const product = (await api('product.create', { code, name: code })).id
    const price = (await api('price.create', { product, kind: 'unit', meter, unit_amount: '2', taxable: true })).id
    const { id: subscription } = await api('subscription.create', { customer, start_date: '2020-01-01', price: [price] })
    subscriptions.push({ code, range: { subscription, from_period: '2020-01', through_period: '2020-02' },
      late: event('late', '10', code === 'first' ? '2020-02-29' : '2020-01-31'), issued: [] })
  }
  const [first, second] = subscriptions
  for (const period of ['2020-01', '2020-02']) {
    const run = await api('billrun.prepare', { period })
    const { invoices } = await api('runs/' + run.id)
    for (const s of subscriptions) s.issued.push(await issue(invoices.find(i => i.subscription_id === s.range.subscription).id))
  }
  for (const s of subscriptions) {
    await approve(await prepare(s.range, { void_event_ids: [s.code + 'opening'] }))
    const duplicate = await approve(await prepare(s.range, { add_event_ids: [s.code + 'opening'] }))
    s.issued.push(await issue(duplicate.invoice))
  }
  await api('usage.submit', { events: subscriptions.map(s => s.late) })
  await h.restart(undefined, 'dist/server')
  const earlier = await prepare(first.range, { add_event_ids: [first.late.event_id] })
  // Neither the original bill, the duplicate carrier nor any bill in this
  // subscription's replay changes. Only the other subscription gets a note.
  const { credit } = await api('credit.issue', { invoice: second.issued[1].id, amount: '6.39', reason: 'Adjustment' })
  assert.equal((await api('usage.correction.authorize', { correction: earlier.id, review_basis: earlier.basis }, 409)).error, 'correction_stale')
  assert.equal((await approve(earlier, 409)).error, 'correction_stale')
  await api('usage.correction.decide', { correction: earlier.id, decision: 'rejected' })
  const preview = s => api('usage.correction.preview', s.range)
  const [a, b] = await Promise.all(subscriptions.map(preview))
  assert.deepEqual(a.review.charges.map(c => c.totalCents), [1320, 682])
  assert.deepEqual(a.review.credits.map(c => c.invoice), [second.issued[1].id])
  assert.deepEqual(a.review.credits[0].eligible, a.review.charges.map(c => c.id))
  const [jan, feb] = a.review.charges
  const competing = { add_event_ids: [second.late.event_id], credit_review: [credit + ':' + b.review.charges[0].id] }
  const waiting = await prepare(second.range, competing)
  const winner = await prepare(first.range, { add_event_ids: [first.late.event_id],
    credit_review: [credit + ':' + jan.id + ':381:38', credit + ':' + feb.id + ':200:20'] })
  assert.deepEqual(winner.plan.review.charges.map(c => c.outstandingCents), [901, 462])
  await approve(winner)
  const count = h.mails.length
  assert.equal((await approve(waiting, 409)).error, 'correction_stale')
  await api('usage.correction.decide', { correction: waiting.id, decision: 'rejected' })
  assert.equal((await prepare(second.range, competing, 409)).error, 'invalid_duplicate_credit_review')
  const current = (await preview(second)).review
  assert.deepEqual(current.credits[0].eligible, [])
  assert.equal(current.credits[0].available.totalCents, 0)
  assert.deepEqual(current.credits[0].previousAllocations.map(p => p.totalCents), [419, 220])
  assert.equal(current.charges[0].outstandingCents, 639)
  assert.equal(h.mails.length, count)
  await approve(await prepare(second.range, { add_event_ids: [second.late.event_id] }))
  const issued = subscriptions.flatMap(s => s.issued)
  const bills = await Promise.all(issued.map(i => api('invoices/' + i.id)))
  assert.deepEqual(bills.map(evidence), issued.map(evidence))
  const notes = bills.flatMap(b => b.credits)
  // First subscription: no January usage, then 13 days at 14 and one at 10.
  // Second: 15 days at 14 and one at 10 in January, February at 10 throughout.
  assert.equal(sum(bills, 'subtotal_cents') - sum(notes, 'subtotal_cents'), 1324 + 1419 + 2000)
  assert.equal(sum(bills, 'tax_cents') - sum(notes, 'tax_cents'), 132 + 142 + 200)
  assert.equal(sum(bills, 'total_cents') - sum(notes, 'amount_cents'), 5217)
  const carried = sum((await api('customers/' + customer)).ledger.carriedUsageCredits, 'availableCents')
  assert.equal(sum(bills, 'balanceCents') - carried, 5217)
  for (const s of subscriptions) assert.deepEqual((await preview(s)).delta, delta(0, 0))
  console.log('USE-004 three duplicate debits, one shared note, net 5217 including tax 474')
}
