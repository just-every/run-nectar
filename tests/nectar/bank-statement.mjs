// NEC-11 through the agent door: a UK design studio's month of bank transfers.
// The ledger below was worked out by hand before the matcher saw the statement.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { autonomousPolicy, heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { harnessOptions as persistent, pairedAgent } from './billing-summary.mjs'

export const harnessOptions = () => ({ ...persistent(), stripeSecret: undefined, localTime: '2026-11-02T09:00:00Z' })

const CUSTOMERS = ['Saltmarsh Pottery Ltd', 'Bramble & Finch Ltd', 'Harbour Lane Dental', 'Jane Okafor', 'Kestrel Cycles', 'Kestrel Coffee Roasters', 'Pennywhistle Toys Ltd', 'Old Mill Bakery', 'Tidewater Yoga']
// Customer, pounds. Numbers run in this order.
const BILLS = [['Saltmarsh Pottery Ltd', '480.00'], ['Bramble & Finch Ltd', '1200.00'], ['Bramble & Finch Ltd', '350.50'], ['Harbour Lane Dental', '900.00'], ['Jane Okafor', '265.00'],
  ['Kestrel Cycles', '310.00'], ['Kestrel Coffee Roasters', '310.00'], ['Pennywhistle Toys Ltd', '640.00'], ['Old Mill Bakery', '150.00'], ['Tidewater Yoga', '75.00'], ['Tidewater Yoga', '75.00']]
const HEAD = 'Date,Type,Description,Paid out,Paid in,Balance'
const week = (...rows) => [HEAD, ...rows].join('\r\n')
const FIRST = [
  '03/11/2026,FPI,SALTMARSH,,480.00,1480.00',
  '04/11/2026,BGC,BRAMBLE AND FINCH NOV,,"1,550.50",3030.50',
  '05/11/2026,FPI,HARBOUR LANE DENT 1ST HALF,,400.00,3430.50',
  '05/11/2026,DD,ADOBE SYSTEMS,49.94,,3380.56',
  '06/11/2026,FPI,OKAFOR J thanks,,265.00,3645.56',
]
const SECOND = [
  '06/11/2026,FPI,KESTREL,,310.00,3955.56',
  '09/11/2026,FPI,{7},,700.00,4655.56',
  '10/11/2026,FPI,HARBOUR LANE DENT REST,,500.00,5155.56',
  '11/11/2026,CR,INTEREST PAID,,1.12,5156.68',
  '12/11/2026,FPI,{0} SALTMARSH,,480.00,5636.68',
  '13/11/2026,FPO,REFUND SALTMARSH POTTERY,480.00,,5156.68',
  '16/11/2026,FPI,MR D WINTER,,150.00,5306.68',
  '17/11/2026,FPI,TIDEWATER YOGA,,75.00,5381.68',
]

export async function bankStatementFlow(h, owner) {
  const api = (action, body, status) => h.api(action, owner, body, status)
  await api('business.configure', { revision: (await api('business')).revision, legal_name: 'Synthetic Studio', address: '1 Test Lane', address_country: 'GB', timezone: 'Europe/London', currency: 'GBP', invoice_prefix: 'STU', payment_terms_days: 14 })
  const customers = {}, bills = []
  for (const [i, name] of CUSTOMERS.entries()) customers[name] = (await api('customer.create', { external_id: `studio-${i}`, name, billing_email: `studio-${i}@example.test`, currency: 'GBP' })).id
  for (const [name, amount] of BILLS) {
    const { charge } = await api('charge.add', { customer: customers[name], amount, description: 'Design work', taxable: false, effective_date: '2026-11-01' })
    const { id } = await api('invoice.manual', { customer: customers[name], charges: [charge], service_date: '2026-11-01' })
    await api('invoice.approve', { invoice: id, acknowledge: true })
    await api('invoice.finalise', { invoice: id, issue_date: '2026-11-02' })
    bills.push({ id, number: (await api(`invoices/${id}`)).number })
  }
  const owed = async () => Promise.all(bills.map(async bill => (await api(`invoices/${bill.id}`)).balanceCents))
  const named = rows => rows.map(row => row.replace(/\{(\d+)\}/g, (_, i) => bills[i].number))
  await h.advanceClock('2026-11-20T09:00:00Z')

  const agent = await pairedAgent(h, owner)
  const call = (tool, args, key = randomUUID()) => agent.tool(`nectar.${tool}`, /match|status/.test(tool) ? args : { ...args, idempotency_key: key })
  const done = async (tool, args, key) => { const answer = await call(tool, args, key); assert.equal(errorCode(answer), null, JSON.stringify(answer.body).slice(0, 900)); return answer.result.structuredContent }
  const said = (rows, text) => rows.find(row => row.text.includes(text))
  const paid = row => row.pays.map(pay => [pay.number, pay.amount])
  const number = i => bills[i].number

  // Paid by bank transfer, with no Stripe key: the way to the first payment is the bank's export, not a card processor.
  const { next } = await done('setup.status', {})
  assert.deepEqual(next.map(row => row.step), ['collect_first_invoice'])
  assert.match(next[0].how, /nectar\.statement\.record/)

  // A company that moved here is still paid for bills in its old books, often for the same amount as this month's.
  const bakery = async words => (await done('statement.match', { content: week(`06/11/2026,FPI,OLD MILL BAKERY ${words},,150.00,1150.00`) })).lines[0]
  assert.equal((await bakery('NOV INV')).status, 'clear')
  for (const [words, why] of [['SEP INV', /it says September/], ['INV-1887', /it names invoice 1887/]]) {
    const old = await bakery(words)
    assert.equal(old.status, 'question', words)
    assert.match(old.why, why)
    assert.deepEqual(old.candidates.map(row => row.pays[0].number), [number(8)], 'the person can still say it pays this bill')
  }

  // Week one. Every line is clear; the direct debit is nobody's payment.
  const first = { content: week(...FIRST) }, seen = await done('statement.match', first)
  assert.deepEqual([seen.statement.currency, seen.statement.dateOrder, seen.statement.moneyIn, seen.counts], ['GBP', 'DMY', 269550, { clear: 4, question: 0, recorded: 0, money_back: 0, not_customer_money: 1 }])
  assert.deepEqual(await owed(), BILLS.map(([, amount]) => Math.round(amount * 100)), 'matching changes nothing')
  const key = randomUUID(), one = await done('statement.record', first, key)
  assert.deepEqual(one.recorded.map(paid), [[[number(0), 48000]], [[number(1), 120000], [number(2), 35050]], [[number(3), 40000]], [[number(4), 26500]]])
  assert.match(said(one.recorded, 'HARBOUR').why, /part payment; GBP 500.00/)
  assert.deepEqual((await done('statement.record', first, key)).recorded, one.recorded, 'a lost answer is given again')
  const again = await done('statement.record', first)
  assert.deepEqual([again.recorded.length, again.alreadyRecorded.length, again.questions.length], [0, 4, 0])

  // Week two is exported again from the third, so four days overlap.
  const second = { content: week(...FIRST.slice(2), ...named(SECOND)) }, two = await done('statement.record', second)
  assert.equal(two.alreadyRecorded.length, 2)
  assert.deepEqual(two.recorded.map(paid), [[[number(7), 64000]], [[number(3), 50000]]])
  assert.equal(said(two.recorded, number(7)).left, 6000, 'the overpayment stays to the customer’s credit')
  assert.deepEqual(two.moneyBack.map(row => [row.amount, row.customer.name]), [[-48000, 'Saltmarsh Pottery Ltd']])
  assert.deepEqual(two.notCustomerMoney.map(row => row.text), ['DD ADOBE SYSTEMS', 'CR INTEREST PAID'])
  assert.equal(two.questions.length, 4)
  assert.deepEqual(said(two.questions, 'KESTREL').candidates.map(row => row.pays[0].number), [number(5), number(6)])
  assert.match(said(two.questions, 'SALTMARSH').why, /already paid.*twice/)
  assert.match(said(two.questions, 'WINTER').why, /Only the amount matches/)
  assert.deepEqual(said(two.questions, 'TIDEWATER').candidates.map(row => row.pays[0].number), [number(9), number(10)])
  assert.deepEqual(await owed(), [0, 0, 0, 0, 0, 31000, 31000, 0, 15000, 7500, 7500])

  // The owner answers three. One answer cannot be true and stays a question.
  const answers = [{ line: said(two.questions, 'KESTREL').line, bills: [{ number: number(5) }] }, { line: said(two.questions, 'WINTER').line, bills: [{ number: number(8) }] },
    { line: said(two.questions, 'SALTMARSH').line, customer: customers['Saltmarsh Pottery Ltd'] }, { line: said(two.questions, 'TIDEWATER').line, bills: [{ number: number(9), amount: 9000 }] }]
  await agent.adopt(heldPolicy())
  const held = await call('statement.record', { ...second, answers })
  assert.equal(held.result.resultType, 'input_required')
  assert.deepEqual((await owed())[5], 31000, 'nothing is recorded before the approval')
  const approval = await agent.decideApproval(held)
  assert.equal(approval.body.approval.state, 'executed', JSON.stringify(approval.body))
  await agent.adopt(autonomousPolicy())
  assert.deepEqual(await owed(), [0, 0, 0, 0, 0, 0, 31000, 0, 0, 7500, 7500])
  const settled = await done('statement.match', second)
  assert.deepEqual([settled.counts.recorded, settled.counts.question, settled.counts.clear], [7, 1, 0])
  // Set aside, for example because it pays an old bill in the system before this one: said by the answer, not by a person.
  const aside = await done('statement.record', { ...second, answers: [{ line: said(settled.lines, 'TIDEWATER').line, notCustomerMoney: true }] })
  assert.match(said(aside.notCustomerMoney, 'TIDEWATER').why, /^The answer sent for this line set it aside.*record it there/)
  assert.match(said((await done('statement.match', second)).lines, 'TIDEWATER').why, /^An earlier answer set this line aside/)

  // Kestrel Cycles says it was not theirs: the coffee roasters paid. Both bills are right after one move.
  const wrong = said(settled.lines, 'KESTREL').payment, move = { payment: wrong, to: [{ number: number(6) }], reason: 'The roasters paid this' }
  await agent.adopt(autonomousPolicy(), { paused: true })
  assert.notEqual(errorCode(await call('payment.move', move)), null, 'Pause holds')
  await agent.adopt(autonomousPolicy())
  const moved = await done('payment.move', move)
  assert.deepEqual([moved.moved, moved.from[0].number, moved.to[0].number, moved.customer.name], [true, number(5), number(6), 'Kestrel Coffee Roasters'])
  assert.equal((await done('payment.move', move)).moved, false, 'the same move again changes nothing')
  assert.deepEqual((await owed()).slice(5, 7), [31000, 0])
  assert.match(await h.page(`/app/invoices/${bills[5].id}`, owner), new RegExp(`Payment moved away[\\s\\S]*KESTREL[\\s\\S]*${number(6)} \\(Kestrel Coffee Roasters\\)`))
  assert.match(await h.page(`/app/customers/${customers['Kestrel Coffee Roasters']}`, owner), new RegExp(`Was on[\\s\\S]*${number(5)} \\(Kestrel Cycles\\)`))

  // A person can do the same on the invoice page, and a card payment stays where its processor put it.
  await h.submit('payment.move', owner, { payment: wrong, from: bills[6].id, invoice: number(5), reason: 'Checked again' }, `/app/invoices/${bills[6].id}`)
  assert.deepEqual((await owed()).slice(5, 7), [0, 31000])
  const card = await api('payment.record', { customer: customers['Tidewater Yoga'], currency: 'GBP', amount: '75.00', received_on: '2026-11-18', method: 'card_external', reference: 'terminal-1' })
  assert.equal(errorCode(await call('payment.move', { ...move, payment: card.payment, to: [{ number: number(9) }] })), 'payment_from_processor')

  // The month end by hand: money in less interest is what customers paid; nothing was made up or lost.
  const payments = (await h.database.prepare("SELECT method,SUM(amount_cents) total,COUNT(*) n FROM nc_payments GROUP BY method").all()).results
  assert.deepEqual(payments.find(row => row.method === 'bank_transfer'), { method: 'bank_transfer', total: 48000 + 155050 + 40000 + 26500 + 31000 + 70000 + 50000 + 48000 + 15000, n: 9 })

  // Erasing one customer clears the bank words held by calls and approvals. The line keys remain, so nothing is recorded twice.
  assert.ok((await h.database.prepare("SELECT COUNT(*) n FROM agent_door_calls WHERE outcome LIKE '%SALTMARSH%'").first()).n)
  await h.database.batch((await import('../../src/nectar/bank-calls.ts')).bankCallErasure.map(query => h.database.prepare(query)))
  for (const table of ['agent_door_calls', 'agent_door_approvals', 'agent_door_audit']) assert.doesNotMatch(JSON.stringify((await h.database.prepare(`SELECT * FROM ${table}`).all()).results), /SALTMARSH|OKAFOR/, table)
  assert.equal((await done('statement.record', second)).recorded.length, 0)
  console.log('Bank statement: a month matched a hand-made ledger through the agent door.')
}
