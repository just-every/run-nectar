// Retained D1 journeys use the original Worker for setup and finance actions,
// then switch builds without migrations, fixture keys or direct data writes.
import assert from 'node:assert/strict'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { assertWithheld } from './first-close-reads.mjs'
import { harnessOptions as options, history, original } from './first-close.mjs'
export { businessTimezone } from './first-close.mjs'

const january = '2026-01', february = '2026-02', march = '2026-03', april = '2026-04'
const base = process.env.NECTAR_BASE_SERVER
export function harnessOptions() {
  assert.ok(base, 'Provide the original built server in NECTAR_BASE_SERVER')
  return { ...options(), serverDirectory: base }
}

export async function retainedFirstCloseFlow(h, owner) {
  const { api, close, finance, ledger, invoice, reconcile } = await history(h, owner)
  const source = await api('revenue/' + invoice)
  await reconcile(original, [])
  await close(march)
  const displaced = [[january, 0, 0, 0, 0, 0], [february, 0, 0, 0, 0, 0], original[2], [april, 0, 100, 0, 100, 0]]
  const before = await reconcile(displaced, [january, february, march])
  const state = await api('period-closes')
  assert.deepEqual(state.closes.map(c => c.period), [march])
  assert.deepEqual(before.contributions.filter(r => r.adjustedFrom).map(r => [r.kind, r.adjustedFrom, r.period, r.amountCents]),
    [['billing', february, april, 100], ['recognition', january, april, 100]])
  console.log('Original Worker closed March alone. January recognition moved from 100 to 0 cents, April from 0 to 100.')
  await h.restart(undefined, 'dist/server')
  await reconcile(original, [march])
  const page = await h.page('/app/revenue?from=2026-01&to=2026-04', finance)
  assert.deepEqual([...page.matchAll(/(2026-\d\d) <span[^>]*>Closed<\/span>/g)].map(match => match[1]), [march])
  const row = page.split('</tr>').find(row => row.includes('>2026-01</td>') && row.includes('data-label="Recognized"'))
  assert.match(row, /data-label="Recognized"[^>]*>\$1\.00<\/td>/)
  assert.match(row, /data-label="Closing"[^>]*>−\$1\.00<\/td>/)
  assert.deepEqual(await api('revenue/' + invoice), source)
  assert.equal((await api('period-closes/' + january, undefined, 404)).error, 'period_not_closed')
  assert.equal((await close(january, 409)).error, 'period_out_of_order')
  assert.equal((await close(march, 409)).error, 'period_already_closed')
  assert.deepEqual(await api('period-closes'), state)
  assert.deepEqual(ledger.summary(), ['D:90:2.90 C:93:2.90'])

  // Downgrade in place. If the original Worker also closed April, the
  // adjustment belongs to that packet permanently, even after re-upgrade.
  await h.restart('2026-05-01T07:00:00Z', base)
  assert.deepEqual(await api('period-closes'), state)
  await reconcile(displaced, [january, february, march])
  await close(april)
  const posted = await api('period-closes')
  assert.deepEqual(ledger.summary(), ['D:90:2.90 C:93:2.90', 'D:90:1.00 C:93:1.00'])
  await h.restart(undefined, 'dist/server')
  assert.deepEqual((await reconcile(displaced, [march, april])).contributions, before.contributions)
  assert.deepEqual(await api('period-closes'), posted)
  assert.equal((await close(april, 409)).error, 'period_already_closed')
  assert.equal(ledger.calls.filter(call => call.method === 'POST').length, 2)
}

export async function retainedOpeningFlow(h, owner) {
  const { api, close, ledger, manual, reconcile, reader } = await history(h, owner, '2026-03-01')
  const accrued = [original[0], [february, -100, 0, 0, 0, -100], [march, -100, 400, -10, 290, 0], original[3]]
  await reconcile(accrued, [])
  await close(march)
  const state = await api('period-closes')
  const packet = state.closes[0].packet
  assert.equal(packet.rollforward.openingCents, -100)
  assert.equal((await reader.read(march)).openingCents, 0, 'old projection diverges from the packet')
  // A genuinely late January invoice was recorded at the same clock instant.
  const late = await manual('2026-01-20', '0.40')
  await h.restart(undefined, 'dist/server')
  const expected = [...accrued.slice(0, 3), [april, 0, 40, 0, 40, 0]]
  const current = await reconcile(expected, [march])
  assert.deepEqual(current.contributions.filter(r => r.period === april).map(r => [r.invoiceId, r.kind, r.adjustedFrom]),
    [[late, 'billing', january], [late, 'recognition', january]])
  const journal = await api('revenue-journal?period=' + march)
  assert.deepEqual(journal.entries.map(({ account, debitCents, creditCents }) => ({ account, debitCents, creditCents })), packet.journals[0].entries)
  assert.deepEqual(await api('period-closes'), state)
  await h.restart('2026-05-01T07:00:00Z')
  await close(april)
  await h.restart()
  await reconcile(expected, [march, april])
  assert.deepEqual((await api('period-closes')).closes[0], state.closes[0])
  assert.deepEqual(ledger.summary(), ['D:90:3.90 C:91:1.00 C:93:2.90', 'D:90:0.40 C:93:0.40'])
}

// An empty April packet skipped a March credit on the original Worker.
// A new credit on the same invoice must stay in its own local issue month.
export async function retainedCreditFlow(h, owner) {
  const { api, close, finance, invoice, ledger, reader, reconcile } = await history(h, owner)
  await h.restart('2026-05-01T07:00:00Z')
  await close(april)
  const state = await api('period-closes')
  assert.deepEqual(state.closes.map(c => [c.period, c.packet.contributions, c.postings]), [[april, 0, []]])
  assert.equal((await reader.read(march)).creditsCents, 0)
  assert.equal((await reader.read('2026-05')).creditsCents, -10)
  await h.restart(undefined, 'dist/server')
  await reconcile(original, [april])
  const late = await api('credit.issue', { invoice, amount: '0.05', reason: 'May local adjustment' })
  await h.restart()
  await reconcile(original, [april])
  const may = await h.api('revenue?period=2026-05', finance)
  assert.deepEqual(may.contributions.map(c => [c.kind, c.creditId, c.amountCents, c.adjustedFrom]),
    [['credit-billing', late.credit, -5, undefined], ['credit-recognition', late.credit, -5, undefined]])
  const signed = await reader.read('2026-05')
  assert.deepEqual([signed.creditsCents, signed.recognizedCents, signed.closingCents], [-5, -5, 0])
  assert.deepEqual(await api('period-closes'), state)
  assert.equal(ledger.calls.length, 0)
}

export async function retainedConflictFlow(h, owner) {
  const { api, close, ledger, reader } = await history(h, owner, '2026-03-01')
  await close(march)
  await h.restart('2026-05-01T07:00:00Z')
  await close(april)
  const posted = await api('period-closes')
  assert.deepEqual(posted.closes.map(c => [c.period, c.packet.rollforward.openingCents, c.packet.rollforward.closingCents]),
    [[march, -100, 0], [april, 100, 0]])
  assert.equal((await reader.read(march)).openingCents, 0)
  await h.restart(undefined, 'dist/server')
  const conflict = { error: 'revenue_close_balance_mismatch', detail: { period: march } }
  assert.deepEqual(await api('revenue?period=' + march, undefined, 409), conflict)
  assert.deepEqual(await api('revenue-journal?from=2026-01&to=2026-04', undefined, 409), conflict)
  const denied = await reader.call(march)
  assert.equal(errorCode(denied), 'book_read_unavailable')
  assertWithheld(denied)
  assert.equal((await reader.read(january)).closed, false)
  assert.equal((await reader.read(april)).recognizedCents, 100)
  assert.deepEqual(await api('period-closes'), posted)
  assert.equal(ledger.calls.filter(call => call.method === 'POST').length, 2)
}
