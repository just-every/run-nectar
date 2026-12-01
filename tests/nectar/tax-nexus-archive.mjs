// Prove that the public RER archive keeps nexus evidence and send history.
import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { readArchive } from '@runeditrun/rer/modules/portability'
import { command } from './cli.mjs'
import { harness } from './harness.mjs'
import { taxNexusFlow, harnessOptions } from './tax-nexus.mjs'

assert.equal(process.env.NECTAR_TEST_CHECKOUT, '1', 'Use only a fresh disposable checkout')
const root = process.cwd()
for (const name of ['.dev.vars', '.wrangler/state']) {
  await access(join(root, name)).then(() => { throw new Error('A fresh unconfigured checkout is required') }, error => {
    if (error.code !== 'ENOENT') throw error
  })
}
await mkdir('exports', { recursive: true })
const scratch = await mkdtemp(join(root, 'exports', 'nexus-archive-'))

async function portableRows(path, tables) {
  const bytes = await readFile(path)
  const stream = new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close() } })
  const rows = []
  for await (const record of readArchive(stream)) {
    if (record.kind !== 'part') continue
    rows.push(...record.items.filter(item => item.kind === 'row' && tables.has(item.table)).map(({ table, row }) => ({ table, row })))
  }
  return rows
}

async function signInOwner(h) {
  assert.equal((await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Nectar Owner' } })).status, 303)
  const owner = await h.signIn(h.vars.OWNER_EMAIL)
  assert.equal((await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })).status, 303)
  return owner
}

let h
try {
  await command(root, ['export', '--output', join(scratch, 'empty.rer')])
  const { d1_databases: databases } = JSON.parse(await readFile('wrangler.jsonc', 'utf8'))
  const databaseId = databases.find(binding => binding.binding === 'DB').database_id
  const options = { ...harnessOptions(), persistence: join(root, '.wrangler/state/v3'), databaseId, applyMigrations: false }
  h = await harness(options)
  const owner = await signInOwner(h)
  await h.api('business.configure', owner, { legal_name: 'Synthetic Nexus Software', timezone: 'America/Los_Angeles', invoice_prefix: 'NX', payment_terms_days: 30 })
  const proof = await taxNexusFlow(h, owner)
  const settings = { ...h.vars }
  await h.close()
  h = null

  const original = join(scratch, 'original.rer')
  const restored = join(scratch, 'restored.rer')
  await command(root, ['export', '--output', original])
  const tables = new Set(['nc_customers', 'nc_invoices', 'nc_tax_nexus_rules', 'nc_tax_nexus_alerts'])
  const before = await portableRows(original, tables)
  assert.equal(before.find(({ table, row }) => table === 'nc_customers' && row.id === proof.customer).row.tax_destination_state, 'CO')
  assert.equal(before.find(({ table, row }) => table === 'nc_invoices' && row.id === proof.invoice).row.tax_destination_state, 'CO')
  assert.ok(before.some(({ table, row }) => table === 'nc_tax_nexus_rules' && row.billing_entity_id))
  assert.ok(before.some(({ table, row }) => table === 'nc_tax_nexus_alerts' && row.delivery_status === 'accepted'))
  await command(root, ['reset', '--yes'])
  await command(root, ['import', '--input', original, '--yes'])
  await command(root, ['export', '--output', restored])
  assert.deepEqual(await portableRows(restored, tables), before)

  h = await harness({ ...options, settings })
  const restoredOwner = await signInOwner(h)
  assert.deepEqual(await h.api('reports/tax-nexus', restoredOwner), proof.report)
  assert.equal((await h.raw(`/cdn-cgi/local/scheduled?time=${Date.now()}&cron=${encodeURIComponent('* * * * *')}`)).status, 200)
  assert.deepEqual(h.mails.filter(mail => /economic nexus reached/.test(mail.subject)).map(mail => mail.subject), [
    'WA economic nexus reached 80%', 'WA economic nexus reached 100%',
  ])
  console.log('TAX-004 real archive: exact customer, invoice, rule and warning evidence restored; accepted warnings stayed sent')
} finally {
  await h?.close()
  await rm(scratch, { recursive: true, force: true })
}
