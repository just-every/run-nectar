// GOV-005 / AR-001. Run in a fresh built disposable checkout with NECTAR_TEST_CHECKOUT=1.
import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { readArchive } from '@runeditrun/rer/modules/portability'
import { command } from './cli.mjs'
import { harness, file } from './harness.mjs'
import { issued } from './cadences.mjs'
import { applyPolicy } from './policy-helper.mjs'

assert.equal(process.env.NECTAR_TEST_CHECKOUT, '1', 'Use only a fresh disposable checkout')
const root = process.cwd()
for (const path of ['.dev.vars', '.wrangler/state']) {
  await access(path).then(() => { throw Error('A fresh unconfigured checkout is required') }, error => { if (error.code !== 'ENOENT') throw error })
}
await mkdir('exports', { recursive: true })
const scratch = await mkdtemp(join(root, 'exports', 'cadence-erasure-'))
const beforeFile = join(scratch, 'before.rer'), afterFile = join(scratch, 'after.rer')
const config = JSON.parse(await readFile('wrangler.jsonc', 'utf8'))
const options = {
  localTime: '2026-09-28T19:00:00Z',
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
let h
try {
  await command(root, ['export', '--output', join(scratch, 'empty.rer')])
  h = await harness(options)
  const bootstrap = async worker => {
    assert.equal((await worker.raw('/auth/bootstrap', { body: { token: worker.vars.SETUP_TOKEN, displayName: 'Nectar Owner' } })).status, 303)
    return worker.signIn(worker.vars.OWNER_EMAIL)
  }
  let owner = await bootstrap(h)
  const api = (path, body, status) => h.api(path, owner, body, status)
  await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
  await api('business.configure', { legal_name: 'Original Cedar Company', timezone: 'America/Los_Angeles', invoice_prefix: 'CD', payment_terms_days: 30 })
  await applyPolicy(h, owner, 'tax.declare', { tax_jurisdiction: 'CA', tax_mode: 'no_tax', tax_note: 'Archive test' })
  await api('tax.review', { revision: (await api('business')).revision })
  const segment = 'transfer-net30'
  const rules = [{ segment, minimum_cents: 1000, subject: 'Transfer {invoice}', body: 'Please transfer {balance}.' }]
  const { request } = await api('cadence.policy.prepare', { enabled: true, require_human: true, rules })
  await api('cadence.policy.decide', { request, decision: 'approved', confirm_single: true })
  const target = await issued(h, owner, 'withdrawn'), peer = await issued(h, owner, 'retained')
  const second = await issued(h, owner, 'approved', ['60.00', '15.00'], peer)
  for (const invoice of [target, peer, second]) {
    await api('cadence.enroll', { invoice: invoice.id, segment, transfer_terms: 'Transfer terms for ' + invoice.email })
  }
  await api('cadence.run', {})
  const delivery = (report, invoice) => report.deliveries.find(row => row.invoice_id === invoice.id)
  const approve = ({ id, recipient, subject, body }, status) => api('cadence.approve', { delivery: id, recipient, subject, body }, status)
  await approve(delivery(await api('cadences'), second), 200)
  const before = await api('cadences')
  const approved = delivery(before, second)
  assert.deepEqual([approved.status, approved.approval_mode], ['pending', 'human'])
  const pending = delivery(before, peer)
  assert.equal(pending.status, 'awaiting_approval')
  const erasure = await api('erasure.request', { customer: target.customer })
  await api('erasure.verify', { request: erasure.id, reason: 'Independently verified signed request', evidence: file('proof.txt', 'Synthetic owner verification', 'text/plain') })
  await api('erasure.approve', { request: erasure.id, confirm: true })
  const live = await api('cadences')
  await h.close()
  h = null
  await command(root, ['export', '--output', beforeFile])
  const rows = await archiveRows(beforeFile)
  assert.ok(!JSON.stringify(rows).includes(target.email))
  await command(root, ['reset', '--yes'])
  await command(root, ['import', '--input', beforeFile, '--yes'])
  await command(root, ['export', '--output', afterFile])
  const evidence = items => items
    .filter(({ table, row }) => table.startsWith('nc_cadence_') || table === 'nc_erasure_financial' ||
      (table === 'nc_audit' && row.action.startsWith('cadence.')))
    .map(({ table, row }) => ({ table, row }))
  assert.deepEqual(evidence(await archiveRows(afterFile)), evidence(rows))

  h = await harness(options)
  owner = await bootstrap(h)
  const restored = await api('cadences')
  await h.restart()
  const restarted = await api('cadences')
  const retained = rows.find(item => item.table === 'nc_erasure_financial' && item.row.record_id === target.id).row
  assert.deepEqual([retained.kind, retained.amount_cents, retained.tax_cents, retained.document_date, retained.retain_until],
    ['invoice', 15000, 0, '2026-09-01', '2033-09-01'])
  const audit = rows.filter(item => item.table === 'nc_audit').map(item => item.row)
  assert.equal(JSON.parse(audit.find(row => row.action === 'cadence.enroll' && row.subject === peer.id).detail).segment, segment)
  assert.equal(audit.find(row => row.action === 'cadence.enroll' && row.subject === target.id).detail, '{}')
  for (const report of [live, restored, restarted]) {
    assert.deepEqual(report.policy, before.policy)
    assert.deepEqual(report.requests[0].payload, before.requests[0].payload)
    assert.deepEqual(report.invoices.find(row => row.id === peer.id), before.invoices.find(row => row.id === peer.id))
    assert.deepEqual(delivery(report, peer), pending)
    assert.deepEqual(delivery(report, second), approved)
    const erased = delivery(report, target)
    assert.deepEqual([erased.status, erased.recipient, erased.subject, erased.body, erased.basis_json, erased.basis_key], ['superseded', '', '', '', '{}', ''])
    const enrollment = report.invoices.find(row => row.id === target.id)
    assert.deepEqual([enrollment.segment, enrollment.transfer_terms], ['', ''])
    for (const invoice of [target, peer, second]) assert.equal(report.invoices.find(row => row.id === invoice.id).balanceCents, invoice.total_cents)
  }
  await approve(delivery(before, target), 409)
  // The prior human approval still authorizes only the exact frozen reminder.
  await api('cadence.run', {})
  const sent = await api('cadences')
  assert.equal(delivery(sent, second).status, 'accepted')
  assert.deepEqual(delivery(sent, peer), pending)
  assert.equal(h.mails.filter(mail => [mail.to].flat().includes(peer.email)).length, 1)
  assert.equal(h.mails.filter(mail => [mail.to].flat().includes(target.email)).length, 0)
  await approve(pending, 200)
  assert.equal(delivery(await api('cadences'), peer).status, 'pending')
} finally {
  await h?.close()
  await rm(scratch, { recursive: true, force: true })
}
