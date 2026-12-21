// A synthetic retained store, including legacy states the current close door
// will no longer create. All amounts, keys, packets and journals come from
// ordinary Worker actions. Change only disposable fixture data between reads.
import assert from 'node:assert/strict'
import { autonomousPolicy, heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { assertWithheld } from './first-close-reads.mjs'
import { history, original } from './first-close.mjs'
export { businessTimezone, harnessOptions } from './first-close.mjs'

const jan = '2026-01', feb = '2026-02', mar = '2026-03', apr = '2026-04', may = '2026-05'
const refused = { error: 'revenue_close_evidence_unavailable' }

// Restore the exact D1 guards in the same atomic fixture batch.
async function fixture(db, guards, statements) {
  const triggers = await Promise.all(guards.map(name =>
    db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?").bind(name).first('sql')))
  await db.batch([...guards.map(name => db.prepare('DROP TRIGGER ' + name)), ...statements,
    ...triggers.map(sql => db.prepare(sql))])
}

async function retained(h, owner, period, issueDate, expected = original) {
  const state = await history(h, owner, issueDate)
  const { api, close, invoice, reconcile } = state
  await close(jan)
  await close(feb)
  await close(mar)
  if (period === apr) {
    await h.restart('2026-05-01T07:00:00Z')
    await close(apr)
  }
  const packet = (await api('period-closes/' + period)).closes[0]
  const db = h.database
  const events = (await db.prepare(`SELECT seq,action,subject FROM nc_audit
    WHERE action IN ('invoice.issue','credit.issue') OR (action='revenue.close' AND subject=?) ORDER BY seq`).bind(packet.id).all()).results
  assert.deepEqual(events.map(e => e.action), ['invoice.issue', 'invoice.issue', 'credit.issue', 'revenue.close'])
  assert.equal(events[0].subject, invoice)
  await fixture(db, ['nc_period_closes_keep', 'nc_ledger_postings_keep', 'nc_audit_no_delete', 'nc_audit_no_update'], [
    db.prepare('DELETE FROM nc_period_closes WHERE period<>?').bind(period),
    db.prepare("DELETE FROM nc_ledger_postings WHERE kind='period_close' AND period<>?").bind(period),
    db.prepare('DELETE FROM nc_audit WHERE seq NOT IN (?,?,?,?)').bind(...events.map(e => e.seq)),
    ...events.map((e, i) => db.prepare('UPDATE nc_audit SET seq=? WHERE seq=?').bind(i + 1, e.seq)),
  ])
  await h.restart(period === mar ? '2026-04-01T07:00:00Z' : '2026-06-01T07:00:00Z')
  assert.deepEqual((await h.database.prepare('SELECT seq,action,subject FROM nc_audit ORDER BY seq').all()).results,
    events.map((event, i) => ({ ...event, seq: i + 1 })))
  assert.deepEqual((await api('period-closes')).closes, [packet])
  await reconcile(expected, [period])
  return state
}

async function remove(h, seq) {
  const db = h.database
  const before = (await db.prepare('SELECT * FROM nc_audit ORDER BY seq').all()).results
  assert.equal(before.filter(row => row.seq === seq).length, 1)
  await fixture(db, ['nc_audit_no_delete'], [db.prepare('DELETE FROM nc_audit WHERE seq=?').bind(seq)])
  assert.deepEqual((await db.prepare('SELECT * FROM nc_audit ORDER BY seq').all()).results, before.filter(row => row.seq !== seq))
}

async function withheld(reader, period, options) {
  const answer = await reader.call(period, options)
  assert.equal(errorCode(answer), 'book_read_unavailable')
  assertWithheld(answer)
}

async function retainedRows(h) {
  return Promise.all(['nc_audit', 'nc_period_closes', 'nc_ledger_postings', 'nc_revenue_schedules',
    'nc_revenue_entries', 'nc_revenue_credits'].map(async table =>
    (await h.database.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()).results))
}

async function gap(h, owner, packet, seq, affected) {
  const { api, close, finance, invoice, ledger, reader } = await retained(h, owner, packet)
  const open = affected.at(-1)
  const basis = (await api('close-tieout?period=' + open)).basis
  const snapshot = async () => ({
    closes: await api('period-closes'), postings: await api('ledger-postings'), calls: ledger.calls.length,
    rows: await retainedRows(h),
  })
  await reader.agent.adopt(heldPolicy())
  const approved = await reader.approve(open)
  assert.equal((await reader.read(open, approved)).recognizedCents, 0)
  await remove(h, seq)
  await h.restart(packet === mar ? '2026-05-01T07:00:00Z' : '2026-06-01T07:00:00Z')
  const before = await snapshot()
  await withheld(reader, open, approved)
  await reader.agent.adopt(autonomousPolicy())
  for (const period of affected) {
    await withheld(reader, period)
    for (const report of ['revenue', 'revenue-journal']) {
      assert.deepEqual(await h.api(report + '?period=' + period, finance, undefined, 409), refused)
    }
  }
  const query = '?from=' + jan + '&to=' + open
  for (const path of ['revenue' + query, 'revenue-journal' + query, 'revenue/' + invoice, 'close-tieout?period=' + open]) {
    assert.deepEqual(await api(path, undefined, 409), refused)
  }
  for (const path of ['revenue', 'exports/revenue.csv', 'exports/revenue-journal.csv', 'revenue/' + invoice, 'close-tieout']) {
    const response = await h.raw('/app/' + path + (path === 'close-tieout' ? '?period=' + open : query), { cookie: finance })
    assert.equal(response.status, 409, path)
    assert.doesNotMatch(await response.text(), /Cents|\$\d+\.\d\d|rollforward,|pretax-billings-clearing/i)
  }
  assert.deepEqual(await api('close.scan', { period: open, basis, owner: (await api('me')).id }, 409), refused)
  assert.deepEqual(await close(open, 409), refused)
  const frozen = await reader.read(packet)
  assert.equal(frozen.closed, true)
  assert.equal(frozen.recognizedCents, packet === mar ? 290 : 0)
  assert.equal((await reader.read('2026-06')).recognizedCents, 0)
  assert.equal((await reader.read('2025-12')).recognizedCents, 0)
  assert.equal((await api('revenue?entity=imported&period=' + open)).months[0].recognizedCents, 0)
  assert.deepEqual(await snapshot(), before)
}

export const missingIssueFlow = (h, owner) => gap(h, owner, mar, 1, [jan, feb, apr])
export const missingCreditFlow = (h, owner) => gap(h, owner, apr, 3, [mar, may])
export const missingCloseFlow = (h, owner) => gap(h, owner, mar, 4, [jan, feb, apr])

export async function ambiguousFlow(h, owner) {
  const { api, reader, close } = await retained(h, owner, apr)
  // Even one matching event on each side makes a scalar lookup unsafe.
  for (const [seq, period] of [[1, jan], [3, mar], [4, feb]]) {
    const db = h.database
    const duplicate = await db.prepare(`INSERT INTO nc_audit(at,actor,action,subject,detail)
      SELECT at,actor,action,subject,detail FROM nc_audit WHERE seq=? RETURNING seq`).bind(seq).first('seq')
    assert.ok(duplicate > 4)
    await withheld(reader, period)
    await withheld(reader, may)
    assert.deepEqual(await api('revenue-journal?period=' + period, undefined, 409), refused)
    assert.deepEqual(await close(may, 409), refused)
    await remove(h, duplicate)
    assert.equal((await reader.read(may)).recognizedCents, 0)
  }
}

export async function retainedLateFlow(h, owner) {
  const { api, close, invoice, manual, reconcile, ledger } = await retained(h, owner, mar)
  const frozen = (await api('period-closes')).closes[0]
  const late = await manual('2026-01-20', '0.40')
  await api('credit.issue', { invoice, amount: '0.05', reason: 'April adjustment' })
  const expected = [...original.slice(0, 3), [apr, 0, 40, -5, 35, 0]]
  const report = await reconcile(expected, [mar])
  assert.deepEqual(report.contributions.filter(c => c.invoiceId === late).map(c => [c.period, c.adjustedFrom]), [[apr, jan], [apr, jan]])
  await h.restart('2026-05-01T07:00:00Z')
  await close(apr)
  const posted = await api('period-closes')
  assert.deepEqual(posted.closes[0], frozen)
  assert.equal(ledger.summary().at(-1), 'D:90:0.35 C:93:0.35')
  // Explicit ownership resolves the late invoice and the March credit even
  // without their issue events. The later packet stays authoritative.
  await remove(h, await h.database.prepare("SELECT seq FROM nc_audit WHERE action='invoice.issue' AND subject=?").bind(late).first('seq'))
  await remove(h, 3)
  await h.restart()
  await reconcile(expected, [mar, apr])
  assert.deepEqual(await api('period-closes'), posted)
}

export async function independentBookFlow(h, owner) {
  const { api, finance, reader } = await retained(h, owner, mar)
  const revision = async () => (await api('business')).revision
  const customer = (await api('customer.create', { external_id: 'independent', name: 'Independent', billing_email: 'independent@example.test' })).id
  const entity = (await api('entity.create', {
    revision: await revision(), legal_name: 'Independent issuer', address: '1 Synthetic Street',
    ein: '12-3456789', invoice_prefix: 'SUB', invoice_number_width: 4, payment_terms_days: 30,
    processor_account_ref: 'synthetic-processor', ledger_company_ref: 'synthetic-ledger', tax_registration: 'synthetic-tax',
  })).id
  await api('customer.entity', { revision: await revision(), customer, entity, confirm: true })
  const date = '2026-01-19'
  const { charge } = await api('charge.add', { customer, amount: '0.77', description: 'Independent service', effective_date: date, taxable: false })
  const { id } = await api('invoice.manual', { customer, charges: [charge], service_date: date })
  await api('invoice.approve', { invoice: id, acknowledge: true })
  await api('invoice.finalise', { invoice: id, issue_date: date })
  await remove(h, 1)
  await withheld(reader, apr)
  assert.deepEqual(await api('revenue?period=' + apr + '&entity=business', undefined, 409), refused)
  for (const filter of ['entity=' + entity, 'customer=' + customer]) {
    const query = '?period=' + apr + '&' + filter
    const report = await h.api('revenue' + query, finance)
    assert.equal(report.recognizedCents, 77)
    assert.deepEqual((await api('revenue-journal' + query)).sources, report.contributions)
    assert.equal((await h.raw('/app/exports/revenue.csv' + query, { cookie: finance })).status, 200)
  }
  assert.equal((await api('revenue/' + id)).contributions[0].adjustedFrom, jan)
}

export async function missingOpeningFlow(h, owner) {
  const expected = [original[0], [feb, -100, 0, 0, 0, -100], [mar, -100, 400, -10, 290, 0], original[3]]
  const { api, reader } = await retained(h, owner, mar, '2026-03-01', expected)
  await remove(h, 1)
  // No February activity, but the missing issue affects its opening asset.
  await withheld(reader, feb)
  assert.deepEqual(await api('revenue?period=' + feb, undefined, 409), refused)
  assert.equal((await api('period-closes/' + mar)).closes[0].packet.rollforward.openingCents, -100)
}

// Rehearse a code return against the exact same D1. Keep the old build
// offline for writes and inspect only the original packet and saved evidence.
export async function retainedReturnFlow(h, owner) {
  const base = process.env.NECTAR_BASE_SERVER
  assert.ok(base, 'Provide the saved original Worker build in NECTAR_BASE_SERVER')
  const { api, reader, ledger } = await retained(h, owner, mar)
  await remove(h, 1)
  const before = await retainedRows(h), calls = ledger.calls.length
  const packet = await api('period-closes')
  await withheld(reader, apr)
  await h.restart(undefined, base)
  assert.deepEqual(await api('period-closes'), packet)
  assert.deepEqual(await retainedRows(h), before)
  await h.restart(undefined, 'dist/server')
  await withheld(reader, jan)
  await withheld(reader, apr)
  assert.deepEqual(await api('period-closes'), packet)
  assert.deepEqual(await retainedRows(h), before)
  assert.equal(ledger.calls.length, calls)
}
