// NEC-16 / GOV-005: taking a move back after one of its customers was erased.
// What the books keep for that customer still uses the catalogue of the move, so
// undo refuses before it removes anything. An undo that had already begun can end:
// a person reads what goes and what stays, and only that happens.
// Runs at the end of import-originals.mjs, on the books that journey leaves.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { file } from './harness.mjs'

// An erased customer never moves in again, so each part brings a company of its own.
const SECOND = [['_Nc', '_Second'], ['il_', 'il_second_'], ['api_calls', 'second_calls'], ['ATLAS-', 'SECOND-A'], ['HARBOR-', 'SECOND-H'],
  ['Atlas Freight Inc', 'Second Freight Inc'], ['Harbor Analytics LLC', 'Second Analytics LLC'], ['Willow Bend Studio', 'Second Bend Studio'], ['@', '+second@']]
export const capture = async (changes = []) => Object.fromEntries(await Promise.all(['manifest', 'customers', 'products', 'prices', 'subscriptions', 'invoices', 'meters'].map(async name => {
  const text = await readFile(new URL(`../fixtures/stripe/${name}.json`, import.meta.url), 'utf8')
  return [name, file(`${name}.json`, changes.reduce((value, [from, to]) => value.replaceAll(from, to), text), 'application/json')]
})))

export function doors(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  return {
    api,
    customer: async name => (await api('customers')).find(row => row.name === name),
    apply: async files => (await api('import.apply', { ...files, fingerprint: (await api('import.preview', files)).fingerprint })).job,
    async erase(id) {
      const request = await api('erasure.request', { customer: id })
      await api('erasure.verify', { request: request.id, reason: 'Synthetic identity verified independently', evidence: file('synthetic-verification.txt', 'Synthetic verified identity') })
      return api('erasure.approve', { request: request.id, confirm: true })
    },
    move: async job => (await api('imports')).find(row => row.id === job),
    book: async () => ({ customers: await api('customers'), catalog: await api('catalog'), shadow: await api('shadow') }),
    removals: async job => (await h.database.prepare('SELECT COUNT(*) AS n FROM ik_provenance WHERE job_id = ? AND reversed = 1').bind(job).first()).n,
  }
}

export async function undoRefusedAfterErasure(h, owner) {
  const { api, customer, apply, erase, move, book, removals } = doors(h, owner)
  const job = await apply(await capture())
  assert.deepEqual((await move(job)).blockers, [])
  await erase((await customer('Atlas Freight Inc')).id)

  const { state, blockers, finish } = await move(job)
  assert.equal(state, 'completed')
  assert.equal(finish, undefined, 'Nothing was begun, so there is nothing to finish')
  assert.deepEqual([...new Set(blockers.map(row => `${row.kind} ${row.cause}`))], ['price erasure'], 'The journal says before any undo what the erased customer still uses')
  assert.match(await h.page('/app/import', owner), /still used by what is kept for an erased customer/)

  const before = await book()
  for (const attempt of ['first', 'second']) {
    const refused = await api('import.job', { job, action: 'undo' }, 409)
    assert.equal(refused.error, 'undo_blocked', attempt)
    assert.deepEqual(refused.detail.blockers, blockers)
    assert.equal(refused.detail.finish, undefined)
  }
  assert.equal((await move(job)).state, 'completed', 'A refused undo leaves no job half-way')
  assert.equal(await removals(job), 0)
  assert.deepEqual(await book(), before, 'The other customers, their plans and the catalogue are as they were')

  // A record made here that names a moved one without editing it counts the same.
  const harbor = await customer('Harbor Analytics LLC'), meter = (await api('catalog')).meters.find(row => row.code === 'api_calls')
  await api('usage.control', { customer: harbor.id, meter: meter.id, day: '2026-09-02', expected_count: 1, expected_quantity: '5' })
  const used = (await api('import.job', { job, action: 'undo' }, 409)).detail.blockers
  for (const target of [harbor.id, meter.id]) assert.ok(used.some(row => row.target === target && !row.cause), 'A count to expect keeps its customer and meter')
  assert.equal((await move(job)).state, 'completed')
  console.log('NEC-16 undo after an erasure refuses before any change, twice, and leaves every other record alone passed')
}

export async function undoFinishedAfterErasure(h, owner) {
  const { api, customer, apply, erase, move, book, removals } = doors(h, owner)
  const files = await capture(SECOND), before = await book()
  const interrupt = async (at, body) => {
    await h.rejectAudit(at)
    try { assert.equal((await h.raw('/api/nectar/import.job', { cookie: owner, body })).status, 500) } finally { await h.rejectAudit() }
  }

  // An interrupted undo of records that nobody uses simply goes on.
  const plain = await apply(files)
  await interrupt('import.record.remove', { job: plain, action: 'undo' })
  assert.deepEqual([(await move(plain)).state, (await move(plain)).blockers], ['undoing', []])
  assert.equal((await api('import.job', { job: plain, action: 'resume' })).state, 'undone')
  assert.deepEqual(await book(), before)

  // One whose customer is erased meanwhile cannot take everything back any more.
  const job = await apply(files)
  await interrupt('import.record.remove', { job, action: 'undo' })
  const shadow = (await api('shadow')).find(row => row.customer_name === 'Second Freight Inc')
  const adopt = { subscription: shadow.id, cutover_start: shadow.earliestCutover, acknowledge_unreconciled: true }
  const stopped = await api('subscription.adopt', adopt, 409)
  assert.deepEqual([stopped.error, stopped.detail.job, stopped.detail.state], ['move_unfinished', job, 'undoing'])
  assert.equal(stopped.detail.next, undefined)
  assert.ok(!(await h.page('/app/import', owner)).includes('action="/app/do/subscription.adopt"'))
  const erased = await customer('Second Freight Inc')
  await erase(erased.id)
  assert.equal((await api('subscription.adopt', adopt, 404)).error, 'subscription_not_in_shadow')
  for (const action of ['resume', 'undo']) {
    const refused = await api('import.job', { job, action }, 409)
    assert.equal(refused.error, 'undo_blocked')
    assert.equal(refused.detail.next.body.action, 'finish')
  }
  const { finish, blockers } = await move(job)
  assert.ok(blockers.length)
  assert.deepEqual(finish.remove, { customer: 2, invoice: 1, meter: 1, price: 2, product: 2, subscription: 1 })
  assert.deepEqual(finish.keep.map(row => row.kind).sort(), ['price', 'price', 'product', 'product'])

  // Only what was read is done, and only by the person who moved it in.
  const reviewed = { job, action: 'finish', fingerprint: finish.fingerprint, confirm: true }
  assert.equal((await api('import.job', { ...reviewed, confirm: false }, 400)).error, 'confirmation_required', 'It cannot be reversed, so a person says yes to it')
  assert.equal((await api('import.job', { ...reviewed, fingerprint: '0'.repeat(64) }, 409)).error, 'undo_changed')
  await api('access.give', { email: 'undo-finance@example.test', name: 'Finance', role: 'finance' })
  const finance = await h.signIn('undo-finance@example.test', { requested: true })
  assert.equal((await h.api('import.job', finance, reviewed, 403)).error, 'import_job_requires_original_operator')
  const preparer = await api('credential.issue', { name: 'Synthetic preparer', scopes: ['prepare'] })
  assert.equal((await h.raw('/api/nectar/import.job', { bearer: preparer.key, body: reviewed })).status, 403)
  assert.match(await h.page('/app/import', owner), /Finish this undo/)

  // Nothing follows from a decision that could not be recorded, and an interrupted step removes nothing.
  await interrupt('import.undo.keep', reviewed)
  assert.equal((await move(job)).finish.fingerprint, finish.fingerprint)
  await interrupt('import.record.remove', reviewed)
  assert.deepEqual([(await move(job)).state, await removals(job)], ['undoing', 0])
  const ended = await h.submit('import.job', owner, { job, action: 'resume' }, '/app/import')
  assert.equal(ended.searchParams.get('error'), null)

  const after = await move(job)
  assert.deepEqual([after.state, after.kept, after.finish, await removals(job)], ['undone', 4, undefined, 9])
  assert.match(await h.page('/app/import', owner), /4 record\(s\) kept/)
  const now = await book(), known = new Set(before.catalog.prices.map(row => row.id)), kept = finish.keep.map(row => row.target)
  assert.deepEqual(now.catalog.prices.filter(row => known.has(row.id)), before.catalog.prices, 'The prices of other moves are untouched')
  const added = now.catalog.prices.filter(row => !known.has(row.id))
  assert.ok(added.length === 2 && added.every(row => kept.includes(row.id)), 'The prices in the erased customer’s records stay')
  assert.deepEqual(now.shadow.filter(row => before.shadow.some(({ id }) => id === row.id)), before.shadow)
  for (const row of before.customers) assert.deepEqual(now.customers.find(({ id }) => id === row.id), row, 'Other customers are untouched')
  for (const name of ['Freight Inc', 'Analytics LLC', 'Bend Studio']) assert.ok(!now.customers.some(row => row.name === `Second ${name}`))
  await h.assertStorageExcludes([erased.billing_email])
  const decision = JSON.parse((await api('audit')).find(row => row.action === 'import.undo.keep' && row.subject === job).detail)
  assert.deepEqual([decision.fingerprint, decision.remove, decision.keep.length], [finish.fingerprint, finish.remove, 4])

  // Repeating it changes nothing, and the old files cannot bring the erased customer back.
  assert.deepEqual(await api('import.job', { job, action: 'undo' }), { job, state: 'undone', kept: 4 })
  assert.equal((await api('import.job', reviewed, 409)).error, 'invalid_import_state')
  assert.equal(await removals(job), 9)
  assert.equal((await api('import.preview', files, 409)).error, 'erased_import_source')
  console.log('NEC-16 an undo stopped by an erasure ends as reviewed, once, through an interruption, and restores nothing erased passed')
}
