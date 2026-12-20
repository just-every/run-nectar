import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { auditRows } from '../../src/modules/agent-door/conformance/audit-rows.mjs'
import { callback } from './cadences.mjs'
import { manager, sendName, instant, request, approval, external, refused } from './reminder-agent.mjs'
export { harnessOptions } from './reminder-delivery.mjs'

// Hold only the intercepted network response. The two real doors see
// each other's committed D1 claims while the provider outcome is unknown.
async function inFlight(h, row, operation, competing) {
  const { promise: waitFor, resolve } = Promise.withResolvers()
  h.mailResponses.push({ to: row.email, waitFor, status: 200, body: { id: randomUUID() } })
  const running = operation()
  try {
    const deadline = Date.now() + 10000
    while (!h.mails.some(m => [m.to].flat().includes(row.email))) {
      assert.ok(Date.now() < deadline, 'native request reached the intercepted mail edge')
      await delay(10)
    }
    await competing()
  } finally {
    resolve()
    await running
  }
  return running
}

export async function reminderRaceFlow(h, owner) {
  const { api, agent, policy, issue, preview, send, act, pending, release, mail, records, delivery } = await manager(h, owner)
  const first = await issue('agent-first')
  await policy()
  await h.advanceClock(instant)
  const tick = async () => {
    const response = await h.raw('/cdn-cgi/local/scheduled?time=' + Date.parse(instant) + '&cron=0%2014%20*%20*%20*')
    assert.equal(response.status, 200)
    await response.text()
  }
  const staff = () => api('cadence.run', {})
  const args = request(await preview(first))
  const accepted = await inFlight(h, first, () => act(args), async () => {
    assert.equal((await delivery(first)).status, 'uncertain')
    refused(await send(args), 'call_in_progress')
    refused(await send({ ...args, idempotency_key: randomUUID() }), 'approval_evidence_changed')
    await Promise.all([staff(), tick()])
    assert.equal(mail(first).length, 1)
  })
  assert.equal(accepted.status, 'accepted')
  const other = await issue('staff-first')
  const competing = request(await preview(other))
  await inFlight(h, other, staff, async () => {
    refused(await send(competing), 'approval_evidence_changed')
    assert.equal((await delivery(other)).status, 'uncertain')
    assert.equal(mail(other).length, 1)
  })
  const third = await issue('scheduler-first')
  await agent.adopt(approval)
  const scheduled = request(await preview(third)), waiting = await pending(scheduled)
  await tick()
  const refusedAfterTick = await release(waiting)
  assert.deepEqual([refusedAfterTick.state, refusedAfterTick.code], ['refused', 'approval_evidence_changed'])
  refused(await send(scheduled), 'approval_evidence_changed')
  assert.equal((await delivery(third)).status, 'accepted')

  await agent.adopt({ ...external('review'), reviewers: ['role:owner'] })
  const lost = await issue('uncertain')
  const unknown = request(await preview(lost))
  h.mailResponses.push({ to: lost.email, status: 500, body: { name: 'provider_error' } })
  const attempt = await send(unknown)
  assert.deepEqual(attempt.result.structuredContent, { status: 'uncertain', hold: null })
  const review = attempt.result._meta['com.runeditrun/review']
  assert.ok((await agent.personJson('/agents/api/reviews')).reviews.some(r => r.id === review.id && r.tool === sendName))
  await h.restart()
  assert.equal((await act(unknown)).status, 'uncertain')
  assert.equal((await delivery(lost)).status, 'uncertain')
  assert.deepEqual(await act(request(await preview(lost))), { status: 'not_attempted', hold: 'uncertain' })
  await Promise.all([staff(), tick()])
  for (const row of [first, other, third, lost]) {
    assert.equal(mail(row).length, 1)
    assert.equal((await records(row)).filter(d => d.claimed_at !== null).length, 1)
  }
  const { rows, differs } = await auditRows(agent)
  assert.equal(differs, 0)
  assert.ok(rows.some(r => r.id === attempt.decision.id && r.review.id === review.id))
  const stage = (await records(first)).find(d => d.stage === 1)
  assert.equal(await callback(h, 'email.bounced', stage, instant), 204)
  await h.advanceClock('2026-10-16T07:00:00Z')
  assert.equal((await preview(first, 15)).hold, 'bounce_open')
  assert.equal((await preview(lost, 15)).hold, 'uncertain')
  const last = await preview(other, 15)
  assert.equal(last.wouldOpenOwnerTask, true)
  assert.deepEqual(last.wouldSupersedeStages, [7])
  const catchup = request(last)
  assert.equal((await act(catchup)).status, 'accepted')
  assert.equal((await act(catchup)).status, 'accepted')
  assert.deepEqual((await records(other)).map(d => [d.stage, d.status]).sort((a,b) => a[0]-b[0]),
    [[-3,'superseded'],[1,'accepted'],[7,'superseded'],[15,'accepted']])
  const escalations = (await api('cadences')).escalations
  assert.deepEqual(escalations.map(e => [e.invoice_id, e.owner_email]), [[other.id, h.vars.OWNER_EMAIL]])
  assert.equal(mail(other).length, 2)
  assert.deepEqual(agent.points.filter(p => !p.ok), [])
  console.log('Pending network races, staff and Cron claims, uncertainty, review, bounce hold and one owner escalation passed.')
}
