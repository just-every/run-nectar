import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { accessToken, autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { file } from './harness.mjs'
import { holdPolicy } from './billing-link-lifetime.mjs'
import { detail, evidencePath, reportPath, scope, summary } from './allocation-reads.mjs'

export async function withdrawal(h, api, agent, lab, customer, invoice, base, snapshot) {
  const asOf = h.vars.NECTAR_LOCAL_TIME
  const window = { from: '2026-10-22T10:00:00Z', to: asOf, asOf }
  const args = { invoice, asOf }, totals = { metric: 'allocation_balances', ...window }
  const read = options => agent.tool(detail, args, { ...lab.grant, ...options })
  const book = options => agent.tool(summary, totals, { ...lab.aggregate, ...options })
  const replay = response => ({ requestState: response.result.requestState })
  const path = response => '/agents/api/approvals/' + response.result._meta['com.runeditrun/approval'].id
  const usage = async () => (await h.database.prepare('SELECT count(*) AS n FROM agent_door_usage').first()).n
  const count = await usage()
  await agent.adopt(holdPolicy)
  const held = await read(), aggregate = await book()
  for (const answer of [held, aggregate]) {
    assert.equal(answer.result.resultType, 'input_required')
    assert.equal(answer.result.structuredContent, undefined)
    assert.equal((await agent.decideApproval(answer)).body.approval.state, 'executed')
  }
  for (let n = 0; n < 2; n++) {
    assert.deepEqual((await read(replay(held))).result.structuredContent, await api(evidencePath(args)))
    assert.deepEqual((await book(replay(aggregate))).result.structuredContent, await api(reportPath(window)))
  }
  assert.equal(await usage(), count + 2)
  assert.equal((await read({ ...lab.aggregate, ...replay(held) })).status, 403)
  const other = { token: await accessToken(agent, { consent: randomUUID(), scope }) }
  assert.equal(errorCode(await read({ ...other, ...replay(held) })), 'sponsor_unavailable')

  const { id } = await api('erasure.request', { customer })
  await api('erasure.verify', { request: id, reason: 'Synthetic verification', evidence: file('proof.txt', 'Synthetic', 'text/plain') })
  await api('erasure.approve', { request: id, confirm: true })
  await h.restart()
  assert.equal(errorCode(await read(replay(held))), 'approval_evidence_changed')
  assert.equal(errorCode(await book(replay(aggregate))), 'approval_evidence_changed')
  assert.equal(await usage(), count + 2)
  await agent.adopt(autonomousPolicy())
  const hidden = await lab.evidence(args)
  assert.deepEqual(hidden, await lab.evidence({ invoice: randomUUID(), asOf }))
  assert.deepEqual([hidden.coverage, hidden.evidence], ['no_source', null])
  const remaining = await lab.book(window)
  assert.deepEqual(remaining.amounts.map(r => [r.currency, r.atCutoff.allocatedCents]), [['CAD', 600]])

  await agent.adopt(holdPolicy)
  const pending = await read()
  const revoked = { agents: [], consents: [agent.consent] }
  await agent.adopt(autonomousPolicy(), { revoked })
  assert.equal((await agent.decideApproval(pending)).body.code, 'approval_expired')
  const before = await snapshot(), used = await usage()
  const check = async () => {
    assert.equal((await agent.mcp('tools/list', {}, lab.grant)).status, 401)
    assert.equal((await agent.tool(summary, { ...window, metric: 'confirmed_collections' }, lab.aggregate)).status, 401)
    assert.equal((await agent.personJson(path(held))).approval.state, 'executed')
    assert.equal((await agent.personJson(path(pending))).approval.state, 'expired')
    assert.deepEqual(await snapshot(), before)
    assert.equal(await usage(), used)
  }
  const checkUpgrade = async () => {
    await check()
    assert.equal((await read()).status, 401)
    assert.equal((await read(replay(held))).status, 401)
    assert.equal((await book(replay(aggregate))).status, 401)
  }
  await checkUpgrade()
  if (base) {
    await h.restart(undefined, base)
    await check()
    assert.deepEqual(await lab.list(other), [])
    // The base resolves the unknown tool before evaluating its grant.
    for (const options of [lab.grant, other]) {
      const refused = await read(options)
      assert.deepEqual([refused.status, errorCode(refused), refused.result], [400, 'tool_not_found', undefined])
    }
    await api(reportPath(window), undefined, 400)
    await h.restart(undefined, 'dist/server')
    console.log('Rollback and forward on retained D1 preserved erasure, usage, decisions and revocation.')
  }
  await checkUpgrade()
  assert.deepEqual((await read(other)).result.structuredContent, hidden)
  await agent.adopt({ ...autonomousPolicy(), rules: [{ id: 'deny', class: '*', do: 'blocked' }] }, { revoked })
  assert.equal(errorCode(await read(other)), 'policy_blocked')
  await agent.adopt(autonomousPolicy(), { revoked, paused: true })
  assert.equal(errorCode(await read(other)), 'agents_paused')
}
