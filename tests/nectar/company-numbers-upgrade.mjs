// Pass the saved dist/server directory from the 0175 build. Reuse one
// installation across real Worker replacements, with no application stubs.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { coreMigrations } from './harness.mjs'
import { runIsolated } from './isolated.mjs'
import { harnessOptions, withReceiver } from './confirmed-collections.mjs'
import { prepaidRefundEdge } from './prepaid-refunds.mjs'
import { deliverProcessorEvent } from './processor-events.mjs'

const base = process.argv[2], current = 'dist/server'
assert.ok(base, 'Supply the 0175 dist/server directory')
const migrations = await coreMigrations()
const cut = migrations.findIndex(row => row.name === '0176_company_number_queue.sql')
assert.equal(migrations[cut - 1].name, '0175_checkout_orders.sql')
const edge = prepaidRefundEdge(), account = edge.native.accounts.get(1)
let event
await runIsolated('company-numbers-upgrade', 'upgrade', async () => ({
  businessTimezone: 'UTC',
  harnessOptions: () => ({
    ...harnessOptions(), serverDirectory: base, applyMigrations: migrations.slice(0, cut),
    stripeFetch: request => new URL(request.url).pathname === '/v1/events/' + event?.id
      ? Response.json(event) : edge.fetch(request),
  }),
  upgrade: (h, owner) => withReceiver(relay => upgrade(h, owner, relay)),
}))

async function upgrade(h, owner, { attempts, effects, loseNext }) {
  const api = (path, body) => h.api(path, owner, body)
  const tick = async () => {
    const time = Date.parse(h.vars.NECTAR_LOCAL_TIME)
    const response = await h.raw('/cdn-cgi/local/scheduled?time=' + time + '&cron=' + encodeURIComponent('* * * * *'))
    assert.equal(response.status, 200, await response.text())
  }
  const issue = async (customer, amount) => {
    const date = '2026-10-20'
    const { charge } = await api('charge.add', { customer, amount, description: 'Synthetic service', effective_date: date, taxable: false })
    const { id: invoice } = await api('invoice.manual', { customer, charges: [charge], service_date: date })
    await api('invoice.approve', { invoice, acknowledge: true })
    await api('invoice.finalise', { invoice, issue_date: date })
    return invoice
  }
  const capture = async (n, amount) => {
    const name = 'upgrade-' + n
    const customer = (await api('customer.create', { external_id: name, name, billing_email: name + '@example.test' })).id
    const invoice = await issue(customer, amount)
    await api('collection.customer.bind', { customer, account_ref: account, stripe_customer_ref: 'synthetic-nectar-native-customer-' + n, confirm: true })
    edge.at(h.vars.NECTAR_LOCAL_TIME)
    const collection = await api('collection.prepare', { invoice })
    await api('collection.confirm', collection.instructions.confirm)
    return { customer, invoice, amount }
  }
  const refund = async ({ invoice, amount }, processorFirst, debitDelay = 0) => {
    const params = { invoice, amount, destination: 'original' }
    edge.at(h.vars.NECTAR_LOCAL_TIME)
    const { basis } = await api('invoice.refund.preview', params)
    if (processorFirst) edge.loseNext()
    const claim = await api('invoice.refund.execute', { ...params, basis, reason: 'Synthetic return', confirm: true })
    assert.equal(claim.status, processorFirst ? 'uncertain' : 'completed')
    const object = [...edge.refunds.values()].at(-1).value
    // The fake processor posts the balance debit at its current clock.
    // Native completion uses the original refund creation instant.
    object.created -= debitDelay
    event = { object: 'event', account, id: 'event-' + object.id, type: 'refund.created', livemode: false, created: object.created, data: { object } }
    const delta = (Date.parse(h.vars.NECTAR_LOCAL_TIME) - Date.parse('2026-10-22T12:00:00Z')) / 1000
    if (processorFirst) await deliverProcessorEvent(h, event, { delta })
    return claim
  }
  const lose = async (type, day) => {
    loseNext()
    await tick()
    const { status, result, body } = attempts.at(-1)
    assert.deepEqual([status, result], [503, 201])
    const fact = JSON.parse(body)
    assert.deepEqual([fact.type, fact.source_day], [type, day])
    return body
  }
  const retry = async body => {
    const count = attempts.length
    await tick()
    assert.equal(attempts[count].status, 200)
    assert.ok(body.equals(attempts[count].body))
    console.log('Byte-identical 200 duplicate', JSON.parse(body).type, JSON.parse(body).source_day ?? 'undated')
  }
  const reconcile = async claim => assert.equal((await api('invoice.refund.reconcile', { refund: claim.id })).status, 'completed')
  await h.setBindings({ MAIL_PROVIDER: 'rer', MAIL_RELAY_URL: 'https://relay.example.test/api/managed-mail/send' })
  await tick()
  await h.advanceClock('2026-10-22T12:00:00Z')
  const first = await capture(1, '30')
  await tick()
  assert.deepEqual(attempts.map(a => a.status), [201, 201])
  const processor = await refund(first, true)
  const undated = await lose('billing.refund')
  const id = JSON.stringify([account, event.data.object.id])
  assert.equal(undated.toString(), JSON.stringify({ type: 'billing.refund', amount_minor: 3000, currency: 'USD',
    idempotency_key: 'refund-' + createHash('sha256').update(id).digest('base64url') }))
  for (const { statements } of migrations.slice(cut)) await h.database.batch(statements.map(query => h.database.prepare(query)))
  await h.restart(undefined, current)
  await reconcile(processor)
  await retry(undated)

  // Under 0173 a lost payment, start or native return leaves no pending row.
  await h.restart(undefined, base)
  // Force the second payment to win the same-millisecond tie after the
  // first start is settled. The legacy reader must send only the receipt.
  const customer = (await api('customer.create', { external_id: 'tie', name: 'Tie', billing_email: 'tie@example.test' })).id
  const invoice = await issue(customer, '10')
  const payments = []
  for (const reference of ['tie-a', 'tie-b']) payments.push((await api('payment.record', {
    customer, amount: '5', received_on: '2026-10-22', method: 'bank_transfer', reference,
  })).payment)
  const [lower, higher] = payments.sort()
  await api('payment.allocate', { invoice, payment: higher, amount: '5' })
  const start = await lose('billing.paid_start')
  await h.restart(undefined, current)
  await retry(start)
  assert.equal(JSON.parse(attempts.at(-1).body).type, 'billing.payment')
  assert.ok(!('source_day' in JSON.parse(attempts.at(-1).body)))
  await h.restart(undefined, base)
  await api('payment.allocate', { invoice, payment: lower, amount: '5' })
  const receipt = await lose('billing.payment')
  await h.restart(undefined, current)
  await retry(receipt)
  await h.restart(undefined, base)
  const second = await capture(3, '20')
  await tick()
  await refund(second, false)
  const native = await lose('billing.refund')
  await h.restart(undefined, current)
  await deliverProcessorEvent(h, event)
  await retry(native)

  // The old reader must hold the entire dated batch, even after a native
  // match. The new reader resumes on the next UTC day with the saved bytes.
  const third = await capture(4, '10')
  await h.advanceClock('2026-10-23T00:00:00Z')
  const pending = await refund(third, true, 60)
  const dated = await lose('billing.paid_start', '2026-10-22')
  const queue = async () => (await h.database.prepare(`SELECT pending_body FROM nc_company_number_reports
    WHERE http_status=0 ORDER BY rowid`).all()).results.map(row => row.pending_body)
  const saved = await queue()
  assert.deepEqual(saved.map(body => JSON.parse(body).source_day), ['2026-10-22', '2026-10-22', '2026-10-23'])
  const heldAt = attempts.length
  await h.restart('2026-10-23T00:01:00Z', base)
  const match = await api('invoice.refund.reconcile', { refund: pending.id })
  assert.equal(match.status, 'completed')
  assert.equal(match.completedAt, Date.parse('2026-10-22T23:59:00Z'))
  await tick()
  assert.equal(attempts.length, heldAt)
  assert.deepEqual(await queue(), saved)
  await h.restart('2026-10-24T00:01:00Z', current)
  await retry(dated)
  assert.deepEqual(attempts.slice(heldAt).map(a => a.body.toString()), saved)
  assert.deepEqual(await queue(), [])
  await h.restart(undefined, base)
  await tick()
  await h.restart(undefined, current)
  await tick()
  assert.equal(attempts.length, heldAt + 3)
  assert.equal(effects.size, 12)
  assert.equal(attempts.filter(a => a.result === 409).length, 0)
  assert.equal(attempts.filter(a => a.result === 200).length, 5)
  console.log('Rollback held 3 dated bodies, upgrade drained all 3, 12 unique effects and no replay')
}
