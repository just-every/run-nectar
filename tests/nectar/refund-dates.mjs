// Run against the built Worker. Optionally pass the 0.1.14 dist/server
// directory for a retained-0176 upgrade, rollback and re-upgrade.
import assert from 'node:assert/strict'
import { summaryAgent } from './billing-summary.mjs'
import { harnessOptions, withReceiver } from './confirmed-collections.mjs'
import { coreMigrations } from './harness.mjs'
import { runIsolated } from './isolated.mjs'
import { prepaidRefundEdge } from './prepaid-refunds.mjs'
import { deliverProcessorEvent } from './processor-events.mjs'

const start = '2026-11-21T00:00:00Z', first = '2026-11-22T00:00:00Z', midnight = '2026-11-23T00:00:00Z'
const paid = '2026-11-22T23:59:00Z', created = '2026-11-22T23:59:30Z', debit = '2026-11-23T00:01:00Z'
const intake = '2026-11-23T00:01:30Z', tomorrow = '2026-11-24T00:00:00Z', end = '2026-12-20T04:00:00Z'
const metric = 'confirmed_collections'
const sameDay = '2026-11-22T23:59:55Z'
const unknown = 'refund_date_unknown', missing = 'refund_evidence_incomplete'

// An outside refund has no Nectar claim or refund request. The processor
// lists the return when the signed charge event prompts a fresh read.
function externalRefund(edge) {
  const { account, value: charge } = [...edge.native.charges.values()][0]
  const refund = { object: 'refund', id: 'external-refund', currency: 'usd', charge: charge.id, payment_intent: charge.payment_intent,
    status: 'succeeded', amount: 3000, created: Date.parse(created) / 1000, balance_transaction: 'external-debit' }
  charge.amount_refunded = refund.amount
  charge.refunded = true
  edge.refunds.set(refund.id, { account, value: refund })
  edge.transactions.set(refund.balance_transaction, { account, value: { object: 'balance_transaction', id: refund.balance_transaction,
    source: refund.id, type: 'refund', amount: -3000, fee: 0, net: -3000, status: 'available', currency: 'usd' } })
  return charge
}

async function journey(name, run, { processorOnly = false, missingDate = false, debitAt = debit, ...options } = {}) {
  const edge = prepaidRefundEdge()
  const account = edge.native.accounts.get(1)
  let event
  const stripeFetch = request => new URL(request.url).pathname === '/v1/events/' + event?.id
    ? Response.json(event) : edge.fetch(request)
  await runIsolated('refund-dates', name, async () => ({
    businessTimezone: 'UTC',
    harnessOptions: () => ({ ...harnessOptions(), localTime: start, stripeFetch, ...options }),
    [name]: (h, owner) => withReceiver(relay => exercise(h, owner, relay)),
  }))

  async function exercise(h, owner, relay) {
    const { read } = await summaryAgent(h, owner)
    const api = (action, body) => h.api(action, owner, body)
    const tick = async () => {
      const time = Date.parse(h.vars.NECTAR_LOCAL_TIME)
      const response = await h.raw('/cdn-cgi/local/scheduled?time=' + time + '&cron=' + encodeURIComponent('* * * * *'))
      assert.equal(response.status, 200, await response.text())
    }
    await h.setBindings({ MAIL_PROVIDER: 'rer', MAIL_RELAY_URL: 'https://relay.example.test/api/managed-mail/send' })
    await tick()
    const issue = async (name, amount, currency = 'USD') => {
      const date = start.slice(0, 10)
      const { id: customer } = await api('customer.create', { external_id: name, name, billing_email: name + '@example.test', currency })
      const { charge } = await api('charge.add', { customer, amount, description: 'Test service', effective_date: date, taxable: false })
      const { id: invoice } = await api('invoice.manual', { customer, charges: [charge], service_date: date })
      await api('invoice.approve', { invoice, acknowledge: true })
      await api('invoice.finalise', { invoice, issue_date: date })
      return { customer, invoice }
    }
    const { customer, invoice } = await issue('card', '30')
    await api('collection.customer.bind', { customer, account_ref: account, stripe_customer_ref: 'synthetic-nectar-native-customer-1', confirm: true })
    await h.advanceClock(paid)
    edge.at(paid)
    const collection = await api('collection.prepare', { invoice })
    await api('collection.confirm', collection.instructions.confirm)
    await h.advanceClock(created)
    edge.at(created)
    let claim, charge
    if (processorOnly) charge = externalRefund(edge)
    else {
      const params = { invoice, amount: '30', destination: 'original' }
      const { basis } = await api('invoice.refund.preview', params)
      edge.loseNext()
      claim = await api('invoice.refund.execute', { ...params, basis, reason: 'Test return', confirm: true })
      assert.equal(claim.status, 'uncertain')
    }
    const refund = [...edge.refunds.values()][0].value
    edge.debitAt(refund, debitAt)
    event = { object: 'event', type: processorOnly ? 'charge.refunded' : 'refund.created', account,
      id: 'synthetic-refund-event', livemode: false, created: refund.created, data: { object: charge ?? refund } }
    const sign = () => deliverProcessorEvent(h, event, {
      delta: (Date.parse(h.vars.NECTAR_LOCAL_TIME) - Date.parse('2026-10-22T12:00:00Z')) / 1000,
    })
    const reconcile = async () => {
      const match = await api('invoice.refund.reconcile', { refund: claim.id })
      assert.deepEqual([match.status, match.completedAt], ['completed', Date.parse(created)])
    }
    const sales = async () => {
      await h.advanceClock('2026-11-23T00:02:00Z')
      for (const [currency, amount] of [['USD', '10'], ['CAD', '40']]) {
        const { customer, invoice } = await issue(currency, amount, currency)
        const { payment } = await api('payment.record', { customer, amount, method: 'bank_transfer', received_on: '2026-11-23', reference: currency })
        await api('payment.allocate', { payment, invoice, amount })
      }
    }
    const check = (instant, delivered = true) => checkWindows(name, read, instant, delivered ? relay.effects : null)
    await h.advanceClock(intake)
    await run({ h, read, api, tick, sales, sign, reconcile, check, ...relay })
    assert.equal(edge.calls.filter(call => call.method === 'POST').length, processorOnly ? 0 : 1)
    assert.equal(relay.effects.size, missingDate ? 6 : 7)
    assert.ok(relay.attempts.every(a => a.result !== 409))
  }
}

async function checkWindows(name, read, instant, effects) {
  const facts = type => effects ? [...effects.values()].filter(fact => fact.type === 'billing.' + type) : []
  const native = instant === created
  const totals = async (from, to) => read(metric, { from, to, asOf: end })
  const boundary = await totals(midnight, end)
  const starts = await read('paid_starts', { from: midnight, to: end, asOf: end })
  console.log(name, 'Nov 23 to Dec 20 04:00 UTC', starts.numerator, 'starts', boundary.coverage,
    boundary.amounts?.map(row => [row.currency, row.netCents]), 'wire refund days', facts('refund').map(row => row.source_day))
  assert.deepEqual([starts.coverage, starts.numerator], ['complete', 2])
  for (const [from, to, count, gross, refund] of [
    [first, midnight, 1, 3000, native],
    [midnight, tomorrow, 2, 1000, !native],
    [midnight, end, 2, 1000, !native],
  ]) {
    const expected = [{ currency: 'USD', paymentCount: 1, grossCents: gross, refundCount: Number(refund),
      refundedCents: refund ? 3000 : 0, netCents: gross - (refund ? 3000 : 0) }]
    if (from === midnight) expected.unshift({ currency: 'CAD', paymentCount: 1, grossCents: 4000, refundCount: 0, refundedCents: 0, netCents: 4000 })
    const signed = to === end ? boundary : await totals(from, to)
    assert.deepEqual([signed.coverage, signed.amounts], ['complete', expected])
    if (to !== end) assert.equal((await read('paid_starts', { from, to, asOf: end })).numerator, count)
    if (effects) {
      const inWindow = fact => fact.source_day >= from.slice(0, 10) && fact.source_day < to.slice(0, 10)
      assert.equal(facts('paid_start').filter(inWindow).length, count)
      assert.deepEqual(facts('payment').filter(inWindow).map(row => [row.currency, row.amount_minor]).sort(),
        expected.map(row => [row.currency, row.grossCents]))
      assert.deepEqual(facts('refund').filter(inWindow).map(row => [row.currency, row.amount_minor]), refund ? [['USD', 3000]] : [])
    }
  }
  // Include and exclude the original millisecond on each side of midnight.
  for (const at of [created, debit]) {
    const plusOne = new Date(Date.parse(at) + 1).toISOString()
    const window = await totals(at, plusOne)
    assert.equal(window.coverage, 'complete')
    assert.deepEqual(window.amounts.map(row => row.refundedCents), at === instant ? [3000] : [])
    assert.deepEqual((await totals(new Date(Date.parse(at) - 1).toISOString(), at)).amounts, [])
  }
}

const base = process.argv[2]
if (base) await retained(base)
else await current()

async function precision(read, native, processor, both = 1) {
  const after = at => new Date(Date.parse(at) + 1).toISOString()
  for (const [from, to, expected] of [
    [sameDay, after(sameDay), processor], [created, after(created), native],
    [created, after(sameDay), both], [after(created), sameDay, 0],
  ]) {
    const result = await read(metric, { from, to, asOf: end })
    if (typeof expected === 'string') assert.deepEqual([result.coverage, result.amounts, result.reasons[0]?.code], ['partial', null, expected])
    else {
      assert.equal(result.coverage, 'complete')
      assert.deepEqual(result.amounts.map(r => [r.refundCount, r.refundedCents]), expected ? [[1, 3000]] : [])
    }
  }
}

async function current() {
  for (const expected of [missing, sameDay, created]) {
    await journey('same-day-' + expected, async ({ h, read, sign, reconcile, sales, tick }) => {
      if (expected === missing) {
        await h.database.prepare('CREATE TRIGGER omit_date BEFORE INSERT ON nc_processor_refund_dates BEGIN SELECT RAISE(IGNORE); END').run()
      }
      if (expected === created) await reconcile()
      await sign()
      if (expected !== created) await reconcile()
      await sales()
      await h.restart(tomorrow)
      await tick()
      if (expected === missing) await precision(read, missing, missing, missing)
      else await precision(read, Number(expected === created), Number(expected === sameDay))
    }, { debitAt: sameDay, missingDate: expected === missing })
  }

  await journey('processor-first', async ({ h, api, read, sign, sales, tick, reconcile, check, attempts }) => {
    await sign()
    await sales()
    await tick()
    await check(debit)
    const early = async () => {
      const to = '2026-11-23T00:01:10Z'
      const signed = await read(metric, { from: midnight, to, asOf: to })
      assert.deepEqual([signed.coverage, signed.amounts, signed.reasons[0].code], ['partial', null, 'refund_evidence_incomplete'])
    }
    await early()
    const report = () => api('reports/refunds?period=2026-11')
    assert.equal((await report()).entries[0].sourceKind, 'processor_refund')
    await h.restart(tomorrow)
    await reconcile()
    await tick()
    await check(debit)
    await early()
    const { entries, totalCents } = await report()
    assert.deepEqual([totalCents, entries.length, entries[0].sourceKind], [-3000, 1, 'invoice_refund'])
    const detail = await api(entries[0].href.replace('/app/', ''))
    assert.equal(detail.invoiceRefund.completed_at, Date.parse(created))
    assert.equal(detail.processor.occurredAt, Date.parse(debit))
    assert.equal(detail.invoiceRefund.refund_ref, detail.processor.sourceRef)
    assert.equal(attempts.length, 7)
  })

  await journey('native-first', async ({ h, tick, sales, sign, reconcile, check, attempts }) => {
    await reconcile()
    await sales()
    await tick()
    await check(created)
    await h.restart(tomorrow)
    await sign()
    await tick()
    await check(created)
    assert.equal(attempts.length, 7)
  })

  for (const instant of [debit, created]) {
    const order = instant === debit ? 'processor' : 'native'
    await journey(order + '-match-before-tick', async ({ h, tick, sales, sign, reconcile, check, attempts }) => {
      const [prove, match] = instant === debit ? [sign, reconcile] : [reconcile, sign]
      await prove()
      await sales()
      await check(instant, false)
      await h.restart(tomorrow)
      await match()
      await check(instant, false)
      assert.equal(attempts.length, 0)
      await Promise.all([tick(), tick()])
      await check(instant)
      const sent = attempts.length
      await tick()
      assert.equal(attempts.length, sent)
    })
  }

  await journey('processor-only', async ({ h, tick, sales, sign, check, attempts }) => {
    await sign()
    await sales()
    await h.restart(tomorrow)
    assert.equal((await sign()).replayed, true)
    await tick()
    await check(debit)
    assert.equal(attempts.length, 7)
  }, { processorOnly: true })

  await journey('lost-reply', async ({ h, tick, sales, sign, reconcile, check, attempts, loseNext }) => {
    await sales()
    await tick()
    await sign()
    loseNext()
    await tick()
    const saved = attempts.at(-1)
    assert.deepEqual([saved.result, saved.status, JSON.parse(saved.body).type], [201, 503, 'billing.refund'])
    await check(debit)
    await h.restart(tomorrow)
    await reconcile()
    await Promise.all([tick(), tick()])
    assert.ok(attempts.length > 7 && attempts.slice(7).every(a => a.body.equals(saved.body) && a.status === 200))
    await h.restart()
    await check(debit)
  })
}

async function retained(base) {
  const migrations = await coreMigrations()
  const cut = migrations.findIndex(row => row.name === '0177_cash_refund_dates.sql')
  assert.equal(migrations[cut - 1].name, '0176_company_number_queue.sql')
  const old = { serverDirectory: base, applyMigrations: migrations.slice(0, cut) }
  const reports = async h => (await h.database.prepare('SELECT * FROM nc_company_number_reports ORDER BY rowid').all()).results
  const upgrade = async h => {
    const before = await reports(h)
    const start = await h.database.prepare('SELECT * FROM nc_company_number_start').first()
    for (const { statements } of migrations.slice(cut)) await h.database.batch(statements.map(sql => h.database.prepare(sql)))
    await h.restart(tomorrow, 'dist/server')
    assert.deepEqual(await h.database.prepare('SELECT * FROM nc_company_number_start').first(), start)
    assert.ok(JSON.stringify(await reports(h)) === JSON.stringify(before), 'All report identities, statuses and bytes retained')
  }

  for (const pending of [false, true]) {
    await journey(pending ? 'same-day-pending' : 'same-day-settled', async ({ h, read, tick, sales, sign, reconcile, attempts, loseNext }) => {
      await sales()
      await tick()
      await sign()
      if (pending) loseNext()
      await tick()
      assert.equal(attempts[6].status, pending ? 503 : 201)
      await reconcile()
      await upgrade(h)
      await precision(read, unknown, unknown)
      await h.restart(undefined, base)
      await tick()
      await h.restart(undefined, 'dist/server')
      await tick()
      await precision(read, unknown, unknown)
      assert.equal(attempts.length, pending ? 8 : 7)
      if (pending) assert.ok(attempts[6].body.equals(attempts[7].body))
    }, { ...old, debitAt: sameDay })
  }

  await journey('settled-0176', async ({ h, tick, sales, sign, reconcile, check, attempts }) => {
    await sign()
    await sales()
    await tick()
    await check(debit)
    const saved = await reports(h)
    assert.ok(saved.length === 7 && saved.every(row => row.http_status === 201 && row.pending_body === null))
    await upgrade(h)
    await check(debit)
    await h.restart(undefined, base)
    await reconcile()
    await tick()
    await h.restart(undefined, 'dist/server')
    await tick()
    await check(debit)
    assert.ok(JSON.stringify(await reports(h)) === JSON.stringify(saved))
    assert.equal(attempts.length, 7)
  }, old)

  await journey('pending-0176', async ({ h, tick, sales, sign, reconcile, check, attempts, loseNext }) => {
    await tick()
    await sign()
    await sales()
    loseNext()
    await tick()
    const saved = (await reports(h)).filter(row => row.http_status === 0).map(row => row.pending_body)
    assert.deepEqual(saved.map(body => JSON.parse(body).type),
      ['billing.paid_start', 'billing.paid_start', 'billing.payment', 'billing.payment', 'billing.refund'])
    await reconcile()
    await upgrade(h)
    await check(debit, false)
    await h.restart(undefined, base)
    await tick()
    assert.ok(attempts.slice(3).every((a, i) => a.body.toString() === saved[i]))
    assert.deepEqual(attempts.map(a => a.status), [201, 201, 503, 200, 201, 201, 201, 201])
    await h.restart(undefined, 'dist/server')
    await tick()
    await check(debit)
    assert.equal(attempts.length, 8)
  }, old)

  await journey('native-0176', async ({ h, tick, sales, sign, reconcile, check, attempts, loseNext }) => {
    await sales()
    await tick()
    await reconcile()
    loseNext()
    await tick()
    await check(created)
    await upgrade(h)
    await sign()
    await tick()
    assert.equal(attempts.length, 8)
    assert.deepEqual([attempts[6].status, attempts[7].status], [503, 200])
    assert.ok(attempts[6].body.equals(attempts[7].body))
    await h.restart(undefined, base)
    await tick()
    await h.restart(undefined, 'dist/server')
    await tick()
    assert.equal(attempts.length, 8)
    await check(created)
  }, old)

  // A newly frozen report can legitimately combine the native wire identity
  // with the processor day. Even the older Worker must retry those bytes.
  await journey('new-pending-rollback', async ({ h, tick, sales, sign, reconcile, check, attempts, loseNext }) => {
    await sales()
    await tick()
    await sign()
    await upgrade(h)
    await reconcile()
    loseNext()
    await tick()
    await check(debit)
    await h.restart(undefined, base)
    await tick()
    assert.deepEqual([attempts[6].status, attempts[7].status], [503, 200])
    assert.ok(attempts[6].body.equals(attempts[7].body))
    await h.restart(undefined, 'dist/server')
    await tick()
    assert.equal(attempts.length, 8)
    await check(debit)
  }, old)

  await journey('already-matched-0176', async ({ h, tick, read, sales, sign, reconcile, attempts }) => {
    await sign()
    await sales()
    await tick()
    await reconcile()
    await upgrade(h)
    for (const [from, to] of [[first, midnight], [midnight, tomorrow], [midnight, end]]) {
      const result = await read(metric, { from, to, asOf: end })
      assert.deepEqual([result.coverage, result.amounts, result.reasons[0].code], ['partial', null, 'refund_date_unknown'])
    }
    const both = await read(metric, { from: first, to: end, asOf: end })
    assert.equal(both.coverage, 'complete')
    assert.deepEqual(both.amounts.map(r => [r.currency, r.refundCount, r.netCents]), [['CAD', 0, 4000], ['USD', 1, 1000]])
    await tick()
    assert.equal(attempts.length, 7)
    console.log('Settled with both sources on 0176: split windows unavailable, combined totals exact, no replay')
  }, old)
}
