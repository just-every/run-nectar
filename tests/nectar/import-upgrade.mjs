// Supply dist/server built at the combined 0.1.48 revision (c99a01e).
// Only migrations touch D1 directly. All business data comes through the local Worker.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { coreMigrations, file, harness } from './harness.mjs'
import { applyPolicy } from './policy-helper.mjs'
import { capture, doors } from './undo-after-erasure.mjs'

assert.ok(process.argv[2], 'Supply the combined 0.1.48 dist/server directory')
const previous = resolve(process.argv[2])
const migrations = await coreMigrations()
const cut = migrations.findIndex(m => m.name === '0200_report_parts.sql') + 1
assert.ok(cut && migrations.slice(cut).some(m => m.name === '0202_finish_stopped_undo.sql'))
const confirm = (job, review) => ({ job, action: 'finish', fingerprint: review.fingerprint, confirm: true })
const cases = { strict: strictRollback, undo: stoppedUndo, rollback: newRollback, partial: partialUndo, completed: completedMove }
const selection = process.argv.slice(3)
for (const name of selection.length ? selection : Object.keys(cases)) {
  assert.ok(Object.hasOwn(cases, name))
  const persistence = await mkdtemp(join(tmpdir(), 'nectar-import-'))
  let h
  try {
    h = await harness({ persistence, serverDirectory: previous, applyMigrations: migrations.slice(0, cut),
      localTime: '2026-10-22T12:00:00Z', settings: { MAIL_PROVIDER: 'none', MAIL_API_KEY: undefined, MAIL_FROM: undefined } })
    const claim = await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Synthetic owner' } })
    assert.equal(claim.status, 303)
    const owner = claim.headers.getSetCookie().map(line => line.split(';')[0]).join('; ')
    const api = (path, body, status) => h.api(path, owner, body, status)
    await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
    await api('business.configure', { legal_name: 'Synthetic billing', timezone: 'UTC', invoice_prefix: 'SY', payment_terms_days: 30 })
    await applyPolicy(h, owner, 'tax.declare', { tax_jurisdiction: 'CA', tax_mode: 'no_tax', tax_note: 'Synthetic review' })
    await api('tax.review', { revision: (await api('business')).revision })
    const upgrade = async () => {
      for (const { statements } of migrations.slice(cut)) await h.database.batch(statements.map(sql => h.database.prepare(sql)))
      await h.restart(undefined, 'dist/server')
    }
    const journal = async id => (await api('imports')).find(row => row.id === id)
    const note = customer => api('note.add', { kind: 'customer', record: customer.id, body: 'Keep this account for review.' })
    const held = async job => {
      const result = await api('revenue.close', { period: '2025-01' }, 409)
      assert.deepEqual([result.error, result.detail.job], ['import_unfinished', job])
    }
    await cases[name]({ h, owner, api, upgrade, journal, note, held })
    assert.equal(h.mails.length, 0)
    console.log('Combined 0.1.48 import upgrade passed:', name)
  } finally {
    await h?.close()
    await rm(persistence, { recursive: true, force: true })
  }
}

async function startAccounts(api, size) {
  const csv = { recurly_accounts: file('accounts.csv', [
    'account_code,account_email,account_company_name,account_first_name,account_last_name',
    ...Array.from({ length: size }, (_, i) => `back-${i},back-${i}@example.test,Synthetic rollback ${i},,`),
  ].join('\n'), 'text/csv') }
  const { job, state } = await api('import.apply', { ...csv, fingerprint: (await api('import.preview', csv)).fingerprint })
  assert.equal(state, 'applying')
  return job
}

async function partialRollback(api, size, requests) {
  const job = await startAccounts(api, size)
  for (let i = 1; i < requests; i++) assert.equal((await api('import.job', { job, action: 'resume' })).state, 'applying')
  const applied = await api('customers')
  assert.equal((await api('import.job', { job, action: 'rollback' })).state, 'rolling_back')
  const left = await api('customers')
  assert.ok(left.length > 2 && left.length < applied.length && applied.length < size)
  return { job, applied, left }
}

// In its own installation because this job must continue to hold month close.
async function strictRollback({ h, owner, api, upgrade, journal, note, held }) {
  const { job, left } = await partialRollback(api, 1300, 4)
  await note(left[0])
  await held(job)
  const before = await api('audit')
  await upgrade()
  const move = await journal(job)
  assert.equal(move.state, 'rolling_back')
  assert.deepEqual(move.blockers.map(row => row.target), [left[0].id])
  assert.equal(move.finish, undefined)
  const page = await h.page('/app/import', owner)
  assert.match(page, /earlier strict rollback has no Finish option/)
  assert.ok(page.includes(job))
  assert.doesNotMatch(page, /Finish this rollback|Continue this move|Roll back this move/)
  const refusal = await api('import.job', { job, action: 'resume' }, 409)
  assert.deepEqual([refusal.error, refusal.detail.job, refusal.detail.next], ['undo_blocked', job, undefined])
  assert.match(refusal.next, /Preserve the database, journal and job ID/)
  const attempt = { job, action: 'finish', fingerprint: '0'.repeat(64), confirm: true }
  assert.equal((await api('import.job', attempt, 409)).error, 'invalid_import_state')
  await h.restart()
  await held(job)
  assert.deepEqual(await journal(job), move)
  assert.deepEqual(await api('customers'), left)
  assert.deepEqual(await api('audit'), before)
}

async function closeOnce(api) {
  const period = '2025-01'
  assert.equal((await api('revenue.close', { period })).period, period)
  assert.equal((await api('revenue.close', { period }, 409)).error, 'period_already_closed')
}

async function newRollback({ h, owner, api, upgrade, journal, note, held }) {
  await upgrade()
  const { job, applied, left } = await partialRollback(api, 700, 2)
  const [first, second] = left
  // Collect each batch while it is in the public audit window of 500 events.
  const removed = new Map()
  const observe = async () => {
    const events = await api('audit')
    for (const row of events) if (row.action === 'import.record.remove') removed.set(row.seq, row.subject)
    assert.equal(new Set(removed.values()).size, removed.size, 'no customer is removed twice')
    return events.filter(row => row.action === 'import.rollback.keep' && row.subject === job)
  }
  assert.deepEqual(await observe(), [])
  assert.equal(removed.size, applied.length - left.length)
  await held(job)
  await note(first)
  const initial = (await journal(job)).finish
  assert.deepEqual(initial.keep.map(row => row.target), [first.id])
  await note(second)
  await h.restart()
  assert.equal((await api('import.job', confirm(job, initial), 409)).error, 'undo_changed')
  assert.equal((await api('import.job', { job, action: 'resume' }, 409)).error, 'undo_blocked')
  const review = (await journal(job)).finish
  const stays = [first.id, second.id].sort()
  assert.deepEqual(review.keep.map(row => row.target).sort(), stays)
  assert.deepEqual(review.remove, { customer: left.length - 2 })
  assert.match(await h.page('/app/import', owner), /Finish this rollback/)
  const body = confirm(job, review)
  assert.equal((await api('import.job', { ...body, confirm: false }, 400)).error, 'confirmation_required')
  assert.deepEqual(await observe(), [])
  assert.deepEqual(await api('customers'), left)
  const accepted = await h.submit('import.job', owner, body, '/app/import')
  assert.equal(accepted.searchParams.get('error'), null)
  assert.equal((await journal(job)).state, 'rolling_back')
  const decisions = await observe()
  assert.deepEqual(decisions.map(row => JSON.parse(row.detail).fingerprint), [review.fingerprint])
  await h.restart()
  await held(job)
  assert.equal((await api('import.job', body, 409)).error, 'undo_changed')
  const done = { job, state: 'rolled_back', kept: 2 }
  assert.deepEqual(await api('import.job', { job, action: 'resume' }), done)
  await h.restart()
  assert.deepEqual(await api('import.job', { job, action: 'rollback' }), done)
  assert.equal((await api('import.job', body, 409)).error, 'invalid_import_state')
  assert.deepEqual(await observe(), decisions)
  assert.deepEqual([...removed.values()].sort(), applied.map(row => row.id).filter(id => !stays.includes(id)).sort())
  assert.deepEqual(await api('customers'), [first, second])
  for (const id of stays) assert.equal((await api(`notes/customer/${id}`)).length, 1)
  await closeOnce(api)
}

// The combined Worker splits at 450,000 bytes. Exercise both the frozen source
// lists and their CSV through the signed-in report doors, with mail disabled.
async function freezeUsage(h, owner, api) {
  const external_id = 'busy-service'
  const customer = (await api('customer.create', { external_id, name: 'Metered service', billing_email: 'meter@example.test' })).id
  const meter = await api('meter.create', { code: 'samples', name: 'Meter readings', unit_label: 'samples' })
  const product = (await api('product.create', { code: 'metered', name: 'Service' })).id
  const price = (await api('price.create', { product, kind: 'unit', unit_amount: '0.01', taxable: false, meter: meter.id })).id
  await api('subscription.create', { customer, start_date: '2026-09-01', price: [price] })
  const event = i => ({ event_id: `busy-service-event-${i}`, meter: meter.code, customer: external_id, quantity: '1', occurred_at: '2026-09-01T12:00:00Z' })
  for (let i = 0; i < 1500; i += 300) await api('usage.submit', { events: Array.from({ length: 300 }, (_, n) => event(i + n)) })
  await api('report.schedule', { enabled: true, day: 1 })
  const tick = () => h.raw(`/cdn-cgi/local/scheduled?time=${Date.parse('2026-10-22T14:00:00Z')}&cron=${encodeURIComponent('0 14 * * *')}`)
  assert.equal((await tick()).status, 200)
  const { deliveries } = await api('report-schedule')
  assert.deepEqual(deliveries.map(row => [row.period, row.status]), [['2026-09', 'suppressed']])
  const path = `report-deliveries/${deliveries[0].id}`
  const frozen = await api(path)
  assert.ok(Buffer.byteLength(JSON.stringify(frozen.sourceEvidence)) > 450_000, 'the evidence alone requires split storage')
  assert.equal(frozen.reports.find(row => row.metric === 'unbilled').totalCents, 1500)
  await api('usage.submit', { events: [event(1500)] })
  assert.equal((await api('reports/unbilled?period=2026-09')).totalCents, 1501)
  return async () => {
    assert.equal((await tick()).status, 200)
    assert.deepEqual((await api('report-schedule')).deliveries, deliveries)
    assert.deepEqual(await api(path), frozen)
    const download = await h.raw(`/app/${path}.csv`, { cookie: owner })
    assert.equal(download.status, 200)
    assert.equal(await download.text(), frozen.csv)
  }
}

async function stoppedUndo({ h, owner, api, upgrade, journal, note, held }) {
  const checkReport = await freezeUsage(h, owner, api)
  const { apply, erase, customer } = doors(h, owner)
  const files = await capture()
  const job = await apply(files)
  const erased = await customer('Atlas Freight Inc')
  await erase(erased.id)
  const receipts = await api('erasures')
  assert.equal(receipts[0].status, 'complete')
  // Reproduce the .48 failure through the actual old Worker. Its preflight
  // missed the prices still referenced by the anonymous financial records.
  assert.equal((await h.raw('/api/nectar/import.job', { cookie: owner, body: { job, action: 'undo' } })).status, 500)
  assert.equal((await journal(job)).state, 'undoing')
  await held(job)
  await upgrade()
  const cutover = await api('shadow/check', undefined, 409)
  assert.deepEqual([cutover.error, cutover.detail.job, cutover.detail.state], ['move_unfinished', job, 'undoing'])
  assert.equal(cutover.detail.next, undefined, 'cutover must not instruct an automatic resume of the stopped undo')
  const initial = (await journal(job)).finish
  assert.deepEqual(initial.keep.map(row => row.kind).sort(), ['price', 'price', 'product', 'product'])
  const kept = await customer('Harbor Analytics LLC')
  await note(kept)
  const before = await api('customers')
  assert.equal((await api('import.job', confirm(job, initial), 409)).error, 'undo_changed')
  const { finish } = await journal(job)
  assert.ok(finish.keep.some(row => row.target === kept.id))
  const page = await h.page('/app/import', owner)
  assert.match(page, /Finish this undo/)
  assert.doesNotMatch(page, /Continue this move|Finish this rollback/)
  const body = confirm(job, finish)
  assert.equal((await api('import.job', { ...body, confirm: false }, 400)).error, 'confirmation_required')
  assert.deepEqual(await api('customers'), before)
  await h.restart()
  await held(job)
  assert.deepEqual((await journal(job)).finish, finish)
  const done = { job, state: 'undone', kept: finish.keep.length }
  assert.deepEqual(await api('import.job', body), done)
  await h.restart()
  const actions = async () => (await api('audit')).filter(row => ['import.record.remove', 'import.undo.keep'].includes(row.action))
  const events = await actions()
  assert.equal(events.filter(row => row.action === 'import.undo.keep').length, 1)
  assert.equal(events.length - 1, Object.values(finish.remove).reduce((sum, count) => sum + count, 0))
  assert.deepEqual(await api('import.job', { job, action: 'undo' }), done)
  assert.equal((await api('import.job', body, 409)).error, 'invalid_import_state')
  assert.deepEqual(await actions(), events)
  assert.equal((await api(`notes/customer/${kept.id}`)).length, 1)
  assert.deepEqual(await api('erasures'), receipts)
  assert.ok(!(await api('customers')).some(row => row.billing_email === erased.billing_email))
  assert.equal((await api('import.preview', files, 409)).error, 'erased_import_source')
  await closeOnce(api)
  await checkReport()
}

// A strict undo can be converted even after real batches were removed by .48.
// Account for those batches separately from the remaining removals.
async function partialUndo({ h, api, upgrade, journal, note, held }) {
  const job = await startAccounts(api, 1020)
  const resume = () => api('import.job', { job, action: 'resume' })
  for (let n = 0; n < 6 && (await journal(job)).state === 'applying'; n++) await resume()
  assert.equal((await journal(job)).state, 'completed')
  assert.equal((await api('customers')).length, 1020)
  assert.equal((await api('import.job', { job, action: 'undo' })).state, 'undoing')
  const left = await api('customers')
  assert.ok(left.length > 1 && left.length < 500)
  const before = (await api('audit'))[0].seq
  await note(left[0])
  await upgrade()
  await held(job)
  const { finish } = await journal(job)
  assert.deepEqual(finish.keep.map(row => row.target), [left[0].id])
  assert.deepEqual(finish.remove, { customer: left.length - 1 })
  let result = await api('import.job', confirm(job, finish))
  await h.restart()
  for (let n = 0; n < 4 && result.state === 'undoing'; n++) result = await resume()
  const done = { job, state: 'undone', kept: 1 }
  assert.deepEqual(result, done)
  assert.deepEqual(await api('import.job', { job, action: 'undo' }), done)
  assert.deepEqual(await api('customers'), [left[0]])
  const audit = await api('audit')
  assert.ok(audit.some(row => row.seq === before), 'every new effect is in the audit window')
  const records = audit.filter(row => row.seq > before && row.action.startsWith('import.record.'))
  assert.ok(records.every(row => row.action === 'import.record.remove'))
  assert.deepEqual(records.map(row => row.subject).sort(), left.slice(1).map(row => row.id).sort())
  await closeOnce(api)
}

// The same .48 erasure discovered before undo starts must leave the entire move intact.
async function completedMove({ h, owner, api, upgrade, journal }) {
  const { apply, erase, customer, book } = doors(h, owner)
  const job = await apply(await capture())
  await erase((await customer('Atlas Freight Inc')).id)
  const before = await book()
  await upgrade()
  const move = await journal(job)
  assert.equal(move.state, 'completed')
  assert.equal(move.finish, undefined)
  assert.deepEqual(move.blockers.map(row => [row.kind, row.cause]), [['price', 'erasure'], ['price', 'erasure']])
  for (let attempt = 0; attempt < 2; attempt++) {
    const refused = await api('import.job', { job, action: 'undo' }, 409)
    assert.equal(refused.error, 'undo_blocked')
    assert.deepEqual(refused.detail.blockers, move.blockers)
    assert.equal(refused.detail.finish, undefined)
  }
  assert.deepEqual(await journal(job), move)
  // This move never ran a shadow bill. The new comparison flag must say so
  // for both the retained anonymous subscription and the active one.
  assert.deepEqual(await book(), { ...before, shadow: before.shadow.map(row => ({ ...row, compared: false })) })
  assert.ok(!(await api('audit')).some(row => row.action === 'import.record.remove'))
  assert.doesNotMatch(await h.page('/app/import', owner), /Finish this undo/)
}
