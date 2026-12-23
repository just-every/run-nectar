import assert from 'node:assert/strict'
import { joinedReference } from './joined-reference.mjs'
import { totp } from './mfa.mjs'

/** A customer who joined is not billed until a person acts, or the owner has once turned on automatic bills. The agent
 * that sent the join page reads which of the two holds. */
export async function joinedBillsFlow(h, owner, { status, edge, link, visit, finance, financeFactor, factor, agent, at }) {
  const own = (path, body) => h.api(path, owner, body), later = Date.parse(at)
  const bills = async () => (await status()).subscriptionBills
  const { how, notIssued, ...off } = await bills()
  assert.deepEqual(off, { automatic: false, hour: null })
  assert.match(how, /gets no bill.*\/app\/billing#invoice-automation/)
  const buyer = await visit(link, 'automatic@example.test')
  edge.complete(buyer.attempt)
  const { customer } = await buyer.finish()
  const issued = async () => (await own('invoices')).data.filter(row => row.customer_id === customer && row.status === 'issued').length
  assert.equal(await issued(), 0)
  // The plan is billed ahead, so the first bill is due on the day of the join. One customer before this one waits too.
  assert.deepEqual([notIssued.subscriptions, (await bills()).notIssued], [1, { dueThrough: '2026-10-27', subscriptions: 2, inDraft: 0, months: [{ month: '2026-10', subscriptions: 2 }] }])

  await h.advanceClock(at)
  await own('mfa.verify', { code: totp(factor.secret, later) })
  await h.api('mfa.verify', finance, { code: totp(financeFactor.secret, later) })
  const change = async enabled => h.api('invoice.automation.decide', finance, { request: (await own('invoice.automation.prepare', { enabled, hour: 6 })).request, decision: 'approved' })
  await change(true)
  const on = await bills()
  assert.deepEqual([on.automatic, on.hour], [true, 6])
  assert.match(on.how, /joined through a payment link included.*No card is charged/)
  await own('invoice.automation.run', {})
  assert.equal(await issued(), 1, 'the bill went out with no further press')
  await change(false)
  const after = await bills()
  assert.deepEqual([after.automatic, after.notIssued.subscriptions], [false, 0])
  await joinedReference(h, owner, agent, customer)
}
