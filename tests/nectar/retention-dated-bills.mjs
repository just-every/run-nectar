// A company can bill one customer by subscription and another by dated bills.
// Monthly retention counts the first only, and says how many it leaves out.
import assert from 'node:assert/strict'

/** Runs on 31 March with one customer on a subscription of 100.00 a month, and leaves the clock in June. */
export async function datedBillsLeftOut(h, { api, read }) {
  const bill = (id, day, number) => ({ reference: `${id}/${number}`, source: { agreement: id, revision: 1, title: 'Yearly plan, billed by the month', signed_on: '2026-03-30' },
    customer: { external_id: id, name: `Customer ${id}`, billing_email: `${id}@example.test` }, currency: 'USD',
    lines: [{ description: 'Plan for the month', amount: '600.00', taxable: false }], total: '600.00', service_date: day, due_date: day })
  const days = ['2026-04-01', '2026-05-01', '2026-06-01']
  for (const id of ['opera', 'drums']) {
    const { results } = await api('bills.propose', { bills: days.map((day, number) => bill(id, day, number)) })
    await api('proposal.decide', { proposal: results[0].proposal, decision: 'approved' })
  }
  const cancelled = (await api('planned-bills')).bills.find(row => row.customer.external_id === 'drums' && row.issue_on === days[1])
  await api('planned_bill.cancel', { proposal: cancelled.proposal, reason: 'One month off' })

  await h.advanceClock('2026-06-02T17:00:00Z')
  const months = []
  for (const period of ['2026-03', '2026-04', '2026-05']) months.push(await read(period))
  assert.deepEqual(months.map(month => [month.payingCustomers, month.closingMrrCents, month.customersOnDatedBills]), [[1, 10000, 0], [1, 10000, 2], [1, 10000, 1]])
  assert.match(months[0].definition, /Only subscriptions count/)
}
