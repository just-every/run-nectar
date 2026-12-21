// Run from the refreshed seed with the previous built Worker as argv[2].
// Use one persistent D1, installation, owner session, signing key and origin.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { autonomousPolicy, heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { pairedAgent } from './billing-summary.mjs'
import { issued } from './cadences.mjs'
import { coreMigrations } from './harness.mjs'
import { runIsolated } from './isolated.mjs'
import { counts, facts, withheld } from './door-counts.mjs'
import { grant, retire, withdrawals } from './door-withdrawal.mjs'

assert.ok(process.argv[2], 'Supply the previous dist/server directory')
const previous = resolve(process.argv[2])
const migrations = await coreMigrations()
const cut = migrations.findIndex(row => row.name === '0181_agent_review_version.sql')
assert.ok(cut > 0)
assert.equal(migrations[cut + 1].name, '0182_agent_saved_authority.sql')
const persistence = await mkdtemp(join(tmpdir(), 'nectar-door-'))
try {
  await runIsolated('door-upgrade', 'upgrade', async () => ({
    harnessOptions: () => ({ persistence, localTime: '2026-09-01T19:00:00Z',
      serverDirectory: previous, applyMigrations: migrations.slice(0, cut) }),
    upgrade,
  }))
} finally {
  await rm(persistence, { recursive: true, force: true })
}

async function upgrade(h, owner) {
  const agent = await pairedAgent(h, owner)
  const call = (limit, options) => agent.tool('nectar.reminder.due', { limit }, options)
  const rows = async sql => (await h.database.prepare(sql).all()).results
  const columns = async table => (await rows('PRAGMA table_info(' + table + ')')).map(row => row.name)
  const review = ['id', 'state', 'saved', 'marked_by', 'marked_at']
  assert.deepEqual(await columns('agent_door_reviews'), review)
  assert.deepEqual(await columns('agent_door_access_revocations'),
    ['issuer', 'origin', 'business', 'installation_id', 'token_id', 'token_exp'])
  const history = async () => ({
    audit: await rows('SELECT * FROM agent_door_audit ORDER BY sequence'),
    events: await rows('SELECT * FROM agent_door_events ORDER BY sequence'),
    usage: await rows('SELECT * FROM agent_door_usage ORDER BY rowid'),
    calls: await rows('SELECT * FROM agent_door_calls ORDER BY rowid'),
    denials: await rows('SELECT * FROM agent_door_access_revocations ORDER BY rowid'),
  })
  const approvals = () => rows('SELECT * FROM agent_door_approvals ORDER BY rowid')
  const reviews = () => rows('SELECT rowid,* FROM agent_door_reviews ORDER BY rowid')
  const native = async () => [await h.api('ageing', owner), await h.api('audit', owner),
    await h.api('notices', owner), await h.api('tasks', owner), h.mails.length]
  for (let i = 0; i < 3; i++) await issued(h, owner, 'wire-' + i)
  await h.advanceClock('2026-10-02T07:00:00Z')
  const books = await native()
  assert.equal(books[0].invoices.length, 3)
  const denied = await grant(agent)
  await retire(h, agent, denied)
  assert.equal((await call(1, denied)).status, 401)

  await agent.adopt({ ...autonomousPolicy(), rules: [{ id: 'check', class: '*', do: 'review' }], reviewers: ['sponsor'] })
  const read = await call(3)
  const page = read.result.structuredContent
  assert.deepEqual(page.invoices.map(item => item.invoice).sort(), books[0].invoices.map(item => item.id).sort())
  const id = read.result._meta['com.runeditrun/review'].id
  const mark = async () => {
    const response = await agent.personRequest('/agents/api/reviews/' + id + '/reviewed', { method: 'POST', body: '{}' })
    assert.equal(response.status, 200)
    return (await response.json()).review
  }
  assert.equal((await mark()).state, 'reviewed')
  await agent.adopt({ ...autonomousPolicy(), rules: [{ id: 'block', class: '*', do: 'blocked' }] })
  for (const size of [1, 3]) {
    const blocked = await call(size)
    assert.equal(errorCode(blocked), 'policy_blocked')
    assert.deepEqual(blocked.decision.classes[0].facts, facts(size))
  }
  await agent.adopt(heldPolicy())
  const done = await call(3), pending = await call(1)
  for (const [answer, size] of [[done, 3], [pending, 1]]) {
    assert.equal(answer.result.resultType, 'input_required')
    assert.deepEqual(answer.decision.classes[0].facts, facts(size))
  }
  assert.equal((await agent.decideApproval(done)).body.approval.state, 'executed')
  const interrupted = await call(2)
  const before = await history(), marks = await reviews(), [completed, held] = await approvals()
  assert.ok(marks[0].marked_at && marks[0].marked_by)
  assert.equal(JSON.parse(held.saved).businessAuthority, undefined)
  assert.equal(held.state, 'pending')
  console.log('Previous Worker exposed pending and blocked measures 3 and 1. Retained a marked review, denial and completed read.')

  // All requests settled. restart disposes workerd before reopening the store.
  // No agent or decision traffic until the ordered batches finish.
  await h.restart(undefined, 'dist/server')
  assert.deepEqual(await rows("SELECT id FROM agent_door_approvals WHERE state='executing'"), [])
  assert.deepEqual(await rows("SELECT decision_id FROM agent_door_calls WHERE state='running'"), [])
  // Model a crashed old runner after it claimed a real signed request.
  // No Worker owns this row. A missing result must never imply no effect.
  const claim = interrupted.result._meta['com.runeditrun/approval'].id
  // Count only the claimed row, excluding the relay trigger's writes.
  const crash = await h.database.prepare(`UPDATE agent_door_approvals SET state='executing',version=version+1
    WHERE id=? AND state='pending' RETURNING id,state`).bind(claim).all()
  assert.deepEqual(crash.results, [{ id: claim, state: 'executing' }])
  const interruptedRow = (await approvals())[2]
  for (const { statements } of migrations.slice(cut)) {
    await h.database.batch(statements.map(sql => h.database.prepare(sql)))
  }
  assert.deepEqual(await columns('agent_door_reviews'), [...review, 'version'])
  assert.deepEqual(await reviews(), marks.map(row => ({ ...row, version: 0 })))
  assert.ok(isDeepStrictEqual(await history(), before), 'migration preserved private history')
  const [retained, closed, uncertain] = await approvals()
  assert.deepEqual(uncertain, { ...interruptedRow, state: 'uncertain' })
  assert.equal((await agent.decideApproval(interrupted)).body.approval.state, 'uncertain')
  const unresolved = await call(2, { requestState: interrupted.result.requestState })
  assert.equal(errorCode(unresolved), 'approval_uncertain')
  withheld(unresolved)
  assert.equal(closed.version, held.version + 1)
  assert.equal(closed.approvals, held.approvals)
  assert.ok(isDeepStrictEqual(retained, completed))
  assert.equal(closed.id, held.id)
  assert.deepEqual([closed.state, JSON.parse(closed.result).code], ['refused', 'approval_unbound'])
  assert.deepEqual(JSON.parse(closed.saved), { ...JSON.parse(held.saved), withdrawn: 'approval_unbound' })
  assert.equal((await mark()).version, 1)
  assert.equal((await call(1, denied)).status, 401)
  assert.equal((await agent.decideApproval(pending)).body.approval.code, 'approval_unbound')
  for (const [answer, size] of [[done, 3], [pending, 1]]) {
    const retry = await call(size, { requestState: answer.result.requestState })
    assert.equal(errorCode(retry), 'approval_unbound')
    withheld(retry)
  }
  assert.deepEqual(await approvals(), [retained, closed, uncertain])
  assert.deepEqual((await history()).usage, before.usage)
  await counts(h, agent, call, page, [{ hold: done, size: 3 }, { hold: pending, size: 1, pendingOnly: true },
    { hold: interrupted, size: 2, pendingOnly: true }])
  await withdrawals(h, agent, call, page)
  assert.deepEqual(await native(), books)
  assert.deepEqual(agent.points.filter(point => !point.ok), [])

  // Code-only undo under durable Stop. Keep both migrations, the current
  // signed head, every denial, closed claim, review, usage and audit row.
  const snapshot = async () => [await history(), await approvals(), await reviews(),
    await rows('SELECT * FROM agent_door_state'), await rows('SELECT * FROM agent_door_relay ORDER BY sequence'),
    await rows('SELECT * FROM bs_settings')]
  const stopped = await snapshot()
  for (const directory of [previous, 'dist/server']) {
    await h.restart(undefined, directory)
    assert.deepEqual(await native(), books)
    assert.ok(isDeepStrictEqual(await snapshot(), stopped), 'undo preserves the stopped store')
  }
  console.log('Drained cutover and stopped rollback preserved the books and door history without replay.')
}
