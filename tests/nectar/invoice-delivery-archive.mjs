// Public archive round trip for invoice email evidence and installation-local send authority.
import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { readArchive } from '@runeditrun/rer/modules/portability'
import { command } from './cli.mjs'
import { harness } from './harness.mjs'
import { harnessOptions, issueDeliveryInvoice } from './invoice-delivery.mjs'
import { totp } from './mfa.mjs'
import { applyPolicy } from './policy-helper.mjs'

assert.equal(process.env.NECTAR_TEST_CHECKOUT, '1', 'Use only a fresh disposable checkout')
const root = process.cwd()
for (const path of ['.dev.vars', '.wrangler/state']) {
  await access(path).then(() => { throw Error('A fresh unconfigured checkout is required') }, error => { if (error.code !== 'ENOENT') throw error })
}
await mkdir('exports', { recursive: true })
const scratch = await mkdtemp(join(root, 'exports', 'invoice-delivery-'))
const beforeFile = join(scratch, 'before.rer'), afterFile = join(scratch, 'after.rer')
const config = JSON.parse(await readFile('wrangler.jsonc', 'utf8'))
const options = {
  ...harnessOptions(),
  persistence: join(root, '.wrangler/state/v3'),
  databaseId: config.d1_databases.find(binding => binding.binding === 'DB').database_id,
  applyMigrations: false,
}
const archiveRows = async path => {
  const items = []
  for await (const record of readArchive(ReadableStream.from([await readFile(path)]))) {
    if (record.kind === 'part') items.push(...record.items)
  }
  return items.filter(item => item.kind === 'row')
}
const records = rows => rows.filter(row => row.table === 'nc_billing_notices').sort((a, b) => a.row.id.localeCompare(b.row.id))
const portableHistory = rows => rows.map(({ localAuthority, ...row }) => row)
let h
try {
  await command(root, ['export', '--output', join(scratch, 'empty.rer')])
  h = await harness(options)
  const bootstrap = async worker => {
    assert.equal((await worker.raw('/auth/bootstrap', { body: { token: worker.vars.SETUP_TOKEN, displayName: 'Nectar Owner' } })).status, 303)
    return worker.signIn(worker.vars.OWNER_EMAIL)
  }
  const owner = await bootstrap(h)
  const api = (path, body, status) => h.api(path, owner, body, status)
  await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
  await api('business.configure', { legal_name: 'Original Cedar Company', timezone: 'America/Los_Angeles', invoice_prefix: 'CD', payment_terms_days: 30 })
  await applyPolicy(h, owner, 'tax.declare', { tax_jurisdiction: 'CA', tax_mode: 'no_tax', tax_note: 'Archive test' })
  await api('tax.review', { revision: (await api('business')).revision })
  const factor = await api('mfa.totp.start', {})
  const time = Date.parse(options.localTime)
  await api('mfa.totp.confirm', { factor: factor.factor, code: totp(factor.secret, time) })
  await applyPolicy(h, owner, 'billing.notice.configure', { kind: 'invoice_issued', sender: 'nectar', revision: 0, confirm: true, archive_email: 'archive@cedar.example' })
  const customer = (await api('customer.create', { external_id: 'cedar-archive', name: 'Archive Customer', billing_email: 'billing@cedar.example' })).id
  await api('contact.add', { customer, name: 'Billing CC', email: 'copy@cedar.example', role: 'billing_cc' })
  const first = await issueDeliveryInvoice(h, owner, customer, 'First service')
  const tick = async () => assert.equal((await h.raw(`/cdn-cgi/local/scheduled?time=${time}&cron=${encodeURIComponent('* * * * *')}`)).status, 200)
  await tick()
  const oldLink = new URL(h.mails.find(mail => mail.attachments).html.match(/href="([^"]+)"/)[1])
  const path = oldLink.pathname + oldLink.search
  assert.equal((await h.raw(path)).status, 200)
  const review = await api('invoice.delivery.prepare', { invoice: first.id, recipient: 'corrected@cedar.example' })
  const pending = await issueDeliveryInvoice(h, owner, customer, 'Pending service')
  const ids = [first.id, pending.id]
  const histories = await Promise.all(ids.map(async id => (await api(`invoices/${id}`)).emailDeliveries))
  assert.deepEqual(histories.map(rows => rows.map(row => row.status)), [['accepted', 'prepared'], ['pending']])
  const settings = h.vars
  await h.close(); h = null

  await command(root, ['export', '--output', beforeFile])
  const before = await archiveRows(beforeFile)
  assert.equal(records(before).length, 3)
  assert.ok(!before.some(row => row.table === 'nc_billing_notice_authority'))
  assert.ok(records(before).every(row => !('delivery_key_hash' in row.row)))
  await command(root, ['reset', '--yes'])
  await command(root, ['import', '--input', beforeFile, '--yes'])
  await command(root, ['export', '--output', afterFile])
  assert.deepEqual(records(await archiveRows(afterFile)), records(before))

  h = await harness({ ...options, settings })
  const restored = await bootstrap(h)
  for (const [i, id] of ids.entries()) {
    const history = (await h.api(`invoices/${id}`, restored)).emailDeliveries
    assert.deepEqual(portableHistory(history), portableHistory(histories[i]))
    assert.ok(history.every(row => !row.localAuthority))
  }
  assert.equal((await h.raw(path)).status, 404)
  const approval = { notice: review.id, basis_hash: review.basis, confirm: true }
  await h.api('invoice.delivery.approve', restored, approval, 409)
  await tick()
  assert.ok(h.mails.every(mail => !mail.attachments), 'Restore does not revive queued or prepared sends')
  const refreshed = await h.api('invoice.delivery.prepare', restored, { invoice: first.id, recipient: 'corrected@cedar.example' })
  assert.equal(refreshed.id, review.id)
  assert.notEqual(refreshed.basis, review.basis)
  await h.api('invoice.delivery.approve', restored, approval, 409)
  // The provider retains its own message namespace across an installation restore.
  const providerRef = 'restored-invoice-delivery'
  h.mailResponses.push({ to: 'corrected@cedar.example', status: 200, body: { id: providerRef } })
  assert.equal((await h.api('invoice.delivery.approve', restored, { ...approval, basis_hash: refreshed.basis })).status, 'accepted')
  const delivered = (await h.api(`invoices/${first.id}`, restored)).emailDeliveries
  assert.equal(delivered[1].provider_ref, providerRef)
  assert.equal(delivered[0].provider_ref, histories[0][0].provider_ref)
  assert.equal(h.mails.filter(mail => mail.attachments).length, 1)
  console.log('INV-002 archive restores exact delivery rows and history. Queued sends, approvals and links stay inactive until a new resend review is approved.')
} finally {
  await h?.close()
  await rm(scratch, { recursive: true, force: true })
}
