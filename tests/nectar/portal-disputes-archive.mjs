// Verify the actual installation archive through rer's public commands.
import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { readArchive } from '@runeditrun/rer/modules/portability'
import { command } from './cli.mjs'
import { runIsolated } from './isolated.mjs'
import { portalDisputesFlow } from './portal-disputes.mjs'

assert.equal(process.env.NECTAR_TEST_CHECKOUT, '1', 'Use a disposable unconfigured checkout')
for (const path of ['.dev.vars', '.wrangler/state']) {
  await access(path).then(
    () => { throw new Error('A fresh unconfigured checkout is required') },
    error => { if (error.code !== 'ENOENT') throw error },
  )
}

const root = process.cwd()
await mkdir('exports', { recursive: true })
const scratch = await mkdtemp(join(root, 'exports', 'dispute-archive-'))
const tables = ['nc_portal_invoice_disputes', 'nc_cadence_disputes', 'nc_notes', 'nc_note_mentions', 'nc_notification_preferences', 'nc_notifications']
const path = name => join(scratch, `${name}.rer`)

async function rows(name) {
  const bytes = await readFile(path(name))
  const archive = new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close() } })
  const result = []
  for await (const part of readArchive(archive)) {
    if (part.kind === 'part') {
      result.push(...part.items.filter(item => item.kind === 'row' && tables.includes(item.table)).map(({ table, row }) => ({ table, row })))
    }
  }
  return result
}

try {
  await command(root, ['export', '--output', path('empty')])
  const config = JSON.parse(await readFile('wrangler.jsonc', 'utf8'))
  const databaseId = config.d1_databases.find(binding => binding.binding === 'DB').database_id
  await runIsolated('portal-disputes', 'portalDisputesFlow', async () => ({
    harnessOptions: () => ({ persistence: join(root, '.wrangler/state/v3'), databaseId, applyMigrations: false }),
    portalDisputesFlow,
  }))
  await command(root, ['export', '--output', path('before')])
  const before = await rows('before')
  for (const table of tables) assert.ok(before.some(item => item.table === table), `The archive includes ${table}`)
  await command(root, ['reset', '--yes'])
  await command(root, ['import', '--input', path('before'), '--yes'])
  await command(root, ['export', '--output', path('restored')])
  assert.deepEqual(await rows('restored'), before, 'The importer preserves every field on dispute-related rows')
  console.log('Dispute archive round trip passed')
} finally {
  await rm(scratch, { recursive: true, force: true })
}
