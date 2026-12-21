// REV-002 through native finance, the signed monthly read and a local ledger edge.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { autonomousPolicy, heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { checkScope, checkWithdrawal, monthlyReader } from './first-close-reads.mjs'
import { quickbooksEdge } from './quickbooks-edge.mjs'

const january = '2026-01', february = '2026-02', march = '2026-03', april = '2026-04'
const range = 'from=2026-01&to=2026-04'
const midnight = '2026-04-01T07:00:00Z'
export const businessTimezone = 'America/Los_Angeles'
let ledger
export function harnessOptions() {
  ledger = quickbooksEdge()
  const persistence = mkdtempSync(join(tmpdir(), 'nectar-first-close-'))
  process.once('exit', () => rmSync(persistence, { recursive: true, force: true }))
  return { persistence, localTime: '2026-04-01T06:59:59Z', quickbooksFetch: ledger.fetch }
}

export async function history(h, owner, issueDate = '2026-02-01', serviceDate = '2026-03-15', deferCredit = false) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  const email = 'finance@example.test'
  await api('access.give', { email, name: 'Synthetic finance', role: 'finance' })
  const finance = await h.signIn(email, { requested: true })
  assert.equal((await h.api('me', finance)).role, 'finance')
  const close = (period, status) => h.api('revenue.close', finance, { period }, status)
  const { id: customer } = await api('customer.create', { external_id: 'first-close', name: 'Synthetic account', billing_email: 'ar@example.test' })
  const { id: product } = await api('product.create', { code: 'monthly', name: 'Monthly service' })
  const { id: price } = await api('price.create', { product, kind: 'flat', unit_amount: '1.00', taxable: false })
  await api('subscription.create', { customer, start_date: '2026-01-01', anchor_day: 1, price: [price] })
  async function issue(invoice, issue_date) {
    await api('invoice.approve', { invoice, acknowledge: true })
    await api('invoice.finalise', { invoice, issue_date })
    return invoice
  }
  async function manual(date, amount, billed = date) {
    const { charge } = await api('charge.add', { customer, amount, description: 'Synthetic service', effective_date: date, taxable: false })
    const { id } = await api('invoice.manual', { customer, charges: [charge], service_date: date })
    return issue(id, billed)
  }
  const run = await api('billrun.prepare', { period: january })
  const invoice = await issue((await api('runs/' + run.id)).invoices[0].id, issueDate)
  await manual(serviceDate, '3.00', '2026-03-15')
  if (!deferCredit) await api('credit.issue', { invoice, amount: '0.10', reason: 'March local adjustment' })
  assert.equal((await close(march, 409)).error, 'period_not_ended')
  await h.advanceClock(midnight)

  const reader = await monthlyReader(h, owner)
  const reconcile = async (rows, closed) => {
    const report = await api('revenue?' + range)
    const journal = await api('revenue-journal?' + range)
    assert.deepEqual(await h.api('revenue?' + range, finance), report)
    assert.deepEqual(await h.api('revenue-journal?' + range, finance), journal)
    assert.deepEqual(journal.sources, report.contributions)
    assert.deepEqual(report.months.map(m => [m.period, m.openingCents, m.billingsCents, m.creditsCents, m.recognizedCents, m.closingCents]), rows)
    assert.deepEqual(report.months.filter(m => m.closed).map(m => m.period), closed)
    for (const [i, month] of report.months.entries()) {
      const { openingAccruedContractAssetCents, openingDeferredLiabilityCents, ...totals } = month
      const { debitCents, creditCents, ...basis } = journal.periods[i]
      assert.equal(debitCents, creditCents)
      assert.deepEqual(basis, month)
      assert.equal(month.openingCents + month.netBillingsCents - month.recognizedCents, month.closingCents)
      assert.deepEqual(await reader.read(month.period), { available: true, currency: 'USD', ...totals })
    }
    return report
  }
  return { api, close, finance, invoice, ledger, manual, reader, reconcile }
}

// Period, opening, gross pretax billings, credit, recognition, closing (cents).
export const original = [
  [january, 0, 0, 0, 100, -100],
  [february, -100, 100, 0, 0, 0],
  [march, 0, 300, -10, 290, 0],
  [april, 0, 0, 0, 0, 0],
]

export async function firstCloseFlow(h, owner) {
  const { api, close, finance, invoice, manual, reader, reconcile } = await history(h, owner)
  await reconcile(original, [])
  await checkScope(h, reader)
  const { agent, read, approve } = reader
  const audit = async () => (await api('audit')).filter(r => r.action === 'revenue.close')
  const mails = h.mails.length
  const schedules = (await api('revenue/' + invoice)).schedules
  const csv = async () => Promise.all(['revenue', 'revenue-journal'].map(async report => {
    const response = await h.raw('/app/exports/' + report + '.csv?from=2026-01&to=2026-03', { cookie: finance })
    assert.equal(response.status, 200)
    return response.text()
  }))
  const exports = await csv()
  // March opens at zero. January recognition predates February's first invoice.
  for (const period of [march, february]) {
    assert.deepEqual(await close(period, 409), { error: 'period_out_of_order', detail: { firstPeriod: january } })
  }
  assert.deepEqual(await api('period-closes'), { through: null, open: null, closes: [] })
  assert.deepEqual(await audit(), [])
  assert.equal(ledger.calls.length, 0)
  await reconcile(original, [])

  await agent.adopt(heldPolicy())
  await reader.reject(january)
  const jan = await approve(january), apr = await approve(april)
  const earned = await read(january, jan), empty = await read(april, apr)
  assert.equal(earned.closed, false)
  assert.equal(empty.recognizedCents, 0)
  const replay = () => h.raw('/api/nectar/revenue.close', { cookie: finance, body: { period: january },
    headers: { 'Idempotency-Key': 'first-close-january' } })
  const first = await replay()
  assert.equal(first.status, 200)
  const result = await first.json()
  assert.equal((await close(march, 409)).error, 'period_out_of_order')
  await close(february)
  await close(march)
  const frozen = await api('period-closes')
  assert.deepEqual(frozen.closes.map(c => [c.period, c.closedBy, c.packet.contributions, c.packet.reports.billings.totalCents]),
    [[january, 'finance@example.test', 1, 0], [february, 'finance@example.test', 1, 100], [march, 'finance@example.test', 4, 300]])
  assert.deepEqual(ledger.summary(), ['D:91:1.00 C:93:1.00', 'D:90:1.00 C:91:1.00', 'D:90:2.90 C:93:2.90'])
  await h.restart()
  const retried = await replay()
  assert.equal(retried.headers.get('idempotent-replayed'), 'true')
  assert.deepEqual(await retried.json(), result)
  assert.equal((await close(january, 409)).error, 'period_already_closed')
  assert.deepEqual(await read(january, jan), { ...earned, closed: true })
  assert.deepEqual(await read(april, apr), empty)

  const late = await manual('2026-01-16', '0.40')
  await api('credit.issue', { invoice, amount: '0.05', reason: 'April local adjustment' })
  const adjusted = { ...empty, billingsCents: 40, creditsCents: -5, netBillingsCents: 35, recognizedCents: 35 }
  assert.deepEqual(await read(april, apr), adjusted, 'approved retrieval reads current open activity')
  assert.deepEqual(await read(january, jan), { ...earned, closed: true })
  assert.equal((await api('reports/billings?period=' + january)).totalCents, 40, 'live gross billings use issue date')
  assert.deepEqual(await api('period-closes'), frozen)
  assert.deepEqual(await csv(), exports)
  assert.deepEqual((await api('revenue/' + invoice)).schedules, schedules)
  assert.equal(ledger.entries.length, 3)
  await agent.adopt(autonomousPolicy())
  const revised = [...original.slice(0, 3), [april, 0, 40, -5, 35, 0]]
  const report = await reconcile(revised, [january, february, march])
  assert.deepEqual(report.contributions.filter(c => c.invoiceId === late).map(c => [c.kind, c.period, c.adjustedFrom, c.amountCents]),
    [['billing', april, january, 40], ['recognition', april, january, 40]])
  await h.restart('2026-05-01T07:00:00Z')
  await close(april)
  await h.restart()
  await reconcile(revised, [january, february, march, april])
  const final = await api('period-closes')
  assert.deepEqual(final.closes.slice(0, 3), frozen.closes)
  assert.equal(final.closes[3].packet.reports.billings.totalCents, 0)
  assert.equal(final.closes[3].packet.rollforward.recognizedCents, 35)
  assert.equal(ledger.summary()[3], 'D:90:0.35 C:93:0.35')
  assert.equal((await audit()).length, 4)
  await checkWithdrawal(h, reader, apr)
  assert.deepEqual(await api('period-closes'), final)
  assert.equal(ledger.calls.filter(call => call.method === 'POST').length, 4)
  assert.equal(h.mails.length, mails)
}

// A real empty close has no keys. The preceding month has no packet at all.
export async function emptyFirstCloseFlow(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  const { read } = await monthlyReader(h, owner)
  assert.equal((await api('revenue.close', { period: march }, 409)).error, 'period_not_ended')
  await h.advanceClock(midnight)
  const closed = await api('revenue.close', { period: march })
  assert.deepEqual(closed.postings, [])
  await h.restart()
  const state = await api('period-closes')
  assert.deepEqual([state.through, state.open, state.closes[0].packet.contributions], [march, april, 0])
  assert.equal((await read(march)).closed, true)
  assert.equal((await read(february)).closed, false)
  const page = await h.page('/app/revenue?' + range, owner)
  assert.deepEqual([...page.matchAll(/(2026-\d\d) <span[^>]*>Closed<\/span>/g)].map(match => match[1]), [march])
  assert.equal((await api('revenue.close', { period: february }, 409)).error, 'period_out_of_order')
  assert.equal((await api('revenue.close', { period: april }, 409)).error, 'period_not_ended')
  assert.equal(ledger.calls.length, 0)
}
