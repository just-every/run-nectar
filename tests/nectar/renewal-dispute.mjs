import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { accessToken, autonomousPolicy, heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { auditRows } from '../../src/modules/agent-door/conformance/audit-rows.mjs'
import { APPROVAL, errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { schemaErrors } from '../../src/modules/agent-door/conformance/schema.mjs'
import { file } from './harness.mjs'
import { trialLab } from './trial-staff-lab.mjs'
import { workspace } from './renewal-review.mjs'
export { harnessOptions } from './renewal-review.mjs'

const tool = 'nectar.renewal.dispute', scope = 'read.renewal_dispute'
const definition = 'Historical paid interval at hold, end exclusive. Staff review and current settings do not establish buyer authority, collection, settlement or service now or later.'
const expected = (review, currentHold, currentAutomaticRenewal = 'off') => ({
  available: true, cycle: 0, review, paidFrom: '2026-01-01', paidUntil: '2027-01-01',
  receiptNumber: 'RCT-00000001', currentAutomaticRenewal, currentHold, definition,
})
const privateText = /review-431|private follow-up|peer objection|second objection|still owed|invoice total/i
function denied(answer, code) {
  assert.equal(errorCode(answer), code)
  assert.equal(answer.result?.structuredContent, undefined)
  assert.equal(answer.result?._meta?.['com.runeditrun/receipt'], undefined)
}

export async function renewalDisputeFlow(h, owner) {
  const { api, create, runs, pay } = await workspace(h, owner)
  const account = await create('original'), other = await create('related', undefined, account.customer)
  const control = await create('control')
  const invoices = await runs('2026-01')
  for (const sub of [account, other, control]) await pay(sub, invoices)
  await h.advanceClock('2026-11-02T17:00:00Z')
  const { agent, finance, reader, peer, settings, admin } = await trialLab(h, owner)
  const { subscription, customer } = account
  const first = await account.request()
  const { hold } = await api('term.hold', first)
  const sibling = await api('term.hold', { ...await other.request(), instruction: 'Peer objection' })
  const controlHold = await api('term.hold', await control.request())
  const controlArgs = { subscription: control.subscription, hold: controlHold.hold }
  const args = { subscription, hold }
  const grant = async (who, changes = {}) => ({ token: await accessToken(agent, { ...who.claims, scope, ...changes }) })
  const signed = await grant(finance)
  const call = (input = args, options = {}) => agent.tool(tool, input, { ...signed, ...options })
  const list = async options => (await agent.mcp('tools/list', {}, options)).result.tools
  const [listed] = await list(signed)
  assert.deepEqual((await list(signed)).map(t => t.name), [tool])
  assert.equal(listed.annotations.readOnlyHint, true)
  assert.equal(listed._meta['com.runeditrun/scope'], scope)
  assert.deepEqual(listed._meta['com.runeditrun/classes'], ['sensitive'])
  assert.ok(agent.resourceScopes.includes(scope))
  const check = (answer, result) => {
    assert.equal(errorCode(answer), null)
    assert.deepEqual(schemaErrors(listed.outputSchema, answer.result.structuredContent), [])
    assert.deepEqual(answer.result.structuredContent, result)
    assert.doesNotMatch(JSON.stringify(answer.result.content), privateText)
  }
  const snapshot = async () => ({
    review: await account.review(), related: await other.review(), subscription: await account.detail(),
    invoice: await api('invoices/' + first.invoice), receipt: await api('payments/' + first.receipt + '/receipt'),
    runs: await api('runs'), jobs: await api('job-runs'), notices: await api('notices'), mail: h.mails.length,
    audit: await api('audit'), notes: await api('notes/customer/' + customer),
  })
  await agent.adopt(autonomousPolicy())
  const peerGrant = await grant(peer)
  check(await call(args, peerGrant), expected('held', 'this'))
  await api('access.end', { member: peer.id })
  assert.equal((await call(args, peerGrant)).status, 401)
  await api('access.give', { email: peer.member.email, name: peer.member.name, role: 'accountant' })
  await admin.link(peer)
  // Full native read and the same signed grant no longer suffice.
  denied(await call(args, peerGrant), 'insufficient_scope')
  const before = await snapshot()
  assert.equal((await call(args, { token: null })).status, 401)
  for (const limited of [finance, await grant(reader), await grant(finance, {
    scope: agent.resourceScopes.filter(value => value !== scope).join(' '),
  })]) {
    const options = { token: limited.token }
    assert.ok(!(await list(options)).some(t => t.name === tool))
    denied(await call(args, options), 'insufficient_scope')
  }
  for (const malformed of [{}, { hold }, { subscription }, { ...args, hold: '*' }, { ...args, hold: [hold] }])
    denied(await call(malformed), 'invalid_arguments')
  for (const action of ['term.hold', 'term.resolve']) await h.api(action, { bearer: signed.token }, {}, 401)
  denied(await call(args, { token: await accessToken(agent, { scope: 'read.reports read.trial_outcomes read.customers read.subscriptions read.invoices read.payments' }) }), 'insufficient_scope')
  const oversized = await h.raw('/mcp', { bearer: signed.token, headers: { 'Mcp-Name': tool },
    body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: { ...args, hold: 'x'.repeat(1048577) } } } })
  assert.equal(oversized.status, 413)
  await oversized.body.cancel()
  await agent.adopt({ ...autonomousPolicy(), rules: [{ id: 'blocked', class: '*', do: 'blocked' }] })
  denied(await call(), 'policy_blocked')
  await agent.adopt(autonomousPolicy())
  const original = await call()
  check(original, expected('held', 'this'))
  for (const input of [{ subscription: other.subscription, hold }, { subscription, hold: sibling.hold },
    { subscription, hold: randomUUID() }, { subscription: randomUUID(), hold }]) check(await call(input), { available: false })
  assert.deepEqual(await snapshot(), before)
  for (const [topic, question] of [['total', 'What is the invoice total?'], ['balance', 'What is still owed?']]) {
    await h.api('answer.read', finance.cookie, { customer, invoice: first.invoice, topic, question })
    await api('note.add', { kind: 'customer', record: customer, body: question })
  }
  await h.restart()
  check(await call(), expected('held', 'this'))
  const decide = async (decision, extra = {}) => {
    const review = await account.review()
    return h.api('term.resolve', finance.cookie, { ...review.target, hold: review.hold, decision,
      evidence: 'Private follow-up ' + decision, confirm: true, ...extra })
  }
  async function request(input = args) {
    const answer = await call(input)
    assert.equal(answer.result.resultType, 'input_required')
    assert.equal(answer.result.structuredContent, undefined)
    const path = '/agents/api/approvals/' + answer.result._meta[APPROVAL].id
    const cookie = finance.cookie
    assert.equal((await h.raw(path, { cookie: peer.cookie })).status, 401)
    assert.equal((await h.raw(path, { cookie: reader.cookie })).status, 401)
    const { approval } = await (await h.raw(path, { cookie })).json()
    assert.deepEqual(approval.summary.arguments, input)
    assert.doesNotMatch(JSON.stringify(approval), privateText)
    const body = { revision: approval.revision, summary_sha256: approval.summary_sha256 }
    return {
      resume: options => call(input, { requestState: answer.result.requestState, ...options }),
      approve: async () => (await (await h.raw(path + '/approve', { cookie, body })).json()).approval,
    }
  }
  await agent.adopt(heldPolicy())
  const pending = await request(), approved = await request()
  assert.equal((await pending.resume()).result.resultType, 'input_required')
  assert.equal((await approved.approve()).state, 'executed')
  check(await approved.resume(), expected('held', 'this'))
  for (const req of [pending, approved]) denied(await req.resume({ token: finance.token }), 'insufficient_scope')
  denied(await approved.resume(await grant(finance, { consent: randomUUID() })), 'approval_authority_lost')
  denied(await pending.resume(await grant(finance, { consent: randomUUID() })), 'sponsor_unavailable')
  await decide('restore', { customer_reaffirmed: true })
  denied(await pending.resume(), 'approval_evidence_changed')
  const refused = await pending.approve()
  assert.deepEqual([refused.state, refused.code], ['refused', 'approval_evidence_changed'])
  denied(await approved.resume(), 'approval_evidence_changed')
  await agent.adopt(autonomousPolicy())
  check(await call(), expected('restored', 'none', 'on'))
  const second = await api('term.hold', { ...await account.request(), instruction: 'Second objection' })
  const later = { subscription, hold: second.hold }
  await h.restart()
  const both = await snapshot()
  check(await call(), expected('restored', 'another'))
  check(await call(later), expected('held', 'this'))
  assert.deepEqual(await snapshot(), both)
  await decide('nonrenewal')
  const closed = await snapshot()
  check(await call(later), expected('nonrenewal', 'none'))
  check(await call(), expected('restored', 'none'))
  assert.deepEqual(closed.receipt, before.receipt)
  assert.deepEqual(closed.invoice, before.invoice)
  assert.equal(closed.mail, before.mail)
  assert.deepEqual(closed.jobs, before.jobs)
  assert.deepEqual(await snapshot(), closed)
  const rows = (await auditRows(agent, { agents: [finance.claims.act.sub] })).rows.filter(row => row.tool === tool)
  const audit = rows.find(row => row.id === original.decision.id)
  assert.deepEqual(audit.classes, [{ class: 'sensitive', facts: { kind: 'renewal_dispute', measure: 1 } }])
  assert.deepEqual(audit.scopes, [scope])
  assert.match(audit.resource.id, /^[a-f0-9]{64}$/)
  assert.ok(rows.some(row => row.code === 'approval_evidence_changed'))
  assert.ok(rows.some(row => row.outcome === 'done' && row.approval))
  assert.doesNotMatch(JSON.stringify(rows), privateText)
  for (const value of [hold, subscription, customer, first.receipt, first.receipt_number, first.invoice])
    assert.ok(!JSON.stringify(rows).includes(value))
  if (process.env.NECTAR_TERMREAD_BASE) {
    await h.restart(undefined, process.env.NECTAR_TERMREAD_BASE)
    denied(await call(), 'tool_not_found')
    assert.deepEqual(await account.review(), closed.review)
    await h.restart(undefined, 'dist/server')
    check(await call(), expected('restored', 'none'))
    assert.deepEqual(await snapshot(), closed)
  }
  await agent.adopt(heldPolicy())
  const removed = await request(), previous = await request()
  assert.equal((await previous.approve()).state, 'executed')
  await admin.unlink(finance)
  for (const req of [removed, previous]) assert.equal((await req.resume()).status, 401)
  await admin.link(finance)
  for (const req of [removed, previous]) denied(await req.resume(), 'sponsor_unavailable')
  const erasePending = await request(), eraseApproved = await request()
  assert.equal((await eraseApproved.approve()).state, 'executed')
  const { id } = await api('erasure.request', { customer })
  await api('erasure.verify', { request: id, reason: 'Synthetic verification', evidence: file('proof.txt', 'Synthetic', 'text/plain') })
  await api('erasure.approve', { request: id, confirm: true })
  await h.restart()
  for (const req of [erasePending, eraseApproved]) denied(await req.resume(), 'approval_evidence_changed')
  assert.equal((await erasePending.approve()).state, 'refused')
  await agent.adopt(autonomousPolicy())
  check(await call(), { available: false })
  check(await call(later), { available: false })
  await agent.adopt(heldPolicy())
  // Native erasure suppresses the source, but Base retains approval records.
  const retained = await h.database.prepare(`SELECT saved,result FROM agent_door_approvals
    WHERE json_extract(saved,'$.tool')=? AND json_extract(saved,'$.args.hold')=?`).bind(tool, hold).all()
  assert.ok(retained.results.some(row => row.result?.includes(first.receipt_number)))
  assert.doesNotMatch(JSON.stringify(retained.results), privateText)
  const stopped = await request(controlArgs), done = await request(controlArgs)
  assert.equal((await done.approve()).state, 'executed')
  assert.equal((await done.resume()).result.structuredContent.review, 'held')
  await settings(3, null)
  await h.restart()
  for (const req of [stopped, done]) assert.equal((await req.resume()).status, 401)
  assert.equal((await call(controlArgs)).status, 401)
  assert.equal((await control.review()).hold, controlHold.hold)
  console.log('SUB-004 signed renewal dispute, exact history, current setting, approval, withdrawal, erasure and Stop passed')
}
