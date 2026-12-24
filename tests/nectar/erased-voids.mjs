import assert from 'node:assert/strict'
import { csvRows } from './financial-reports.mjs'
import { file } from './harness.mjs'

/** A void stays a void after its customer is erased, for new erasures and for those an earlier version made. */
export async function erasedVoidsFlow(h, owner, { meter, price }) {
  const api = (path, body, status) => h.api(path, owner, body, status), people = {}
  const stray = (await api('meter.create', { code: 'use004-stray', name: 'No price', unit_label: 'units' })).code
  for (const name of ['control', 'mixed', 'every', 'split']) {
    const external = `use004-void-${name}`, mixed = ['control', 'mixed'].includes(name)
    const customer = (await api('customer.create', { external_id: external, name: `Private ${name} person`, billing_email: `${external}@example.test` })).id
    const events = [['before', '2', '2020-07-20'], ['kept', '3', '2020-08-11'], ['void', '4', '2020-08-12'], ['open', '5', '2020-09-11'], ['duplicate', '6', '2020-09-12']]
      .filter(([id]) => mixed || ['kept', 'void'].includes(id)).map(([id, quantity, day]) => ({ event_id: `${external}-${id}`, customer: external, meter, quantity, occurred_at: `${day}T00:00:00Z`, properties: { resource: id } }))
    await api('usage.submit', { events })
    people[name] = { external, customer, mixed, subscription: (await api('subscription.create', { customer, start_date: '2020-08-01', price: [price] })).id }
  }
  await api('usage.submit', { events: [{ event_id: 'use004-void-mixed-stray', customer: people.mixed.external, meter: stray, quantity: '7', occurred_at: '2020-08-15T00:00:00Z' }] })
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
  for (const person of [people.control, people.mixed]) {
    await api('usage.submit', { events: [{ event_id: `${person.external}-late`, customer: person.external, meter, quantity: '1', occurred_at: '2020-08-20T00:00:00Z', properties: { resource: 'late' } }] })
    person.corrections = [await correct(person, ['before', 'void'], ['late'])]
    const proposal = await api('proposal.create', { kind: 'usage_correction', title: 'Void a duplicate', payload: { void: [{ event_id: `${person.external}-duplicate`, reason: 'Sent twice' }] }, evidence: { sources: ['Gateway log'] } })
    await api('proposal.decide', { proposal: proposal.id, decision: 'approved' })
  }
  people.every.corrections = [await correct(people.every, ['kept', 'void'])]
  people.split.corrections = [await correct(people.split, ['kept']), await correct(people.split, ['void'])]

  const text = async () => (await h.raw('/app/exports/usage.csv', { cookie: owner })).text()
  // One customer's events by date: raw status, effective status, the correction, the bill.
  const shown = async person => csvRows(await text()).filter(row => row.meter === meter && [person.external, `erased-${person.customer}`].includes(row.customer_external_id))
    .map(row => [row.occurred_at.slice(0, 10), row.quantity, row.status, row.effective_status, person.corrections.indexOf(row.correction_id), !!row.invoice_number])
  const excluded = async person => (await api(`reports/unbilled?period=2020-09&customer=${person.customer}`)).excluded.map(({ usageRecords, quantity, uncertainRecords }) => [usageRecords, quantity, uncertainRecords])
  // The same customer in the usage inspection of a month: total, plain sum, records, billed, unbilled before the month, and how many of each may be void.
  const inspected = async (person, month) => {
    const { meters: [row], ...sub } = (await api(`usage/inspect?period=${month}`)).subscriptions.find(row => row.subscription === person.subscription)
    return [sub.erased, row.total, row.quantity, row.events, row.billed, sub.unbilledFromEarlierPeriods, row.uncertainRecords, sub.uncertainFromEarlierPeriods]
  }
  const inspects = async (expected, message) => { for (const [name, months] of Object.entries(expected)) for (const [month, figures] of Object.entries(months)) assert.deepEqual(await inspected(people[name], month), figures, `inspection ${message}: ${name} ${month}`) }
  const unrated = async () => (await api('usage/inspect?period=2020-09')).unattributed.filter(row => row.meter === stray).map(row => [row.quantity, row.effective_status])
  const mixed = [['2020-07-20', '2.00', 'active', 'voided', 0, false], ['2020-08-11', '3.00', 'active', 'active', -1, true], ['2020-08-12', '4.00', 'active', 'voided', 0, true],
    ['2020-08-20', '1.00', 'active', 'active', 0, false], ['2020-09-11', '5.00', 'active', 'active', -1, false], ['2020-09-12', '6.00', 'voided', 'voided', -1, false]]
  const both = (first, second) => [['2020-08-11', '3.00', 'active', 'voided', first, true], ['2020-08-12', '4.00', 'active', 'voided', second, true]]
  const kept = { control: mixed, mixed, every: both(0, 0), split: both(0, 1) }
  const agrees = async (expected, message) => { for (const [name, rows] of Object.entries(expected)) assert.deepEqual(await shown(people[name]), rows, `${message}: ${name}`) }
  await agrees(kept, 'before the erasure')
  // 3 from 11 August and 1 from 20 August are 75/31 units over August; the void 4 and the void 2 from July are in no figure.
  const none = undefined, active = { '2020-08': [none, '2.419355', none, 2, 2, 0, none, none], '2020-09': [none, '7.333333', none, 1, 0, 0, none, none], '2020-10': [none, '9', none, 0, 0, 1, none, none] }
  await inspects({ control: active, mixed: active, every: { '2020-08': [none, '0', none, 0, 0, 0, none, none] } }, 'before the erasure')

  const issued = async person => { const { id } = (await api(`runs/${run.id}`)).invoices.find(invoice => invoice.customer_id === person.customer), invoice = await api(`invoices/${id}`); return [invoice.number, invoice.total_cents, invoice.creditedCents, invoice.balanceCents, invoice.credits.map(credit => [credit.number, credit.amount_cents])] }
  const erased = [people.mixed, people.every, people.split], money = await Promise.all(erased.map(issued))
  for (const person of erased) {
    person.request = (await api('erasure.request', { customer: person.customer })).id
    await api('erasure.verify', { request: person.request, reason: 'Independently verified request', evidence: file('proof.txt', 'Synthetic verification', 'text/plain') })
    await api('erasure.approve', { request: person.request, confirm: true })
  }
  await agrees(kept, 'after the erasure')
  const first = await text()
  assert.equal(await text(), first, 'a second export is the same')
  assert.ok(!/use004-void-(mixed|every|split)|Private (mixed|every|split)/.test(first), 'nothing erased comes back')
  assert.deepEqual(await excluded(people.mixed), [[1, '5.00', undefined]], 'the unbilled report leaves out both voids')
  const empty = { '2020-08': [true, null, '0.00', 0, 0, 0, none, none] }
  await inspects({ control: active, mixed: { '2020-08': [true, null, '4.00', 2, 2, 0, none, none], '2020-09': [true, null, '5.00', 1, 0, 0, none, none], '2020-10': [true, null, '0.00', 0, 0, 1, none, none] }, every: empty, split: empty }, 'after the erasure')
  assert.deepEqual(await unrated(), [['7.00', none]])
  assert.ok(!/use004-void-(mixed|every|split)|Private (mixed|every|split)/.test(JSON.stringify(await api('usage/inspect?period=2020-08'))), 'the inspection brings nothing erased back')
  assert.deepEqual(await Promise.all(erased.map(issued)), money, 'bills and credits keep their figures')

  // Erasures up to 0.1.47 gave every mark an ID of its own. Put the marks back as those left them.
  for (const person of erased) await h.database.batch([
    h.database.prepare("UPDATE nc_erasure_requests SET status='verified' WHERE id=?").bind(person.request),
    h.database.prepare('INSERT INTO nc_privacy_context(request_id) VALUES(?)').bind(person.request),
    h.database.prepare("UPDATE nc_usage_voids SET event_id='erased-'||id WHERE customer_id=?").bind(person.customer),
    h.database.prepare('DELETE FROM nc_privacy_context WHERE request_id=?').bind(person.request),
    h.database.prepare("UPDATE nc_erasure_requests SET status='complete' WHERE id=?").bind(person.request),
  ])
  const unknown = mixed.map(([day, quantity, status, effective, correction, billed]) => day < '2020-08-20' ? [day, quantity, status, 'unknown', -1, billed] : [day, quantity, status, effective, correction, billed])
  await agrees({ control: mixed, mixed: unknown, every: both(0, 0), split: both(-1, -1) }, 'after an earlier erasure, only what the records prove')
  assert.deepEqual(await excluded(people.mixed), [[2, '7.00', 1]], 'the report says how many of its records may be void')
  // September and the unbilled records before it are the two records and the one uncertain record of that report.
  await inspects({ control: active, mixed: { '2020-08': [true, null, '8.00', 3, 3, 1, 2, 1], '2020-09': [true, null, '5.00', 1, 0, 1, none, 1] }, every: empty, split: empty }, 'after an earlier erasure')
  assert.deepEqual(await unrated(), [['7.00', 'unknown']])
  const usagePage = await h.page('/app/usage?period=2020-08', owner)
  assert.match(usagePage, /3 \(2 may be void\)[\s\S]*Not calculated\. Recorded: 8[\s\S]*1 \(1 may be void\) unbilled event\(s\) from earlier periods cannot be billed/)
  assert.ok(!usagePage.includes(`/app/subscriptions/${people.mixed.subscription}`) && usagePage.includes(`/app/subscriptions/${people.control.subscription}`), 'only a customer who is still here has an upcoming invoice')
  const reportCsv = csvRows(await (await h.raw(`/app/exports/reports/unbilled.csv?period=2020-09&customer=${people.mixed.customer}`, { cookie: owner })).text())
  assert.deepEqual(reportCsv.filter(row => row.source === 'EXCLUDED').map(row => [row.excluded_usage_records, row.excluded_uncertain_records]), [['2', '1']])
  assert.match(await h.page(`/app/reports/unbilled?period=2020-09&customer=${people.mixed.customer}`, owner), /2 \(1 may be void\)/)
  console.log('USE-004 voids of erased customers keep their status and correction, and earlier erasures show only what is proven, in the CSV, the unbilled report and the usage inspection')
}
