// Who owes money, read by an agent: runs inside bookPlanningFlow. Each amount is
// the sum a person sees on the invoice, and a refused charge is named once.
import assert from 'node:assert/strict'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { schemaErrors } from '../../src/modules/agent-door/conformance/schema.mjs'

const name = 'nectar.bills.open'

export async function openBillsRead(h, owner, { agent, signed }, edge) {
  const api = (path, args) => h.api(path, owner, args)
  const read = async (args = {}) => {
    const answer = await signed(name, args)
    assert.equal(errorCode(answer), null, JSON.stringify(answer.result ?? answer.body))
    assert.deepEqual(schemaErrors(agent.listed.get(name).outputSchema, answer.result.structuredContent), [])
    return answer.result.structuredContent
  }
  const before = await read()
  const customer = async (external_id, currency = 'USD') => (await api('customer.create', { external_id, name: `Customer ${external_id}`, billing_email: `${external_id}@example.test`, currency })).id
  const bill = async (id, amount, issue_date = '2026-11-21') => {
    const { charge } = await api('charge.add', { customer: id, amount, description: 'Synthetic service', effective_date: '2026-11-21', taxable: false })
    const invoice = (await api('invoice.manual', { customer: id, charges: [charge], service_date: '2026-11-21' })).id
    await api('invoice.approve', { invoice, acknowledge: true })
    await api('invoice.finalise', { invoice, issue_date })
    return invoice
  }
  const pay = async (id, invoice, amount) => api('payment.allocate', { invoice, amount, payment:
    (await api('payment.record', { customer: id, amount, received_on: '2026-11-21', method: 'bank_transfer', reference: `PAID-${invoice}` })).payment })
  const part = await customer('part'), card = await customer('card'), pounds = await customer('pounds', 'GBP'), settled = await customer('settled')
  const partBill = await bill(part, '100'), cardBill = await bill(card, '40'), poundsBill = await bill(pounds, '25'), settledBill = await bill(settled, '60')
  await pay(part, partBill, '30')
  await api('credit.issue', { invoice: partBill, amount: '20', reason: 'Synthetic smaller job' })
  await pay(settled, settledBill, '60')
  await api('collection.customer.bind', { customer: card, account_ref: edge.native.accounts.get(1), stripe_customer_ref: 'synthetic-nectar-native-customer-1', confirm: true })
  edge.native.refuseNext('card_declined')
  assert.equal((await api('collection.confirm', (await api('collection.prepare', { invoice: cardBill })).instructions.confirm)).status, 'declined')

  const { bills, owed, asOf } = await read(), mine = id => bills.find(row => row.invoice === id)
  assert.equal(mine(settledBill), undefined, 'a bill paid in full is not listed')
  assert.deepEqual([mine(partBill).customer, mine(partBill).totalCents, mine(partBill).paidCents, mine(partBill).creditedCents, mine(partBill).owedCents, mine(partBill).chargeRefused],
    [{ id: part, externalId: 'part', name: 'Customer part' }, 10000, 3000, 2000, 5000, null])
  assert.deepEqual([mine(cardBill).owedCents, mine(cardBill).chargeRefused], [4000, { on: asOf, reason: 'card_declined' }])
  assert.deepEqual([mine(poundsBill).currency, mine(poundsBill).owedCents], ['GBP', 2500])
  for (const row of bills) {
    assert.equal(row.owedCents, (await api(`invoices/${row.invoice}`)).balanceCents, 'the figure a person sees')
    assert.equal(row.totalCents - row.creditedCents - row.paidCents - row.writtenOffCents, row.owedCents)
  }
  const earlier = before.owed.find(row => row.currency === 'USD')
  assert.deepEqual(owed, [{ currency: 'GBP', bills: 1, owedCents: 2500, overdueCents: 0 }, { currency: 'USD', bills: earlier.bills + 2, owedCents: earlier.owedCents + 9000, overdueCents: earlier.overdueCents }])
  const after = await read({ after: bills[0].invoice })
  assert.deepEqual([after.bills.map(row => row.invoice), after.owed], [bills.slice(1).map(row => row.invoice), owed], 'a later page keeps the whole total')
  assert.deepEqual((await read({ customer: part })).bills.map(row => row.invoice), [partBill])

  // A promise a person records stands beside the bill; the latest one counts.
  assert.equal(mine(partBill).promisedThrough, null)
  for (const pay_date of ['2026-12-20', '2026-12-28']) await api('cadence.promise', { invoice: partBill, pay_date, note: 'Said so on the phone' })
  const [promised] = (await read({ customer: part })).bills
  assert.deepEqual([promised.promisedThrough, promised.owedCents], ['2026-12-28', 5000])
}
