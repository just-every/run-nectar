// A company can bill one customer by subscription and another by dated bills.
// Monthly retention counts the first only, and says how many it leaves out.
import assert from 'node:assert/strict'
import { accessToken } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { pairedAgent } from './billing-summary.mjs'
import { harnessOptions as persistent } from './delegated-reads.mjs'

export const harnessOptions = () => ({ ...persistent(), localTime: '2026-03-31T17:00:00Z' })

export async function retentionDatedBillsFlow(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  const { id: customer } = await api('customer.create', { external_id: 'monthly', name: 'Monthly Choir', billing_email: 'choir@example.test' })
  const { id: product } = await api('product.create', { code: 'plan', name: 'Plan' })
  const { id: price } = await api('price.create', { product, kind: 'flat', unit_amount: '90' })
  await api('subscription.create', { customer, start_date: '2026-03-01', price: [price] })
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
  const agent = await pairedAgent(h, owner), token = await accessToken(agent, { scope: 'read.retention_month' })
  const read = async period => (await agent.tool('nectar.retention.month', { period }, { token })).result.structuredContent
  const months = await Promise.all(['2026-03', '2026-04', '2026-05'].map(read))
  assert.deepEqual(months.map(month => [month.payingCustomers, month.closingMrrCents, month.customersOnDatedBills]), [[1, 9000, 0], [1, 9000, 2], [1, 9000, 1]])
  assert.match(months[0].definition, /Only subscriptions count/)
  console.log('Monthly retention names the customers on dated bills that it leaves out')
}
