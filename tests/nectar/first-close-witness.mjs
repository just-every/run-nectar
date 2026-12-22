// REV-002. Compare built Workers on the same synthetic retained D1.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { fixture, gap, retained, retainedRows, withheld } from './first-close-gaps.mjs'
import { factsHash } from './close-facts.mjs'
import { original } from './first-close.mjs'
export { businessTimezone, harnessOptions } from './first-close.mjs'

const jan = '2026-01', feb = '2026-02', mar = '2026-03', apr = '2026-04', may = '2026-05'
const base = process.env.NECTAR_BASE_SERVER
const refused = { error: 'revenue_close_evidence_unavailable' }

const hash = text => createHash('sha256').update(text).digest('hex')
async function witness(h, closeId, issues, version = 3) {
  if (version === 1) return { version, closeId, issues: issues.sort() }
  const credits = issues.filter(key => key.startsWith('credit:')).length
  // One schedule per invoice in this fixture.
  const schedules = issues.length - credits
  return { version, closeId, schedules, credits, issuesHash: hash(JSON.stringify(issues.sort())),
    factsHash: await factsHash(h.database, schedules, credits) }
}

async function moveClose(h, position) {
  const [audit, ...financial] = await retainedRows(h)
  assert.deepEqual(audit.map(e => e.seq), [1, 2, 3, 4])
  const db = h.database
  await fixture(db, ['nc_audit_no_update'], [
    db.prepare('UPDATE nc_audit SET seq=5 WHERE seq=4'),
    ...[3, 2, 1].filter(i => i >= position).map(i =>
      db.prepare('UPDATE nc_audit SET seq=seq+1 WHERE seq=?').bind(i)),
    db.prepare('UPDATE nc_audit SET seq=? WHERE seq=5').bind(position),
  ])
  const order = audit.slice(0, 3)
  order.splice(position - 1, 0, audit[3])
  const moved = [order.map((e, i) => ({ ...e, seq: i + 1 })), ...financial]
  assert.deepEqual(await retainedRows(h), moved)
  return moved
}

async function figures(h, finance, amounts) {
  const query = '?from=' + jan + '&to=' + may
  const report = await h.api('revenue' + query, finance)
  const journal = await h.api('revenue-journal' + query, finance)
  assert.deepEqual(report.months.map(m => m.recognizedCents), amounts)
  assert.deepEqual(journal.sources, report.contributions)
  assert.deepEqual(journal.periods.map(m => m.recognizedCents), amounts)
  for (const month of journal.periods) assert.equal(month.debitCents, month.creditCents)
  const csv = async name => {
    const response = await h.raw('/app/exports/' + name + '.csv' + query, { cookie: finance })
    assert.equal(response.status, 200)
    return (await response.text()).split('\r\n').map(line => line.split(','))
  }
  const cents = value => {
    assert.match(value, /^'?-?\d+\.\d{2}$/)
    return Number(value.replace("'", '').replace('.', ''))
  }
  assert.deepEqual((await csv('revenue')).filter(r => r[0] === 'rollforward').map(r => cents(r[10])), amounts)
  const entries = (await csv('revenue-journal')).filter(r => r[1] === 'recognized-revenue')
  assert.deepEqual(entries.map(r => [r[0], cents(r[3]) - cents(r[2])]),
    report.months.filter(m => m.recognizedCents).map(m => [m.period, m.recognizedCents]))
  return report
}

async function reordered(h, position, { api, finance, reader, approved, prior, affected }, version = 3) {
  assert.ok(base)
  const packet = await api('period-closes')
  const [{ id, packetHash, packet: { issueWitness, contributions } }] = packet.closes
  const [audit] = await retainedRows(h)
  assert.equal(contributions, 0)
  assert.deepEqual(issueWitness, await witness(h, id, [
    'invoice:' + audit[0].subject, 'invoice:' + audit[1].subject, 'credit:' + audit[2].subject,
  ], version))
  assert.equal(JSON.parse(audit[3].detail).packetHash, packetHash)
  await figures(h, finance, [100, 0, 290, 0, 0])
  assert.equal((await reader.read(affected[0], prior)).recognizedCents, position === 3 ? 290 : 100)
  const marchApproval = position === 3 ? prior : await reader.approve(mar)
  assert.equal((await reader.read(mar, marchApproval)).recognizedCents, 290)
  const moved = await moveClose(h, position)
  await h.restart(undefined, base)
  const displaced = position === 3 ? [100, 0, 300, 0, -10] : [0, 0, 0, 0, 390]
  await figures(h, finance, displaced)
  assert.equal((await reader.read(affected[0], prior)).recognizedCents, position === 3 ? 300 : 0)
  assert.equal((await reader.read(mar, marchApproval)).recognizedCents, displaced[2])
  assert.equal((await reader.read(may, approved)).recognizedCents, displaced[4])
  assert.deepEqual(await api('period-closes'), packet)
  assert.deepEqual(await retainedRows(h), moved)
  await h.restart(undefined, 'dist/server')
  await withheld(reader, mar, marchApproval)
  assert.deepEqual(await retainedRows(h), moved)
}

export const swappedCreditFlow = (h, owner) => gap(h, owner, apr, 3, [mar, may], reordered)
export const firstSlotFlow = (h, owner) => gap(h, owner, apr, 1, [jan, feb, mar, may], reordered)

const lateMonths = [...original.slice(0, 2), [mar, 0, 300, 0, 300, 0], original[3]]
const lateAmounts = [100, 0, 300, 0, -10]

// Keep the original list assertions on real packets from the previous Worker.
async function startV1(h) {
  assert.ok(process.env.NECTAR_V1_SERVER)
  await h.restart(undefined, process.env.NECTAR_V1_SERVER)
}

export async function listSwapFlow(h, owner) {
  await startV1(h)
  await gap(h, owner, apr, 3, [mar, may], (h, position, state) => reordered(h, position, state, 1))
}

export async function listLateFlow(h, owner) {
  await startV1(h)
  await lateCreditFlow(h, owner, 1)
}

export async function lateCreditFlow(h, owner, version = 3) {
  // The exact same four actions as the swap, but issue the credit only
  // after the real close. The clock and credit reason are identical.
  const { api, finance, ledger, reader } = await retained(h, owner, apr, undefined, lateMonths, undefined, true)
  const [audit] = await retainedRows(h)
  const packet = (await api('period-closes')).closes[0]
  const credit = 'credit:' + audit[3].subject
  const invoices = audit.slice(0, 2).map(e => 'invoice:' + e.subject)
  assert.deepEqual(packet.packet.issueWitness, await witness(h, packet.id, invoices, version))
  await reader.agent.adopt(heldPolicy())
  const approved = await reader.approve(may)
  assert.equal((await reader.read(may, approved)).recognizedCents, -10)
  const saved = await retainedRows(h)
  await h.restart(undefined, 'dist/server')
  assert.equal((await reader.read(may, approved)).recognizedCents, -10)
  assert.deepEqual(await retainedRows(h), saved)
  const report = await figures(h, finance, lateAmounts)
  assert.deepEqual(report.contributions.filter(c => c.creditId).map(c => [c.period, c.adjustedFrom]), [[may, mar], [may, mar]])

  // The reverse swap also contradicts the saved set.
  const swap = async () => {
    const db = h.database
    await fixture(db, ['nc_audit_no_update'], [[3, 5], [4, 3], [5, 4]].map(([from, to]) =>
      db.prepare('UPDATE nc_audit SET seq=? WHERE seq=?').bind(to, from)))
    await h.restart()
  }
  await swap()
  await withheld(reader, may, approved)
  assert.deepEqual(await api('revenue?period=' + mar, undefined, 409), refused)
  await swap()
  assert.equal((await reader.read(may, approved)).recognizedCents, -10)

  const close = () => h.raw('/api/nectar/revenue.close', { cookie: finance, body: { period: may } })
  const before = await retainedRows(h), calls = ledger.calls.length
  await h.rejectAudit('revenue.close')
  assert.equal((await close()).status, 500)
  await h.rejectAudit()
  assert.deepEqual(await retainedRows(h), before)
  assert.equal(ledger.calls.length, calls)
  const results = await Promise.all([close(), close()])
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409])
  await h.restart()
  const closes = (await api('period-closes')).closes
  assert.equal(closes.length, 2)
  assert.deepEqual(closes[0], packet)
  assert.equal(closes[1].packet.rollforward.recognizedCents, -10)
  assert.deepEqual(closes[1].packet.issueWitness, await witness(h, closes[1].id, [credit, ...invoices]))
  const [after] = await retainedRows(h)
  const events = after.filter(e => e.action === 'revenue.close' && e.subject === closes[1].id)
  assert.equal(events.length, 1)
  assert.equal(JSON.parse(events[0].detail).packetHash, closes[1].packetHash)
  assert.equal(closes[1].postings.length, 1)
  assert.equal(ledger.calls.slice(calls).filter(c => c.method === 'POST').length, 1)
  assert.equal((await reader.read(may, approved)).closed, true)
  await figures(h, finance, lateAmounts)

  // Only the second close counted this credit. An original approval
  // must not quote a changed issue, even with both amounts in agreement.
  const edit = async cents => {
    const db = h.database
    await fixture(db, ['nc_credit_notes_immutable', 'nc_partial_fence_nc_credit_notes_update', 'nc_revenue_credit_immutable'], [
      db.prepare('UPDATE nc_credit_notes SET amount_cents=?1,subtotal_cents=?1-tax_cents WHERE id=?2').bind(cents, audit[3].subject),
      db.prepare('UPDATE nc_revenue_credits SET amount_cents=? WHERE credit_id=?').bind(-cents, audit[3].subject),
    ])
  }
  const beforeEdit = await retainedRows(h)
  await edit(20)
  const edited = await retainedRows(h)
  await withheld(reader, may, approved)
  assert.deepEqual(await api('revenue?period=' + may, undefined, 409), refused)
  assert.deepEqual(await retainedRows(h), edited)
  await edit(10)
  assert.deepEqual(await retainedRows(h), beforeEdit)
  assert.equal((await reader.read(may, approved)).recognizedCents, -10)
}

async function legacy(h, owner, genuine) {
  assert.ok(base)
  await h.restart(undefined, base)
  const { api, reader, finance } = await retained(h, owner, apr, undefined, genuine ? lateMonths : original, undefined, genuine)
  const packet = await api('period-closes')
  assert.equal(packet.closes[0].packet.issueWitness, undefined)
  await reader.agent.adopt(heldPolicy())
  const approved = await reader.approve(mar)
  assert.equal((await reader.read(mar, approved)).recognizedCents, genuine ? 300 : 290)
  // Wall clocks can tie. Leave no timestamp hint for either old book.
  const db = h.database
  await fixture(db, ['nc_audit_no_update'], [db.prepare('UPDATE nc_audit SET at=(SELECT at FROM nc_audit WHERE seq=1)')])
  const saved = genuine ? await retainedRows(h) : await moveClose(h, 3)
  assert.equal(new Set(saved[0].map(event => event.at)).size, 1)
  assert.deepEqual(saved[0].map(event => event.action), ['invoice.issue', 'invoice.issue', 'revenue.close', 'credit.issue'])
  assert.equal(JSON.parse(saved[0][2].detail).packetHash, undefined)
  for (const build of ['dist/server', base, 'dist/server']) {
    await h.restart(undefined, build)
    await figures(h, finance, lateAmounts)
    assert.equal((await reader.read(mar, approved)).recognizedCents, 300)
    assert.deepEqual(await api('period-closes'), packet)
    assert.deepEqual(await retainedRows(h), saved)
  }
}

export const legacySwapFlow = (h, owner) => legacy(h, owner, false)
export const legacyLateFlow = (h, owner) => legacy(h, owner, true)

// One-sided loss must not downgrade a new packet to a legacy packet.
// Even replacing the packet's own checksum leaves the close audit intact.
export async function damagedWitnessFlow(h, owner) {
  const { api, close, finance, ledger, reader } = await retained(h, owner, apr)
  const saved = await retainedRows(h), calls = ledger.calls.length
  const [[,,, event], [packet]] = saved
  const originalPacket = JSON.parse(packet.packet_json)
  assert.equal(hash(packet.packet_json), packet.packet_hash)
  const without = { ...originalPacket }
  delete without.issueWitness
  const changed = JSON.parse(packet.packet_json)
  changed.issueWitness.credits = 0
  const wrongSet = JSON.parse(packet.packet_json)
  wrongSet.issueWitness.issuesHash = hash('[]')
  const resealed = body => {
    const text = JSON.stringify(body), digest = hash(text)
    return [text, digest, JSON.stringify({ ...JSON.parse(event.detail), packetHash: digest })]
  }
  const detail = JSON.parse(event.detail)
  delete detail.packetHash
  await reader.agent.adopt(heldPolicy())
  const approved = await reader.approve(mar)
  assert.equal((await reader.read(mar, approved)).recognizedCents, 290)
  const write = async (body, digest, audit) => {
    const db = h.database
    await fixture(db, ['nc_period_closes_immutable', 'nc_audit_no_update'], [
      db.prepare('UPDATE nc_period_closes SET packet_json=?,packet_hash=?').bind(body, digest),
      db.prepare('UPDATE nc_audit SET detail=? WHERE seq=4').bind(audit),
    ])
    await h.restart()
  }
  for (const [body, digest, audit] of [
    // Even matching outer hashes cannot validate the wrong snapshot prefix.
    resealed(changed), resealed(wrongSet),
    [JSON.stringify(changed), packet.packet_hash, event.detail],
    [JSON.stringify(changed), hash(JSON.stringify(changed)), event.detail],
    [JSON.stringify(without), hash(JSON.stringify(without)), event.detail],
    [packet.packet_json, packet.packet_hash, JSON.stringify(detail)],
    [JSON.stringify(without), packet.packet_hash, JSON.stringify(detail)],
  ]) {
    await write(body, digest, audit)
    const before = await retainedRows(h)
    await withheld(reader, mar, approved)
    for (const period of [mar, may]) {
      for (const name of ['revenue', 'revenue-journal']) {
        assert.deepEqual(await api(name + '?period=' + period, undefined, 409), refused)
        assert.equal((await h.raw('/app/exports/' + name + '.csv?period=' + period, { cookie: finance })).status, 409)
      }
    }
    assert.deepEqual(await close(may, 409), refused)
    assert.equal((await api('revenue?period=' + apr)).months[0].closed, true)
    assert.equal((await api('period-closes')).closes[0].id, packet.id)
    assert.deepEqual(await retainedRows(h), before)
  }
  await write(packet.packet_json, packet.packet_hash, event.detail)
  assert.deepEqual(await retainedRows(h), saved)
  assert.equal((await reader.read(mar, approved)).recognizedCents, 290)
  assert.equal(ledger.calls.length, calls)
}

// Row order can change on restore. A later credit must never silently
// replace an earlier credit in the prefix, even with intact packet hashes.
export async function prefixFlow(h, owner) {
  const { api, invoice, reader, close, ledger } = await retained(h, owner, apr)
  await reader.agent.adopt(heldPolicy())
  const approved = await reader.approve(mar)
  await api('credit.issue', { invoice, amount: '0.07', reason: 'Later adjustment' })
  const saved = await retainedRows(h), calls = ledger.calls.length
  assert.equal(saved[5].length, 2)
  assert.equal((await reader.read(mar, approved)).recognizedCents, 290)
  await startV1(h)
  await withheld(reader, mar, approved)
  assert.deepEqual(await retainedRows(h), saved)
  await h.restart(undefined, 'dist/server')
  assert.equal((await reader.read(mar, approved)).recognizedCents, 290)
  const db = h.database
  await fixture(db, ['nc_revenue_credit_immutable'], [db.prepare('UPDATE nc_revenue_credits SET rowid=-1 WHERE rowid=2')])
  const moved = await retainedRows(h)
  assert.deepEqual(moved[5], saved[5].slice().reverse())
  await withheld(reader, mar, approved)
  assert.deepEqual(await close(may, 409), refused)
  assert.deepEqual(await retainedRows(h), moved)
  assert.equal(ledger.calls.length, calls)
  await fixture(db, ['nc_revenue_credit_immutable'], [db.prepare('UPDATE nc_revenue_credits SET rowid=2 WHERE rowid=-1')])
  assert.deepEqual(await retainedRows(h), saved)
  assert.equal((await reader.read(mar, approved)).recognizedCents, 290)
}
