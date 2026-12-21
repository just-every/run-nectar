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

async function packetHistory(h, owner, period, issueDate, serviceDate, deferCredit) {
  const state = await history(h, owner, issueDate, serviceDate, deferCredit)
  const { api, close } = state
  await close(jan)
  await close(feb)
  await close(mar)
  if (period === apr) {
    await h.restart('2026-05-01T07:00:00Z')
    await close(apr)
  }
  const packet = (await api('period-closes/' + period)).closes[0]
  return { state, packet }
}

async function retained(h, owner, period, issueDate, expected = original, serviceDate, deferCredit = false) {
  const { state, packet } = await packetHistory(h, owner, period, issueDate, serviceDate, deferCredit)
  const { api, invoice, reconcile } = state
  if (deferCredit) {
    await h.advanceClock('2026-04-01T06:59:59Z')
    await api('credit.issue', { invoice, amount: '0.10', reason: 'March local adjustment' })
  }
  const db = h.database
  const events = (await db.prepare(`SELECT seq,action,subject FROM nc_audit
    WHERE action IN ('invoice.issue','credit.issue') OR (action='revenue.close' AND subject=?) ORDER BY seq`).bind(packet.id).all()).results
  assert.deepEqual(events.map(e => e.action), ['invoice.issue', 'invoice.issue',
    ...(deferCredit ? ['revenue.close', 'credit.issue'] : ['credit.issue', 'revenue.close'])])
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

// Leave exactly one surviving issue, byte-for-byte identical except for
// its sequence. No reader can observe a duplicate, even between statements.
async function laterCopy(h, seq) {
  const db = h.database
  const [audit, ...financial] = await retainedRows(h)
  assert.deepEqual(audit.map(row => row.seq), [1, 2, 3, 4])
  const [packet] = financial[0]
  const keys = JSON.parse(packet.keys_json)
  if (packet.period === apr) assert.deepEqual(keys, [])
  else {
    // The first packet itself witnesses a credit on the January invoice.
    for (const kind of ['credit-billing', 'credit-recognition']) {
      assert.ok(keys.includes([audit[0].subject, kind, audit[2].subject, mar, -10].join('|')))
    }
  }
  const source = audit[seq - 1]
  assert.equal(source.action, seq === 1 ? 'invoice.issue' : 'credit.issue')
  await fixture(db, ['nc_audit_no_delete'], [
    db.prepare('INSERT INTO nc_audit(at,actor,action,subject,detail) SELECT at,actor,action,subject,detail FROM nc_audit WHERE seq=?').bind(seq),
    db.prepare('DELETE FROM nc_audit WHERE seq=?').bind(seq),
  ])
  const [after, ...retained] = await retainedRows(h)
  const last = after.at(-1).seq
  assert.ok(last > 4)
  assert.deepEqual(after, [...audit.filter(row => row.seq !== seq), { ...source, seq: last }])
  assert.deepEqual(retained, financial)
}

async function withheld(reader, period, options) {
  const answer = await reader.call(period, options)
  assert.equal(errorCode(answer), 'book_read_unavailable')
  assertWithheld(answer)
}

async function retainedRows(h) {
  return Promise.all(['nc_audit', 'nc_period_closes', 'nc_ledger_postings', 'nc_revenue_schedules',
    'nc_revenue_entries', 'nc_revenue_credits', 'nc_invoices', 'nc_credit_notes',
    'nc_assurance_cases', 'nc_assurance_observations'].map(async table =>
    (await h.database.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()).results))
}

async function gap(h, owner, packet, seq, affected, change = remove, expected, serviceDate) {
  const { api, close, finance, invoice, ledger, reader } = await retained(h, owner, packet, undefined, expected, serviceDate)
  const open = affected.at(-1)
  const basis = (await api('close-tieout?period=' + open)).basis
  const customer = (await api('revenue/' + invoice)).invoice.customerId
  const intact = async period => {
    const query = '?period=' + period
    const csv = async name => {
      const response = await h.raw('/app/exports/' + name + '.csv' + query, { cookie: finance })
      assert.equal(response.status, 200)
      return response.text()
    }
    return [await reader.read(period), await h.api('revenue' + query, finance), await h.api('revenue-journal' + query, finance),
      await csv('revenue'), await csv('revenue-journal')]
  }
  const unchanged = await intact(packet)
  const snapshot = async () => ({
    closes: await api('period-closes'), postings: await api('ledger-postings'), calls: ledger.calls.length,
    rows: await retainedRows(h),
  })
  await reader.agent.adopt(heldPolicy())
  const approved = await reader.approve(open)
  assert.equal((await reader.read(open, approved)).recognizedCents, 0)
  const pending = await reader.hold(affected[0])
  const prior = await reader.approve(affected[0])
  const detail = await change(h, seq, { api, finance, reader, approved, prior, affected }) ?? invoice
  await withheld(reader, affected[0], prior)
  await withheld(reader, open, approved)
  await h.restart(packet === mar ? '2026-05-01T07:00:00Z' : '2026-06-01T07:00:00Z')
  const before = await snapshot()
  await withheld(reader, affected[0], prior)
  await withheld(reader, open, approved)
  const { approval } = (await reader.agent.decideApproval(pending)).body
  assert.deepEqual([approval.state, approval.code], ['refused', 'book_read_unavailable'])
  await withheld(reader, affected[0], { requestState: pending.result.requestState })
  await reader.reject(open)
  await reader.agent.adopt(autonomousPolicy())
  for (const period of affected) {
    await withheld(reader, period)
    for (const report of ['revenue', 'revenue-journal']) {
      assert.deepEqual(await h.api(report + '?period=' + period, finance, undefined, 409), refused)
      const csv = await h.raw('/app/exports/' + report + '.csv?period=' + period, { cookie: finance })
      assert.equal(csv.status, 409)
      assert.doesNotMatch(await csv.text(), /Cents|rollforward,|pretax-billings-clearing/i)
    }
  }
  const query = '?from=' + jan + '&to=' + open
  for (const path of ['revenue' + query, 'revenue-journal' + query, 'revenue/' + detail, 'close-tieout?period=' + open,
    'revenue' + query + '&customer=' + customer, 'revenue-journal' + query + '&entity=business']) {
    assert.deepEqual(await api(path, undefined, 409), refused)
  }
  for (const path of ['revenue', 'exports/revenue.csv', 'exports/revenue-journal.csv', 'revenue/' + detail, 'close-tieout']) {
    const response = await h.raw('/app/' + path + (path === 'close-tieout' ? '?period=' + open : query), { cookie: finance })
    assert.equal(response.status, 409, path)
    assert.doesNotMatch(await response.text(), /Cents|\$\d+\.\d\d|rollforward,|pretax-billings-clearing/i)
  }
  assert.deepEqual(await api('close.scan', { period: open, basis, owner: (await api('me')).id }, 409), refused)
  assert.deepEqual(await close(open, 409), refused)
  await h.restart()
  await withheld(reader, open)
  assert.deepEqual(await intact(packet), unchanged)
  if (seq === 3) {
    assert.equal((await reader.read(jan)).recognizedCents, 100)
    assert.equal((await reader.read(feb)).openingCents, -100)
  }
  const frozen = await reader.read(packet)
  assert.equal(frozen.closed, true)
  assert.equal(frozen.recognizedCents, packet === mar ? 290 : 0)
  assert.equal((await reader.read('2026-06')).recognizedCents, 0)
  assert.equal((await reader.read('2025-12')).recognizedCents, 0)
  assert.equal((await api('revenue?entity=imported&period=' + open)).months[0].recognizedCents, 0)
  assert.deepEqual(await snapshot(), before)
}

export const replacedInvoiceFlow = (h, owner) => gap(h, owner, mar, 1, [jan, feb, apr], laterCopy)
export const unownedInvoiceFlow = (h, owner) => gap(h, owner, apr, 1, [jan, feb, may], laterCopy)
export const replacedCreditFlow = (h, owner) => gap(h, owner, apr, 3, [mar, may], laterCopy)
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

// Compacting the fixture prefix does not reset SQLite's allocation counter.
// Keep all real subsequent actions in order for the contiguous controls.
async function contiguousTail(h, boundary) {
  const db = h.database
  const tail = (await db.prepare('SELECT seq FROM nc_audit WHERE seq>? ORDER BY seq').bind(boundary).all()).results
  assert.ok(tail[0].seq > boundary + 1)
  await fixture(db, ['nc_audit_no_update'], tail.map(({ seq }, i) =>
    db.prepare('UPDATE nc_audit SET seq=? WHERE seq=?').bind(boundary + i + 1, seq)))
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

// Genuine late issues, even with a gap before the close and equal audit
// times. Backdate only the disposable business clock for the credit notes.
export async function sparseLateFlow(h, owner) {
  const { api, close, finance, invoice, ledger, manual, reader, reconcile } = await retained(h, owner, apr)
  const packet = (await api('period-closes')).closes[0]
  assert.deepEqual([packet.packet.contributions, packet.postings], [0, []])
  const db = h.database
  await fixture(db, ['nc_audit_no_update'], [db.prepare('UPDATE nc_audit SET seq=5 WHERE seq=4')])
  await h.advanceClock('2026-04-01T06:59:59Z')
  const late = await manual('2026-01-20', '0.40')
  const direct = await api('credit.issue', { invoice: late, amount: '0.05', reason: 'Late credit' })
  const { request } = await api('credit.prepare', { invoice, amount: '0.03', reason: 'Reviewed credit' })
  const reviewed = await api('credit.approve', { request })
  await fixture(h.database, ['nc_audit_no_update'], [
    h.database.prepare('UPDATE nc_audit SET at=(SELECT at FROM nc_audit WHERE seq=5)'),
  ])
  await h.restart('2026-06-01T07:00:00Z')
  const audit = (await h.database.prepare('SELECT seq,at FROM nc_audit ORDER BY seq').all()).results
  assert.deepEqual(audit.slice(0, 4).map(row => row.seq), [1, 2, 3, 5])
  assert.equal(new Set(audit.map(row => row.at)).size, 1)
  await reconcile(original, [apr])
  const report = await h.api('revenue?period=' + may, finance)
  const signed = await reader.read(may)
  assert.deepEqual([signed.billingsCents, signed.creditsCents, signed.recognizedCents, signed.closingCents], [40, -8, 32, 0])
  for (const [id, from, amount] of [[late, jan, 40], [direct.credit, mar, -5], [reviewed.credit, mar, -3]]) {
    assert.deepEqual(report.contributions.filter(c => (c.creditId ?? c.invoiceId) === id).map(c => [c.adjustedFrom, c.amountCents]),
      [[from, amount], [from, amount]])
  }
  await close(may)
  assert.equal(ledger.summary().at(-1), 'D:90:0.32 C:93:0.32')
  await remove(h, await h.database.prepare("SELECT seq FROM nc_audit WHERE subject=? AND action='credit.issue'").bind(reviewed.credit).first('seq'))
  await h.restart()
  assert.deepEqual(await reader.read(may), { ...signed, closed: true })
  assert.deepEqual((await api('period-closes')).closes[0], packet)
  assert.deepEqual((await api('revenue?period=' + may)).contributions, report.contributions)
}

// Inspect the bad projection on the original Worker on the same disposable
// D1. Never close or post with that build. Return to the corrected Worker.
async function sequenceReturn(h, owner, packet, seq, expected) {
  const base = process.env.NECTAR_BASE_SERVER
  assert.ok(base, 'Provide the saved original Worker build in NECTAR_BASE_SERVER')
  const { api, finance, ledger, reader } = await retained(h, owner, packet)
  await laterCopy(h, seq)
  const before = await retainedRows(h), calls = ledger.calls.length
  const open = expected.at(-1)[0]
  await withheld(reader, open)
  await h.restart(undefined, base)
  const query = '?from=' + jan + '&to=' + open
  const report = await h.api('revenue' + query, finance)
  const journal = await h.api('revenue-journal' + query, finance)
  assert.deepEqual(report.months.map(m => [m.period, m.openingCents, m.billingsCents, m.creditsCents, m.recognizedCents, m.closingCents]), expected)
  assert.deepEqual(journal.sources, report.contributions)
  assert.equal(journal.periods.length, expected.length)
  for (const [i, { debitCents, creditCents, ...month }] of journal.periods.entries()) {
    assert.equal(debitCents, creditCents)
    assert.deepEqual(month, report.months[i])
    const { openingAccruedContractAssetCents, openingDeferredLiabilityCents, ...totals } = month
    assert.deepEqual(await reader.read(month.period), { available: true, currency: 'USD', ...totals })
  }
  assert.deepEqual(await retainedRows(h), before)
  await h.restart(undefined, 'dist/server')
  await withheld(reader, seq === 1 ? jan : mar)
  await withheld(reader, open)
  assert.deepEqual(await api('revenue' + query, undefined, 409), refused)
  assert.deepEqual(await retainedRows(h), before)
  assert.equal(ledger.calls.length, calls)
}

export const invoiceReturnFlow = (h, owner) => sequenceReturn(h, owner, mar, 1,
  [[jan, 0, 0, 0, 0, 0], [feb, 0, 0, 0, 0, 0], original[2], [apr, 0, 100, 0, 100, 0]])
export const creditReturnFlow = (h, owner) => sequenceReturn(h, owner, apr, 3,
  [original[0], original[1], [mar, 0, 300, 0, 300, 0], original[3], [may, 0, 0, -10, -10, 0]])

// A hole before the parent excludes the late credit itself, but could
// hold the empty close. Check both risks separately.
export async function creditWindowFlow(h, owner) {
  const { api, close, invoice, reader, reconcile } = await retained(h, owner, apr)
  const db = h.database
  await fixture(db, ['nc_audit_no_update'], [4, 3, 2, 1].map(seq =>
    db.prepare('UPDATE nc_audit SET seq=seq+1 WHERE seq=?').bind(seq)))
  await h.advanceClock('2026-04-01T06:59:59Z')
  const { credit } = await api('credit.issue', { invoice, amount: '0.07', reason: 'Late March credit' })
  await h.restart('2026-06-01T07:00:00Z')
  for (const period of [jan, feb, mar, may]) await withheld(reader, period)
  assert.deepEqual(await close(may, 409), refused)
  // Compact the prefix. The allocation gap after the close alone still
  // admits both orders. Compact that tail too before testing a lone
  // gap after the parent where the credit itself could fit.
  await fixture(h.database, ['nc_audit_no_update'], [2, 3, 4, 5].map(seq =>
    h.database.prepare('UPDATE nc_audit SET seq=seq-1 WHERE seq=?').bind(seq)))
  await withheld(reader, mar)
  await withheld(reader, may)
  await contiguousTail(h, 4)
  await reconcile(original, [apr])
  const mayReport = await api('revenue?period=' + may)
  assert.deepEqual(mayReport.contributions.map(c => [c.creditId, c.adjustedFrom, c.amountCents]),
    [[credit, mar, -7], [credit, mar, -7]])
  assert.equal((await reader.read(may)).recognizedCents, -7)

  await fixture(h.database, ['nc_audit_no_update'], [
    h.database.prepare('UPDATE nc_audit SET seq=seq+1 WHERE seq=5'),
    h.database.prepare('UPDATE nc_audit SET seq=5 WHERE seq=4'),
  ])
  await withheld(reader, mar)
  await withheld(reader, may)
  assert.deepEqual(await close(may, 409), refused)
  assert.equal((await reader.read(jan)).recognizedCents, 100)
}

// Even without a visible hole the invoice cannot have arrived after
// the packet that already owns a credit against it.
export async function packetConflictFlow(h, owner) {
  const { api, close, reader } = await retained(h, owner, mar)
  await laterCopy(h, 1)
  const db = h.database
  await fixture(db, ['nc_audit_no_update'], [2, 3, 4].map(seq =>
    db.prepare('UPDATE nc_audit SET seq=seq-1 WHERE seq=?').bind(seq)))
  await h.restart('2026-05-01T07:00:00Z')
  await withheld(reader, jan)
  await withheld(reader, apr)
  assert.deepEqual(await api('revenue?period=' + feb, undefined, 409), refused)
  assert.deepEqual(await close(apr, 409), refused)
  assert.equal((await reader.read(mar)).recognizedCents, 290)
}

// Keep the native prefix through credit issue, including approval and all
// intervening actions. Replace the earlier closes with just the empty April.
async function nativeApril(h, owner) {
  const { state, packet } = await packetHistory(h, owner, apr)
  const db = h.database
  await fixture(db, ['nc_period_closes_keep', 'nc_ledger_postings_keep', 'nc_audit_no_delete', 'nc_audit_no_update'], [
    db.prepare('DELETE FROM nc_period_closes WHERE period<>?').bind(apr),
    db.prepare("DELETE FROM nc_ledger_postings WHERE kind='period_close' AND period<>?").bind(apr),
    db.prepare('DELETE FROM nc_audit WHERE seq BETWEEN 22 AND 27'),
    db.prepare('UPDATE nc_audit SET seq=22 WHERE seq=28 AND subject=?').bind(packet.id),
  ])
  await h.restart('2026-06-01T07:00:00Z')
  assert.deepEqual((await state.api('period-closes')).closes, [packet])
  await state.reconcile(original, [apr])
  return state
}

async function paired(h, owner, native) {
  const { api, close, finance, invoice, ledger, reader } = native
    ? await nativeApril(h, owner) : await retained(h, owner, apr)
  const [parent, credit, boundary, later] = native ? [13, 21, 22, 29] : [1, 3, 4, 11]
  await reader.agent.adopt(heldPolicy())
  const approved = await reader.approve(mar)
  const month = await reader.read(mar, approved)
  assert.deepEqual([month.openingCents, month.creditsCents, month.recognizedCents], [0, -10, 290])
  const pending = await reader.hold(mar)
  const [audit, ...financial] = await retainedRows(h)
  assert.deepEqual(audit.map(e => e.seq), Array.from({ length: boundary }, (_, i) => i + 1))
  const event = seq => audit[seq - 1]
  if (native) assert.deepEqual([event(12).action, event(12).subject], ['invoice.approve', invoice])
  assert.deepEqual([event(parent).action, event(parent).subject], ['invoice.issue', invoice])
  assert.equal(event(credit).action, 'credit.issue')
  assert.equal(event(boundary).action, 'revenue.close')
  assert.deepEqual(JSON.parse(financial[0][0].keys_json), [])
  const db = h.database
  await fixture(db, ['nc_audit_no_update'], [parent, credit].map((seq, i) =>
    db.prepare('UPDATE nc_audit SET seq=? WHERE seq=?').bind(later + i, seq)))
  const before = await retainedRows(h), calls = ledger.calls.length
  assert.deepEqual(before, [[...audit.filter(e => e.seq !== parent && e.seq !== credit),
    { ...event(parent), seq: later }, { ...event(credit), seq: later + 1 }], ...financial])

  // The parent nets to zero before March. Only the credit can block March alone.
  await withheld(reader, mar, approved)
  const base = process.env.NECTAR_BASE_SERVER
  assert.ok(base, 'Provide the saved original Worker build in NECTAR_BASE_SERVER')
  await h.restart(undefined, base)
  const displaced = await reader.read(mar, approved)
  assert.deepEqual([displaced.openingCents, displaced.creditsCents, displaced.recognizedCents], [0, 0, 300])
  assert.equal((await h.api('revenue?period=' + mar, finance)).recognizedCents, 300)
  assert.deepEqual(await retainedRows(h), before)
  await h.restart(undefined, 'dist/server')
  await withheld(reader, mar, approved)
  const { approval } = (await reader.agent.decideApproval(pending)).body
  assert.deepEqual([approval.state, approval.code], ['refused', 'book_read_unavailable'])
  await withheld(reader, mar, { requestState: pending.result.requestState })
  await reader.agent.adopt(autonomousPolicy())
  for (const period of [jan, feb, mar, may]) await withheld(reader, period)
  for (const query of ['?period=' + mar, '?from=' + mar + '&to=' + apr, '?from=' + jan + '&to=' + may]) {
    for (const report of ['revenue', 'revenue-journal']) {
      assert.deepEqual(await h.api(report + query, finance, undefined, 409), refused)
      const csv = await h.raw('/app/exports/' + report + '.csv' + query, { cookie: finance })
      assert.equal(csv.status, 409)
      assert.doesNotMatch(await csv.text(), /Cents|rollforward,|pretax-billings-clearing/i)
    }
  }
  assert.deepEqual(await close(may, 409), refused)
  assert.equal((await reader.read(apr)).closed, true)
  assert.equal((await reader.read('2026-06')).recognizedCents, 0)
  assert.deepEqual(await retainedRows(h), before)
  assert.equal(ledger.calls.length, calls)
}

export const pairedIssueFlow = (h, owner) => paired(h, owner, false)
export const nativePairFlow = (h, owner) => paired(h, owner, true)

// Two adjacent slots after approval can hold both issues. Move approval
// one slot forward and only the parent fits. Keep arithmetic inside SQLite.
async function adjacentPair(h, owner, legacy) {
  if (legacy) {
    assert.ok(process.env.NECTAR_BASE_SERVER)
    await h.restart(undefined, process.env.NECTAR_BASE_SERVER)
  }
  const { api, reader } = await nativeApril(h, owner)
  if (legacy) await h.restart(undefined, 'dist/server')
  assert.equal(!!(await api('period-closes')).closes[0].packet.issueWitness, !legacy)
  const db = h.database
  await fixture(db, ['nc_audit_no_update'], [
    db.prepare(`UPDATE nc_audit SET seq=9007199254740992 + CASE seq
      WHEN 12 THEN 0 WHEN 22 THEN 3 WHEN 13 THEN 4 WHEN 21 THEN 5 END
      WHERE seq IN (12,13,21,22)`),
  ])
  await withheld(reader, mar)
  assert.deepEqual(await api('revenue?period=' + mar, undefined, 409), refused)
  await fixture(db, ['nc_audit_no_update'], [
    db.prepare('UPDATE nc_audit SET seq=seq+1 WHERE seq=9007199254740992'),
  ])
  await withheld(reader, jan)
  // Moving approval and parent also vacated 12 and 13 before the March
  // invoice. Either could hold April's close, independently of the pair.
  await withheld(reader, mar)
  await fixture(db, ['nc_audit_no_update'], Array.from({ length: 7 }, (_, i) =>
    db.prepare('UPDATE nc_audit SET seq=seq-2 WHERE seq=?').bind(14 + i)))
  await withheld(reader, jan)
  await fixture(db, ['nc_audit_no_update'], [
    db.prepare('UPDATE nc_audit SET seq=seq-1 WHERE seq=9007199254740993'),
  ])
  await withheld(reader, mar)
  assert.deepEqual(await api('revenue?period=' + mar, undefined, 409), refused)
  await fixture(db, ['nc_audit_no_update'], [
    db.prepare('UPDATE nc_audit SET seq=seq+1 WHERE seq=9007199254740992'),
  ])
  await withheld(reader, jan)
  if (legacy) {
    const month = await reader.read(mar)
    assert.deepEqual([month.openingCents, month.creditsCents, month.recognizedCents], [0, 0, 300])
  } else {
    // Even when only the parent fits, the witnessed credit cannot be late.
    await withheld(reader, mar)
    assert.deepEqual(await api('revenue?period=' + mar, undefined, 409), refused)
  }
}

export const adjacentPairFlow = (h, owner) => adjacentPair(h, owner, false)
export const legacyAdjacentPairFlow = (h, owner) => adjacentPair(h, owner, true)

// Move only the empty close across a genuine late issue. The retained
// packet and both balanced journals cannot distinguish these histories.
async function displacedClose(h, owner, isCredit) {
  const { api, close, finance, invoice, ledger, manual, reader, reconcile } = await retained(h, owner, apr)
  await h.advanceClock('2026-04-01T06:59:59Z')
  const id = isCredit
    ? (await api('credit.issue', { invoice, amount: '0.07', reason: 'Late March credit' })).credit
    : await manual('2026-03-20', '0.40')
  const amount = isCredit ? -7 : 40
  const db = h.database
  await fixture(db, ['nc_audit_no_update', 'nc_audit_no_delete'], [
    db.prepare('DELETE FROM nc_audit WHERE seq>4 AND NOT (subject=? AND action=?)').bind(id, isCredit ? 'credit.issue' : 'invoice.issue'),
    db.prepare('UPDATE nc_audit SET seq=5 WHERE seq>4'),
    ...(isCredit ? [] : [db.prepare('UPDATE nc_audit SET at=(SELECT at FROM nc_audit WHERE seq=4)')]),
  ])
  await h.restart('2026-06-01T07:00:00Z')
  const packet = await api('period-closes')
  const saved = await retainedRows(h), calls = ledger.calls.length
  const [audit, ...financial] = saved
  assert.deepEqual(audit.map(e => e.seq), [1, 2, 3, 4, 5])
  assert.equal(audit[3].action, 'revenue.close')
  assert.equal(audit[4].subject, id)
  assert.deepEqual(JSON.parse(financial[0][0].keys_json), [])
  if (!isCredit) assert.equal(new Set(audit.map(e => e.at)).size, 1)
  await reader.agent.adopt(heldPolicy())
  const approved = await reader.approve(mar)
  const pending = await reader.hold(mar)
  const check = async (delta, options) => {
    assert.equal((await reader.read(mar, options)).recognizedCents, 290 + delta)
    const query = '?from=' + mar + '&to=' + may
    const report = await h.api('revenue' + query, finance)
    const journal = await h.api('revenue-journal' + query, finance)
    assert.deepEqual(report.months.map(m => m.recognizedCents), [290 + delta, 0, amount - delta])
    assert.deepEqual(journal.sources, report.contributions)
    for (const month of journal.periods) assert.equal(month.debitCents, month.creditCents)
    assert.deepEqual(await api('period-closes'), packet)
  }
  await check(0, approved)
  const move = async seq => fixture(h.database, ['nc_audit_no_update'], [
    h.database.prepare("UPDATE nc_audit SET seq=? WHERE action='revenue.close'").bind(seq),
  ])
  await move(6)
  const moved = await retainedRows(h)
  assert.deepEqual(moved, [[...audit.slice(0, 3), audit[4], { ...audit[3], seq: 6 }], ...financial])
  const base = process.env.NECTAR_BASE_SERVER
  assert.ok(base)
  await h.restart(undefined, base)
  await check(amount, approved)
  await h.restart(undefined, 'dist/server')
  await withheld(reader, mar, approved)
  await move(4)
  await check(0, approved)
  await move(6)
  const { approval } = (await reader.agent.decideApproval(pending)).body
  assert.deepEqual([approval.state, approval.code], ['refused', 'book_read_unavailable'])
  await withheld(reader, mar, { requestState: pending.result.requestState })
  await reader.agent.adopt(autonomousPolicy())
  for (const period of [mar, may]) await withheld(reader, period)
  for (const query of ['?period=' + mar, '?period=' + may, '?from=' + mar + '&to=' + apr, '?from=' + jan + '&to=' + may]) {
    for (const report of ['revenue', 'revenue-journal']) {
      assert.deepEqual(await h.api(report + query, finance, undefined, 409), refused)
      const csv = await h.raw('/app/exports/' + report + '.csv' + query, { cookie: finance })
      assert.equal(csv.status, 409)
      assert.doesNotMatch(await csv.text(), /Cents|rollforward,|pretax-billings-clearing/i)
    }
  }
  for (const path of ['revenue/' + (isCredit ? invoice : id), 'close-tieout?period=' + may]) {
    assert.deepEqual(await api(path, undefined, 409), refused)
  }
  assert.deepEqual(await close(may, 409), refused)
  assert.equal((await reader.read(jan)).recognizedCents, 100)
  assert.equal((await reader.read(feb)).openingCents, -100)
  assert.equal((await reader.read(apr)).closed, true)
  assert.equal((await reader.read('2026-06')).recognizedCents, 0)
  assert.deepEqual(await api('period-closes'), packet)
  assert.deepEqual(await retainedRows(h), moved)
  await move(4)
  await h.restart()
  await reconcile(original, [apr])
  assert.equal((await reader.read(may)).recognizedCents, amount)
  await check(0)
  assert.deepEqual(await retainedRows(h), saved)
  assert.equal(ledger.calls.length, calls)
  // The contiguous 1..5 history supports a real late posting.
  await close(may)
  await h.restart()
  const posted = await reader.read(may)
  assert.deepEqual([posted.closed, posted.recognizedCents], [true, amount])
  assert.equal((await reader.read(mar)).recognizedCents, 290)
  assert.deepEqual((await api('period-closes')).closes[0], packet.closes[0])
}

export const displacedCreditCloseFlow = (h, owner) => displacedClose(h, owner, true)
export const displacedInvoiceCloseFlow = (h, owner) => displacedClose(h, owner, false)

// Moving the close earlier leaves a visible hole only when a subsequent
// action survives. February has no activity but its opening depends on 1.
export async function earlierCloseFlow(h, owner) {
  const expected = [original[0], [feb, -100, 0, 0, 0, -100], [mar, -100, 400, -10, 290, 0], original[3]]
  const { api, reader, close, reconcile } = await retained(h, owner, apr, '2026-03-01', expected)
  await api('customer.create', { external_id: 'later', name: 'Later', billing_email: 'later@example.test' })
  const db = h.database
  await fixture(db, ['nc_audit_no_update'], [
    db.prepare('UPDATE nc_audit SET seq=6 WHERE seq>4'),
    ...[4, 3, 2, 1].map(seq => db.prepare('UPDATE nc_audit SET seq=seq+1 WHERE seq=?').bind(seq)),
  ])
  const [audit, ...financial] = await retainedRows(h)
  assert.deepEqual(audit.map(e => e.seq), [2, 3, 4, 5, 6])
  assert.equal(audit[3].action, 'revenue.close')
  await fixture(db, ['nc_audit_no_update'], [db.prepare('UPDATE nc_audit SET seq=1 WHERE seq=5')])
  await h.restart()
  for (const period of [jan, feb, mar, may]) {
    await withheld(reader, period)
    assert.deepEqual(await api('revenue?period=' + period, undefined, 409), refused)
    assert.deepEqual(await api('revenue-journal?period=' + period, undefined, 409), refused)
  }
  assert.deepEqual(await close(may, 409), refused)
  assert.equal((await reader.read(apr)).closed, true)
  assert.deepEqual(await retainedRows(h), [[{ ...audit[3], seq: 1 }, ...audit.slice(0, 3), audit[4]], ...financial])
  await fixture(h.database, ['nc_audit_no_update'], [
    h.database.prepare('UPDATE nc_audit SET seq=5 WHERE seq=1'),
    ...[2, 3, 4, 5, 6].map(seq => h.database.prepare('UPDATE nc_audit SET seq=seq-1 WHERE seq=?').bind(seq)),
  ])
  await reconcile(expected, [apr])
}

// Repeat the parent prerequisite control with a packet that independently
// witnesses both invoices. Slot 1 cannot hold the credit or this close.
export async function witnessedWindowFlow(h, owner) {
  const { api, invoice, reader, reconcile } = await retained(h, owner, mar)
  const db = h.database
  await fixture(db, ['nc_audit_no_update'], [4, 3, 2, 1].map(seq =>
    db.prepare('UPDATE nc_audit SET seq=seq+1 WHERE seq=?').bind(seq)))
  await h.advanceClock('2026-02-01T07:59:59Z')
  const { credit } = await api('credit.issue', { invoice, amount: '0.07', reason: 'Late January credit' })
  await h.restart('2026-05-01T07:00:00Z')
  await withheld(reader, jan)
  await withheld(reader, apr)
  await contiguousTail(h, 5)
  const report = await reconcile([...original.slice(0, 3), [apr, 0, 0, -7, -7, 0]], [mar])
  assert.deepEqual(report.contributions.filter(c => c.creditId === credit).map(c => [c.period, c.adjustedFrom, c.amountCents]),
    [[apr, jan, -7], [apr, jan, -7]])
  await fixture(h.database, ['nc_audit_no_update'], [2, 3, 4].map(seq =>
    h.database.prepare('UPDATE nc_audit SET seq=seq-1 WHERE seq=?').bind(seq)))
  await withheld(reader, jan)
  await withheld(reader, apr)
  assert.equal((await reader.read(mar)).recognizedCents, 290)
}

// An adjacent preparation excludes earlier holes. A new hole after the
// credit could still hold the close.
// The two sequences 2^53 and 2^53+1 must still compare differently.
export async function exactCloseFlow(h, owner) {
  const { api, invoice, reader } = await retained(h, owner, apr)
  await h.advanceClock('2026-04-01T06:59:59Z')
  const { request } = await api('credit.prepare', { invoice, amount: '0.07', reason: 'Late March credit' })
  await api('credit.approve', { request })
  await h.restart('2026-06-01T07:00:00Z')
  await api('customer.create', { external_id: 'tail', name: 'Tail', billing_email: 'tail@example.test' })
  const db = h.database
  await fixture(db, ['nc_audit_no_update'], [
    db.prepare("UPDATE nc_audit SET seq=9007199254740993 WHERE action='customer.create'"),
    db.prepare("UPDATE nc_audit SET seq=9007199254740992 WHERE seq>4 AND action='credit.issue'"),
  ])
  // With room for the issue and close after preparation, even this
  // genuine late adjustment is ambiguous. Put preparation immediately
  // before issue to isolate the effect of the slot after issue.
  await withheld(reader, mar)
  await withheld(reader, may)
  await fixture(db, ['nc_audit_no_update'], [
    db.prepare("UPDATE nc_audit SET seq=9007199254740991 WHERE action='credit.prepare'"),
  ])
  assert.equal((await reader.read(mar)).recognizedCents, 290)
  assert.equal((await reader.read(may)).recognizedCents, -7)
  await fixture(db, ['nc_audit_no_update'], [
    db.prepare('UPDATE nc_audit SET seq=seq+1 WHERE seq=9007199254740993'),
  ])
  await withheld(reader, mar)
  await withheld(reader, may)
  assert.equal((await reader.read(feb)).openingCents, -100)
  assert.equal((await reader.read(apr)).closed, true)
}

// The issue could have occupied 3 and the empty close 4. The surviving
// order alone would also fit a genuine late issue after an unrelated loss.
async function afterClose(h, seq, { api, finance, reader, approved, prior, affected }) {
  const db = h.database
  const [audit, ...financial] = await retainedRows(h)
  assert.deepEqual(audit.map(e => e.seq), [1, 2, 3, 4])
  assert.deepEqual(JSON.parse(financial[0][0].keys_json), [])
  const source = audit[seq - 1]
  const credit = seq === 3
  assert.equal(source.action, credit ? 'credit.issue' : 'invoice.issue')
  assert.equal((await reader.read(affected[0], prior)).recognizedCents, credit ? 290 : 400)
  assert.equal(audit[3].action, 'revenue.close')
  const packet = await api('period-closes')
  await fixture(db, ['nc_audit_no_update'], [
    db.prepare('UPDATE nc_audit SET seq=5 WHERE seq=?').bind(seq),
    ...(credit ? [] : [db.prepare('UPDATE nc_audit SET seq=2 WHERE seq=3')]),
  ])
  await withheld(reader, affected[0], prior)
  await withheld(reader, may, approved)
  await fixture(db, ['nc_audit_no_update'], [db.prepare('UPDATE nc_audit SET seq=3 WHERE seq=4')])
  const moved = [[audit[0], credit ? audit[1] : { ...audit[2], seq: 2 },
    { ...audit[3], seq: 3 }, { ...source, seq: 5 }], ...financial]
  assert.deepEqual(await retainedRows(h), moved)
  const base = process.env.NECTAR_BASE_SERVER
  assert.ok(base)
  await h.restart(undefined, base)
  const query = '?from=' + jan + '&to=' + may
  const report = await h.api('revenue' + query, finance)
  const journal = await h.api('revenue-journal' + query, finance)
  const amounts = credit ? [100, 0, 300, 0, -10] : [100, 0, -10, 0, 300]
  assert.deepEqual(report.months.map(m => m.recognizedCents), amounts)
  assert.equal(report.months[1].openingCents, -100)
  assert.deepEqual(journal.sources, report.contributions)
  assert.equal(journal.periods.length, 5)
  for (const month of journal.periods) assert.equal(month.debitCents, month.creditCents)
  assert.equal((await reader.read(affected[0], prior)).recognizedCents, credit ? 300 : 100)
  assert.equal((await reader.read(may, approved)).recognizedCents, amounts.at(-1))
  assert.deepEqual(await api('period-closes'), packet)
  assert.deepEqual(await retainedRows(h), moved)
  await h.restart(undefined, 'dist/server')
  assert.deepEqual(await retainedRows(h), moved)
  if (!credit) return source.subject
}

export const afterCloseCreditFlow = (h, owner) => gap(h, owner, apr, 3, [mar, may], afterClose)
// The second invoice earns in January and bills in March. Its missing
// placement also changes February's opening, without any February service.
export const afterCloseInvoiceFlow = (h, owner) => gap(h, owner, apr, 2, [jan, feb, mar, may], afterClose,
  [[jan, 0, 0, 0, 400, -400], [feb, -400, 100, 0, 0, -300], [mar, -300, 300, -10, -10, 0], original[3]], '2026-01-15')

// Reuse the same retained store and full refusal checks for gap-free histories.
export { fixture, gap, retained, retainedRows, withheld }
