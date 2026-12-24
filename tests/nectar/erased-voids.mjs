import assert from 'node:assert/strict'
import { csvRows } from './financial-reports.mjs'
import { file } from './harness.mjs'

/** A void stays a void after its customer is erased, for new erasures and for those an earlier version made. */
export async function erasedVoidsFlow(h, owner, { meter, price }) {
  const api = (path, body, status) => h.api(path, owner, body, status), people = {}
  for (const name of ['control', 'mixed', 'every', 'split', 'linked']) {
    const external = `use004-void-${name}`, mixed = ['control', 'mixed', 'linked'].includes(name)
    const customer = (await api('customer.create', { external_id: external, name: `Private ${name} person`, billing_email: `${external}@example.test` })).id
    const events = [['before', '2', '2020-07-20'], ['kept', '3', '2020-08-11'], ['void', '4', '2020-08-12'], ['open', '5', '2020-09-11'], ['duplicate', '6', '2020-09-12']]
      .filter(([id]) => mixed || ['kept', 'void'].includes(id)).map(([id, quantity, day]) => ({ event_id: `${external}-${id}`, customer: external, meter, quantity, occurred_at: `${day}T00:00:00Z`, properties: { resource: id } }))
    await api('usage.submit', { events })
    people[name] = { external, customer, mixed, subscription: (await api('subscription.create', { customer, start_date: '2020-08-01', price: [price] })).id }
  }
  const run = await api('billrun.prepare', { period: '2020-08' }), ours = Object.values(people).map(person => person.customer)
  for (const invoice of (await api(`runs/${run.id}`)).invoices.filter(invoice => ours.includes(invoice.customer_id))) {
    await api('invoice.approve', { invoice: invoice.id, acknowledge: true })
    await api('invoice.finalise', { invoice: invoice.id, issue_date: '2020-09-01' })
  }
  const correct = async ({ external, subscription }, voids, adds = []) => {
    const names = ids => ids.map(id => `${external}-${id}`)
    const { id } = await api('usage.correction.prepare', { subscription, from_period: '2020-08', through_period: '2020-08', void_event_ids: names(voids), add_event_ids: names(adds), reason: 'Reviewed source', explanation: 'We removed duplicate records.' })
    assert.equal((await api('usage.correction.decide', { correction: id, decision: 'approved' })).status, 'approved')
    return id
  }
  for (const person of [people.control, people.mixed, people.linked]) {
    await api('usage.submit', { events: [{ event_id: `${person.external}-late`, customer: person.external, meter, quantity: '1', occurred_at: '2020-08-20T00:00:00Z', properties: { resource: 'late' } }] })
    person.corrections = [await correct(person, ['before', 'void'], ['late'])]
    const proposal = await api('proposal.create', { kind: 'usage_correction', title: 'Void a duplicate', payload: { void: [{ event_id: `${person.external}-duplicate`, reason: 'Sent twice' }] }, evidence: { sources: ['Gateway log'] } })
    await api('proposal.decide', { proposal: proposal.id, decision: 'approved' })
  }
  people.every.corrections = [await correct(people.every, ['kept', 'void'])]
  people.split.corrections = [await correct(people.split, ['kept']), await correct(people.split, ['void'])]

  const text = async () => (await h.raw('/app/exports/usage.csv', { cookie: owner })).text()
  // One customer's events by date: raw status, effective status, the correction, the bill.
  const shown = async person => csvRows(await text()).filter(row => [person.external, `erased-${person.customer}`].includes(row.customer_external_id))
    .map(row => [row.occurred_at.slice(0, 10), row.quantity, row.status, row.effective_status, person.corrections.indexOf(row.correction_id), !!row.invoice_number])
  const excluded = async person => (await api(`reports/unbilled?period=2020-09&customer=${person.customer}`)).excluded.map(({ usageRecords, quantity, uncertainRecords }) => [usageRecords, quantity, uncertainRecords])
  const mixed = [['2020-07-20', '2.00', 'active', 'voided', 0, false], ['2020-08-11', '3.00', 'active', 'active', -1, true], ['2020-08-12', '4.00', 'active', 'voided', 0, true],
    ['2020-08-20', '1.00', 'active', 'active', 0, false], ['2020-09-11', '5.00', 'active', 'active', -1, false], ['2020-09-12', '6.00', 'voided', 'voided', -1, false]]
  const both = (first, second) => [['2020-08-11', '3.00', 'active', 'voided', first, true], ['2020-08-12', '4.00', 'active', 'voided', second, true]]
  const kept = { control: mixed, mixed, every: both(0, 0), split: both(0, 1), linked: mixed }
  const agrees = async (expected, message) => { for (const [name, rows] of Object.entries(expected)) assert.deepEqual(await shown(people[name]), rows, `${message}: ${name}`) }
  await agrees(kept, 'before the erasure')

  const issued = async person => { const { id } = (await api(`runs/${run.id}`)).invoices.find(invoice => invoice.customer_id === person.customer), invoice = await api(`invoices/${id}`); return [invoice.number, invoice.total_cents, invoice.creditedCents, invoice.balanceCents, invoice.credits.map(credit => [credit.number, credit.amount_cents])] }
  const earlier = [people.mixed, people.every, people.split], erased = [...earlier, people.linked], money = await Promise.all(erased.map(issued))
  for (const person of erased) {
    person.request = (await api('erasure.request', { customer: person.customer })).id
    await api('erasure.verify', { request: person.request, reason: 'Independently verified request', evidence: file('proof.txt', 'Synthetic verification', 'text/plain') })
    person.until = (await api('erasure.approve', { request: person.request, confirm: true })).receipt.retained.until
  }
  await agrees(kept, 'after the erasure')
  const first = await text()
  assert.equal(await text(), first, 'a second export is the same')
  assert.ok(!/use004-void-(mixed|every|split|linked)|Private (mixed|every|split|linked)/.test(first), 'nothing erased comes back')
  assert.deepEqual(await excluded(people.mixed), [[1, '5.00', undefined]], 'the unbilled report leaves out both voids')
  assert.deepEqual(await Promise.all(erased.map(issued)), money, 'bills and credits keep their figures')

  // Erasures up to 0.1.47 gave every mark an ID of its own. Put the marks back as those left them.
  for (const person of earlier) await h.database.batch([
    h.database.prepare("UPDATE nc_erasure_requests SET status='verified',receipt_json=json_remove(receipt_json,'$.retained.linkedUsageVoids') WHERE id=?").bind(person.request),
    h.database.prepare('INSERT INTO nc_privacy_context(request_id) VALUES(?)').bind(person.request),
    h.database.prepare("UPDATE nc_usage_events SET event_id='erased-'||id WHERE customer_id=?").bind(person.customer),
    h.database.prepare("UPDATE nc_usage_voids SET event_id='erased-'||id WHERE customer_id=?").bind(person.customer),
    h.database.prepare('DELETE FROM nc_privacy_context WHERE request_id=?').bind(person.request),
    h.database.prepare("UPDATE nc_erasure_requests SET status='complete' WHERE id=?").bind(person.request),
  ])
  const unknown = mixed.map(([day, quantity, status, effective, correction, billed]) => day < '2020-08-20' ? [day, quantity, status, 'unknown', -1, billed] : [day, quantity, status, effective, correction, billed])
  await agrees({ control: mixed, mixed: unknown, every: both(0, 0), split: both(-1, -1) }, 'after an earlier erasure, only what the records prove')
  assert.deepEqual(await excluded(people.mixed), [[2, '7.00', 1]], 'the report says how many of its records may be void')
  const reportCsv = csvRows(await (await h.raw(`/app/exports/reports/unbilled.csv?period=2020-09&customer=${people.mixed.customer}`, { cookie: owner })).text())
  assert.deepEqual(reportCsv.filter(row => row.source === 'EXCLUDED').map(row => [row.excluded_usage_records, row.excluded_uncertain_records]), [['2', '1']])
  assert.match(await h.page(`/app/reports/unbilled?period=2020-09&customer=${people.mixed.customer}`, owner), /2 \(1 may be void\)/)

  // Once retention ends the bills go, and the corrections and their marks may go with them. Readings that were never billed stay, and so does what is known of them.
  await h.advanceClock(`${erased.map(person => person.until).sort().at(-1)}T12:00:00Z`)
  const removed = (await api('erasure.purge', {})).removed
  assert.ok(erased.every(person => removed.includes(person.request)), 'every due group is removed')
  assert.deepEqual((await api('erasure.purge', {})).removed, [], 'a second sweep removes nothing')
  const left = async person => (await shown(person)).filter(([day]) => day < '2020-08-01' || day > '2020-09-01').map(([day, quantity, status, effective]) => [day, quantity, status, effective])
  assert.deepEqual(await left(people.linked), [['2020-07-20', '2.00', 'active', 'voided'], ['2020-09-11', '5.00', 'active', 'active'], ['2020-09-12', '6.00', 'voided', 'voided']], 'a voided reading stays void after its correction is removed')
  assert.deepEqual(await excluded(people.linked), [[1, '5.00', undefined]], 'the report still leaves it out')
  assert.deepEqual(await left(people.mixed), [['2020-07-20', '2.00', 'active', 'unknown'], ['2020-09-11', '5.00', 'active', 'unknown'], ['2020-09-12', '6.00', 'voided', 'voided']], 'what an earlier erasure lost stays unknown')
  assert.deepEqual(await excluded(people.mixed), [[2, '7.00', 2]], 'the report still says so')
  assert.deepEqual(await shown(people.control), mixed, 'another customer keeps every record')
  console.log('USE-004 voids of erased customers keep their status and correction, and earlier erasures show only what is proven')
}
