import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { auditRows } from '../../src/modules/agent-door/conformance/audit-rows.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { callback } from './cadences.mjs'
import { manager, previewName, sendName, readScope, sendScope, scopes, instant, request, external, refused } from './reminder-agent.mjs'
export { harnessOptions } from './reminder-delivery.mjs'

const base = process.env.NECTAR_REMINDER_BASE
const deliveryName = 'nectar.reminder.delivery', recoveryName = 'nectar.reminder.recovery'

export async function reminderSendFlow(h, owner) {
  const { api, agent, grant, tools, list, issue, policy, preview, act, send, records, mail, delivery, pay } = await manager(h, owner)
  const [read, action] = tools
  assert.equal(read.annotations.readOnlyHint, true)
  assert.deepEqual(action.annotations, { readOnlyHint: false, destructiveHint: false, openWorldHint: true })
  assert.deepEqual(action.inputSchema.required.sort(), ['confirmation', 'idempotency_key', 'invoice', 'stage'])
  assert.equal(action.inputSchema.additionalProperties, false)
  assert.deepEqual(action._meta['com.runeditrun/classes'], ['external', 'sensitive'])
  for (const scope of [readScope, sendScope]) assert.ok(agent.resourceScopes.includes(scope))
  const oldScopes = agent.surface.tools.filter(t => !tools.some(target => target.name === t.name)).map(t => t.scope)
  const old = await grant(oldScopes.join(' '))
  assert.ok(!(await list(old)).some(tool => [previewName, sendName].includes(tool.name)))
  const row = await issue('standing')
  const peer = await issue('untouched')
  await policy()
  await h.advanceClock(instant)
  const due = (await agent.tool('nectar.reminder.due', {}, old)).result.structuredContent
  const candidate = due.invoices.find(item => item.invoice === row.id)
  assert.deepEqual([candidate.balanceCents, candidate.stage, candidate.hold], [15000, 1, null])
  const before = await api('cadences'), count = h.mails.length
  const absent = async args => {
    assert.deepEqual(await list(), [])
    refused(await send(args ?? { invoice: row.id, stage: 1, confirmation: '0'.repeat(64), idempotency_key: randomUUID() }), 'tool_not_found')
    assert.deepEqual(await delivery(row), { available: true, status: args ? 'accepted' : 'no_record', followUp: 'none' })
  }
  if (base) {
    await h.restart(undefined, base)
    await absent()
    await h.restart(undefined, 'dist/server')
    assert.deepEqual(await api('cadences'), before)
  }
  await agent.adopt(external('autonomous', { seed: 'nectar', counterparty: 'known', max: 1 }))
  const checked = await preview(row, candidate.stage)
  assert.deepEqual([checked.invoice, checked.currentStage, checked.collectibleCents, checked.wouldEmailBillingAddress,
    checked.hold, checked.humanRequired, checked.wouldOpenOwnerTask], [row.id, 1, 15000, true, null, false, false])
  assert.deepEqual(checked.wouldSupersedeStages, [-3])
  const args = request(checked)
  const onlyPreview = await grant(readScope), onlySend = await grant(sendScope)
  assert.deepEqual((await list(onlyPreview)).map(t => t.name), [previewName])
  assert.deepEqual(await list(onlySend), [])
  for (const bearer of [old, onlyPreview, onlySend, await grant('read.reports read.invoices read.payments read.customers read.reminder_delivery')]) {
    const denied = await send(args, bearer)
    assert.equal(denied.status, 403)
    refused(denied, 'insufficient_scope')
    assert.ok(denied.headers.get('www-authenticate').includes(scopes))
  }
  assert.equal((await send(args, { token: null })).status, 401)
  const actionGrant = await grant()
  for (const name of [deliveryName, recoveryName, 'nectar.reminder.due']) {
    assert.equal((await agent.tool(name, {}, actionGrant)).status, 403)
  }
  for (const path of ['cadence.approve', 'cadence.run', 'payment.record', 'cadence.policy.prepare', 'credential.issue']) {
    await h.api(path, { bearer: actionGrant.token }, {}, 401)
  }
  refused(await send({ ...args, idempotency_key: undefined }), 'idempotency_key_required')
  for (const change of [{ stage: -3 }, { stage: 2 }, { invoice: 'other' }, { confirmation: undefined }]) {
    refused(await send({ ...args, ...change }), 'invalid_arguments')
  }
  for (const change of [{ invoice: peer.id }, { stage: 7 }, { confirmation: '0'.repeat(64) }]) {
    refused(await send({ ...args, ...change }), 'approval_evidence_changed')
  }
  refused(await send({ ...args, to: ['other@example.test'], recipient: 'other@example.test', body: 'override',
    subject: 'override', from: 'x@example.test', approved: true, asOf: '2099-01-01' }), 'invalid_arguments')
  refused(await send(args, await grant(scopes, { consent: randomUUID() })), 'approval_evidence_changed')
  assert.deepEqual(await api('cadences'), before)
  assert.equal(h.mails.length, count)

  const sent = await send(args)
  assert.equal(errorCode(sent), null)
  assert.equal(sent.decision.disposition, 'autonomous')
  assert.deepEqual(sent.decision.classes.map(c => [c.class, c.facts]), [
    ['external', { counterparty: 'known', measure: 1 }], ['sensitive', { kind: 'reminder_send', measure: 1 }],
  ])
  const accepted = { status: 'accepted', hold: null }
  assert.deepEqual(sent.result.structuredContent, accepted)
  const reservation = (await records(row)).find(d => d.stage === 1)
  assert.deepEqual([reservation.status, reservation.approval_mode, reservation.approved_by], ['accepted', 'policy', 'system:cadence-policy'])
  assert.equal(reservation.recipient, row.email)
  assert.equal(reservation.subject, `Cedar Software Inc: ${row.number}, USD 150.00, stage 1`)
  assert.equal(reservation.body, `Please arrange the recorded transfer for ${row.number}: USD 150.00 (stage 1).\n\nInvoice ${row.number}; due October 1, 2026.\nAmount requested: USD 150.00.`)
  const [message] = mail(row)
  assert.deepEqual([message.from, [message.to].flat(), message.subject, message.text],
    [h.vars.MAIL_FROM, [row.email], reservation.subject, reservation.body])
  assert.equal(message.html, `<pre style="white-space:pre-wrap;font:16px/1.5 sans-serif">${reservation.body}</pre>`)
  assert.equal(message.headers['Auto-Submitted'], 'auto-generated')
  assert.ok(!message.cc && !message.bcc)
  assert.equal(h.mails.length, count + 1)
  assert.deepEqual(await records(peer), [])
  assert.deepEqual(await delivery(row), { available: true, status: 'accepted', followUp: 'none' })
  const snapshot = await api('cadences')
  await h.restart()
  assert.deepEqual(await act(args), accepted)
  refused(await send({ ...args, invoice: peer.id }), 'idempotency_conflict')
  refused(await send(args, await grant(scopes, { consent: randomUUID() })), 'forbidden')
  assert.deepEqual(await api('cadences'), snapshot)
  assert.equal((await preview(row)).hold, 'already_claimed')
  assert.equal(mail(row).length, 1)
  if (base) {
    await h.restart(undefined, base)
    await absent(args)
    assert.deepEqual(await api('cadences'), snapshot)
    await h.restart(undefined, 'dist/server')
    assert.deepEqual(await act(args), accepted)
    assert.equal(mail(row).length, 1)
    console.log('Same store: base lacks reminder action, rollback retained native evidence, re-upgrade replayed once.')
  }

  const window = { from: '2026-10-02T00:00:00Z', to: '2026-10-03T00:00:00Z', asOf: '2026-10-04T00:00:00Z' }
  const recovery = async () => (await agent.tool(recoveryName, window,
    await grant('read.reminder_recovery read.reminder_delivery read.collection_detail'))).result.structuredContent
  const initial = await recovery()
  assert.deepEqual(initial.stages, [{ stage: -3, outcome: 'not_attempted', count: 1 }, { stage: 1, outcome: 'accepted', count: 1 }])
  assert.deepEqual([initial.totals.attempts, initial.totals.invoicesWithNewPayments, initial.totals.laterAppliedCents], [1, 0, 0])
  await h.advanceClock('2026-10-03T08:00:00Z')
  assert.equal(await callback(h, 'email.delivered', reservation, '2026-10-03T07:00:00Z'), 204)
  assert.equal((await delivery(row)).status, 'delivered')
  assert.equal((await recovery()).totals.invoicesWithNewPayments, 0)
  await pay(row, '25.00')
  const applied = await recovery()
  assert.deepEqual([applied.totals.invoicesWithNewPayments, applied.totals.laterAppliedCents], [1, 2500])
  assert.equal((await api('ageing')).invoices.find(i => i.id === row.id).balance_cents, 12500)
  assert.deepEqual(await act(args), accepted, 'the original receipt remains a submission, even after delivery and application')
  const { rows, differs } = await auditRows(agent)
  assert.equal(differs, 0)
  assert.ok(rows.some(r => r.replay_of === sent.decision.id && r.outcome === 'replayed'))
  assert.equal(rows.filter(r => r.tool === sendName && r.outcome === 'done').length, 1)
  assert.equal(h.mails.length, count + 1)
  assert.deepEqual(agent.points.filter(p => !p.ok), [])
  console.log('Signed reminder, exact intercepted message, replay, separate delivery and partial application passed.')
}
