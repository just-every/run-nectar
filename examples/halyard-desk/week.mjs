// One working week of billing at Halyard Desk, run by an agent:
// Monday 30 November to Friday 4 December 2026. See README.md.
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { openBook } from './open.mjs'

const book = await openBook(process.env.HALYARD_SERVER)
const { h, owner, door, key, ids, prices, cards, tick } = book
const trace = []
let day = ''
const log = (who, call, input, status, answer) => {
  trace.push({ day, who, call, input, status, answer })
  const text = JSON.stringify(answer) ?? ''
  console.log(`${day} ${who.padEnd(9)} ${status} ${call} ${JSON.stringify(input ?? {}).slice(0, 200)} -> ${text.slice(0, Number(process.env.WIDTH ?? 260))}`)
  return { status, body: answer }
}
const http = async (who, auth, path, body) => {
  const response = await h.raw(`/api/nectar/${path}`, { ...auth, body })
  return log(who, path, body, response.status, await response.json())
}
// The agent holds two things its owner gave it: the paired door with every
// read consented, and a `prepare` credential. It holds no session.
const agent = (path, body) => http('agent', { bearer: key }, path, body)
const read = async (tool, input = {}) => {
  const answer = await door.tool(tool, input)
  return log('agent', tool, input, errorCode(answer) ?? answer.status, answer.result?.structuredContent ?? answer.body)
}
const robin = (path, body) => http('owner', { cookie: owner }, path, body)
let bookkeeper
const sasha = (path, body) => http('finance', { cookie: bookkeeper }, path, body)
const on = async (name, time) => { day = name; await tick(time) }

try {
  // Owner's step: a second person who may approve, as company policy asks.
  await h.api('access.give', owner, { email: 'sasha@halyard-desk.example.test', name: 'Sasha Lind', role: 'finance' })
  bookkeeper = await h.signIn('sasha@halyard-desk.example.test', { requested: true })
  await h.api('portal.configure', owner, { hosts: [h.origin], parents: [] })

  await on('Mon', '2026-11-30T16:00:00Z')
  await read('nectar.setup.status')
  const due = await read('nectar.reminder.due')
  const juniper = due.body.invoices[0].customer
  await read('nectar.reminder.plan', { customer: juniper })
  const reminder = await agent('proposal.create', { kind: 'collection', title: 'Juniper Vets: October invoice', payload: { customer: juniper } })
  await robin('proposal.decide', { proposal: reminder.body.id, decision: 'approved' })
  // Three requests by mail: two upgrades from 1 December, four seats since the 16th.
  const find = async name => {
    const [row] = (await agent(`customers?search=${encodeURIComponent(name)}`)).body
    const record = (await agent(`customers/${row.id}`)).body
    return (await agent(`subscriptions/${record.subscriptions[0].id}`)).body
  }
  const change = async (name, plan, quantity, effective_date) => {
    const sub = await find(name)
    const body = { subscription: sub.id, item: sub.items[0].id, price: prices[plan], quantity, effective_date }
    const asked = await agent('proposal.create', { kind: 'amendment', title: `${name}: ${plan} × ${quantity}`, payload: { subscription_change: true, ...body } })
    if (asked.status === 200) return await robin('proposal.decide', { proposal: asked.body.id, decision: 'approved' })
    // A build without this proposal sends the agent to two people: one prepares, another approves.
    await agent('change.prepare', body)
    const prepared = await sasha('change.prepare', body)
    await robin('change.decide', { change: prepared.body.change, decision: 'approved' })
  }
  await agent('catalog')
  await change('Harrow Museum', 'team', 16, '2026-11-16')
  await change('Brightwater Kayaks', 'team', 5, '2026-12-01')
  await change('Cobalt Freight', 'scale', 1, '2026-12-01')
  for (const account of ['HD-02', 'HD-03', 'HD-08']) await read('nectar.invoice.preview', { subscription: ids[account].subscription, period: '2026-11' })

  await on('Tue', '2026-12-01T13:00:00Z')
  await agent('runs')
  const invoices = (await agent('invoices')).body.data.filter(row => row.issue_date === '2026-12-01')
  await agent('reports/billings?period=2026-12')
  const invoice = account => invoices.find(row => row.customer_id === ids[account].id)
  // The card network answers. Only the owner may charge a saved card.
  cards.at('2026-12-01T16:00:00Z')
  const larkspur = await robin('collection.prepare', { invoice: invoice('HD-12').id })
  await robin('collection.confirm', larkspur.body.instructions.confirm)
  const finch = await robin('collection.prepare', { invoice: invoice('HD-06').id })
  cards.native.refuseNext('card_declined', 'insufficient_funds')
  await robin('collection.confirm', finch.body.instructions.confirm)
  await agent('native-collections')

  await on('Wed', '2026-12-02T16:00:00Z')
  const receive = async (account, received_on, reference, target = invoice(account)) => {
    const amount = (target.total_cents / 100).toFixed(2)
    const { body } = await sasha('payment.record', { customer: ids[account].id, amount, received_on, method: 'bank_transfer', reference })
    await sasha('payment.allocate', { payment: body.payment, invoice: target.id, amount })
    return body.payment
  }
  for (const n of ['01', '03', '04', '08', '11', '13', '14', '18']) await receive(`HD-${n}`, '2026-12-02', `ACH-1202-HD-${n}`)
  // Orchard Lane disputes a line from its own portal: five seats it says it dropped.
  const orchard = (await agent(`invoices/${invoice('HD-15').id}`)).body
  const session = await h.api('portal.session.issue', owner, { customer: ids['HD-15'].id, origin: h.origin, audience: 'hosted' })
  const raised = await h.raw(`/portal/invoices/${orchard.id}/disputes?session=${encodeURIComponent(session.token)}`, { body: { line: orchard.lines[0].id, amount_cents: 7500, reason: 'We dropped five seats at the end of October.' } })
  const dispute = log('customer', 'portal dispute', { amount_cents: 7500 }, raised.status, await raised.json())
  await agent(`invoices/${orchard.id}`)
  await sasha('cadence.dispute.hold', { dispute: dispute.body.dispute ?? dispute.body.id })
  // Larkspur was promised $120 back for Friday's outage.
  const line = (await agent(`invoices/${invoice('HD-12').id}`)).body.lines[0]
  await agent('invoice.refund.preview', { invoice: invoice('HD-12').id, amount: '120.00', destination: 'original' })
  const refund = await agent('proposal.create', { kind: 'amendment', title: 'Larkspur Clinics: outage refund', payload: {
    invoice_refund: true, invoice: invoice('HD-12').id, amount: '120.00', destination: 'original', reason: 'Outage on 27 November',
    explanation: 'We refund $120.00 of your November invoice for the outage on 27 November.', subject: 'Your $120.00 refund',
    body: 'We are refunding $120.00 of your November invoice to your card for the outage on 27 November.',
    citations: [{ line_id: line.id, source: `/app/invoices/${invoice('HD-12').id}/lines/${line.id}`, quote: line.description }] } })
  cards.at('2026-12-02T17:00:00Z')
  const sent = await robin('proposal.decide', { proposal: refund.body.id, decision: 'approved' })
  // A build without one-approval refunds asks for a second person at any amount.
  if (sent.status !== 200) {
    await sasha('invoice.refund.prepare', { proposal: refund.body.id })
    await robin('proposal.decide', { proposal: refund.body.id, decision: 'approved' })
  }
  await read('nectar.refund.status', { invoice: invoice('HD-12').id })

  await on('Thu', '2026-12-03T16:00:00Z')
  for (const n of ['05', '07', '09', '17', '19', '22', '23']) await receive(`HD-${n}`, '2026-12-03', `ACH-1203-HD-${n}`)
  await receive('HD-10', '2026-12-03', 'ACH-1203-HD-10', { id: due.body.invoices[0].invoice, total_cents: 15000 })
  // Marlow Print pays the same bill a second time.
  const again = (await sasha('payment.record', { customer: ids['HD-13'].id, amount: '210.00', received_on: '2026-12-03', method: 'bank_transfer', reference: 'ACH-1203-HD-13' })).body.payment
  await agent('payments')
  await agent(`customers/${ids['HD-13'].id}/balance`)
  // Harrow Museum asks what a line on its bill means.
  const harrow = invoice('HD-08')
  await agent('answer.read', { customer: ids['HD-08'].id, invoice: harrow.id, question: 'What is the second Team line on our November bill?' })
  await agent('answer.read', { customer: ids['HD-08'].id, invoice: harrow.id, question: 'Why are there two seat lines?' })
  await agent(`invoices/${harrow.id}`)
  // Pinecrest cancels at the end of the month it is in.
  const pinecrest = await find('Pinecrest Cabins')
  const cancel = { subscription: pinecrest.id, mode: 'term_end', reason: 'Closing for the winter' }
  const asked = await agent('proposal.create', { kind: 'amendment', title: 'Pinecrest Cabins: cancel', payload: { subscription_cancel: true, ...cancel } })
  if (asked.status === 200) await robin('proposal.decide', { proposal: asked.body.id, decision: 'approved' })
  else {
    await agent('subscription.cancel', { ...cancel, revision: pinecrest.revision })
    await robin('subscription.cancel', { ...cancel, revision: pinecrest.revision })
  }

  await on('Fri', '2026-12-04T16:00:00Z')
  // Robin has sent Marlow's money back from the bank and records it.
  await robin('balance.return', { customer: ids['HD-13'].id, payment: again, amount: '210.00', reason: 'Paid November twice', reference: 'WIRE-1204-1' })
  const week = { from: '2026-11-30T07:00:00Z', to: '2026-12-05T07:00:00Z', asOf: '2026-12-05T07:00:00Z' }
  const applied = (await read('nectar.billing.summary', { metric: 'confirmed_collections', ...week })).body.amounts[0]
  await read('nectar.reminder.due')
  const november = (await read('nectar.retention.month', { period: '2026-11' })).body
  await read('nectar.retention.month', { period: '2026-12' })
  const report = {}
  for (const metric of ['billings', 'collections', 'refunds', 'credit-balances', 'ar']) report[metric] = (await agent(`reports/${metric}?period=2026-12`)).body.totalCents
  await agent('ageing')
  const run = async period => {
    const { totalCents, saas } = (await agent(`reports/normalized-mrr?period=${period}`)).body
    return [totalCents, ...saas.months.find(row => row.period === period).movements.map(row => [row.customerName, row.kind, row.amountCents]).sort()]
  }
  const [december, january] = [await run('2026-12'), await run('2027-01')]
  // What the week's other two money events look like from the agent's side.
  await agent(`invoices/${invoice('HD-06').id}`)
  await agent(`customers/${ids['HD-06'].id}`)
  await agent(`customers/${ids['HD-13'].id}/balance`)
  await agent('job-runs')

  // The book's own arithmetic, worked by hand in README.md.
  day = 'Friday’s figures'
  assert.deepEqual(report, { billings: 544400, collections: 395000, refunds: -12000, 'credit-balances': 0, ar: 185400 })
  assert.deepEqual([applied.grossCents, applied.refundedCents, applied.netCents], [374000, 12000, 362000])
  assert.deepEqual([november.openingMrrCents, november.newMrrCents, november.expansionMrrCents, november.closingMrrCents], [524900, 16500, 6000, 547400])
  assert.deepEqual(december, [562000, ['Brightwater Kayaks', 'expansion', 2600], ['Cobalt Freight', 'expansion', 12000]])
  assert.deepEqual(january, [556000, ['Pinecrest Cabins', 'churn', -6000]])
  const mine = trace.filter(row => row.who === 'agent')
  console.log(`Friday’s figures agree. The agent made ${mine.length} calls; ${mine.filter(row => row.status !== 200).length} were refused. ` +
    `Owner ${trace.filter(row => row.who === 'owner').length}, finance ${trace.filter(row => row.who === 'finance').length}, customer ${trace.filter(row => row.who === 'customer').length}.`)
} catch (error) { console.error('STOPPED', day, error); process.exitCode = 1 } finally {
  if (process.env.HALYARD_TRACE) await writeFile(process.env.HALYARD_TRACE, JSON.stringify(trace, null, 1))
  await h.close()
}
