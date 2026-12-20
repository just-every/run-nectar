// Verify the actual installation archive through rer's public commands.
import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { readArchive } from '@runeditrun/rer/modules/portability'
import { command } from './cli.mjs'
import { runIsolated } from './isolated.mjs'
import { cadenceOptions, callback, issued, rule } from './cadences.mjs'
import { harness } from './harness.mjs'

assert.equal(process.env.NECTAR_TEST_CHECKOUT, '1', 'Use a disposable unconfigured checkout')
for (const path of ['.dev.vars', '.wrangler/state']) {
  await access(path).then(
    () => { throw new Error('A fresh unconfigured checkout is required') },
    error => { if (error.code !== 'ENOENT') throw error },
  )
}

const root = process.cwd()
await mkdir('exports', { recursive: true })
const scratch = await mkdtemp(join(root, 'exports', 'cadences-'))
const config = JSON.parse(await readFile('wrangler.jsonc', 'utf8'))
const options = {
  ...cadenceOptions(join(root, '.wrangler/state/v3')),
  databaseId: config.d1_databases.find(binding => binding.binding === 'DB').database_id,
  applyMigrations: false, localTime: '2026-09-28T07:00:00Z',
}
async function snapshot(name) {
  const path = join(scratch, name + '.rer')
  await command(root, ['export', '--output', path])
  const events = [], tasks = []
  for await (const part of readArchive(ReadableStream.from([await readFile(path)]))) {
    if (part.kind !== 'part') continue
    for (const item of part.items) {
      if (item.kind !== 'row') continue
      if (item.table === 'nc_cadence_mail_events') events.push(item.row)
      if (item.table === 'nc_tasks') tasks.push(item.row)
    }
  }
  return { events, tasks }
}

let invoice, delivery, restored
try {
  await snapshot('empty')
  await runIsolated('cadences', 'seed', async () => ({
    harnessOptions: () => options,
    async seed(h, owner) {
      const api = (path, body) => h.api(path, owner, body)
      await h.advanceClock('2026-09-01T19:00:00Z')
      const { request } = await api('cadence.policy.prepare', { enabled: true, require_human: false, rules: [rule] })
      await api('cadence.policy.decide', { request, decision: 'approved', confirm_single: true })
      invoice = await issued(h, owner, 'archive')
      await api('cadence.enroll', { invoice: invoice.id, segment: rule.segment, transfer_terms: 'Transfer in 30 days.' })
      await h.advanceClock(options.localTime)
      await api('cadence.run', {})
      delivery = (await api('cadences')).deliveries[0]
      assert.equal(delivery.status, 'accepted')
      for (const type of ['email.delivered', 'email.bounced']) assert.equal(await callback(h, type, delivery, options.localTime), 204)
    },
  }))
  const before = await snapshot('before')
  assert.equal(before.events.length, 2)
  assert.equal(before.tasks.length, 1)
  assert.equal(before.tasks[0].status, 'open')
  assert.equal(before.events.find(e => e.event === 'email.bounced').task_id, before.tasks[0].id)
  await command(root, ['reset', '--yes'])
  await command(root, ['import', '--input', join(scratch, 'before.rer'), '--yes'])
  assert.deepEqual(await snapshot('restored'), before)

  restored = await harness(options)
  assert.equal((await restored.raw('/auth/bootstrap', { body: { token: restored.vars.SETUP_TOKEN, displayName: 'Owner' } })).status, 303)
  const owner = await restored.signIn(restored.vars.OWNER_EMAIL)
  const api = (path, body) => restored.api(path, owner, body)
  const erase = await api('erasure.request', { customer: invoice.customer })
  const mail = restored.mails.find(m => [m.to].flat().includes(invoice.email))
  const path = mail.text.match(/\/erase\/[a-f0-9]{64}/)[0]
  assert.equal((await restored.raw(path, { form: new URLSearchParams({ confirm: 'yes' }) })).status, 200)
  await api('erasure.approve', { request: erase.id, confirm: true })
  for (const type of ['email.delivered', 'email.bounced']) assert.equal(await callback(restored, type, delivery, options.localTime), 204)
  const report = await api('cadences')
  const row = report.deliveries[0]
  assert.deepEqual([row.status, row.recipient, row.provider_ref, row.bounce_task_id], ['superseded', '', null, null])
  assert.equal(report.policy.rules[0].segment, rule.segment)
  assert.ok(row.claimed_at, 'Erasing the envelope does not undo an earlier send')
  await restored.close()
  restored = null
  const after = await snapshot('erased')
  assert.deepEqual(after.events, [])
  assert.deepEqual(after.tasks.map(t => [t.id, t.title, t.status]), [[before.tasks[0].id, '', 'done']])
} finally {
  await restored?.close()
  await rm(scratch, { recursive: true, force: true })
}
