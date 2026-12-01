import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { file } from './harness.mjs'
import { runIsolated } from './isolated.mjs'

const fixture = await readFile(new URL('../fixtures/recurly/accounts.csv', import.meta.url), 'utf8')
const asExport = csv => '\uFEFF' + csv.replaceAll('\n', '\r\n')
const upload = (csv = fixture) => ({ recurly_accounts: file('accounts-2025-12-01.csv', asExport(csv), 'text/csv') })
const multipart = () => {
  const form = new FormData()
  form.set('recurly_accounts', new File([asExport(fixture)], 'accounts-2025-12-01.csv', { type: 'text/csv' }))
  return form
}

export async function recurlyAccountsFlow(h, owner) {
  const customers = () => h.api('customers', owner)
  const customerRecord = id => h.api(`customers/${id}`, owner)
  const peer = await h.api('customer.create', owner, {
    external_id: 'AC-PEER', name: 'Existing Acorn Company', billing_email: 'ap@acorn.example', address: '9 Peer Avenue',
  })
  const collision = await h.api('customer.create', owner, {
    external_id: 'recurly:AC-014', name: 'Other Ember Company', billing_email: 'ap@other-ember.example',
  })
  const peerBefore = await customerRecord(peer.id), collisionBefore = await customerRecord(collision.id)
  const before = await customers()
  assert.match(await h.page('/app/import', owner), /Preview Recurly accounts/)

  await h.api('access.give', owner, { email: 'accountant@example.test', name: 'Accountant', role: 'accountant' })
  const accountant = await h.signIn('accountant@example.test', { requested: true })
  await h.api('import.preview', undefined, upload(), 401)
  await h.api('import.preview', accountant, upload(), 403)
  await h.api('import.apply', accountant, { ...upload(), fingerprint: '0'.repeat(64) }, 403)
  const deniedForm = await h.raw('/app/import/preview', { cookie: accountant, form: multipart() })
  assert.equal(deniedForm.status, 403)
  assert.equal((await h.api('import.preview', owner, upload('account_code,billing_address1\nAC-001,12 Market St'), 400)).error, 'recurly_accounts_missing_columns')
  assert.deepEqual((await h.api('import.preview', owner, upload(fixture + '"unfinished'), 422)).detail, { row: 20, reason: 'invalid_csv' })

  const preview = await h.api('import.preview', owner, upload())
  assert.deepEqual({ rows: preview.rows, new: preview.newCustomers, existing: preview.existingCustomers, rejected: preview.rejected, duplicates: preview.duplicates },
    { rows: 18, new: 10, existing: 0, rejected: 7, duplicates: 1 })
  assert.deepEqual(preview.diagnostics.filter(item => item.severity === 'error').map(item => item.location.row), [10, 11, 12, 13, 14, 15, 16])
  assert.match(preview.diagnostics.find(item => item.location.row === 10).message, /closure date/)
  assert.match(preview.diagnostics.find(item => item.location.row === 14).message, /conflicting values/)
  assert.match(preview.diagnostics.find(item => item.location.row === 16).message, /already in use/)
  assert.ok(preview.diagnostics.some(item => item.location.row === 5 && item.code === 'NO_BILLING_EMAIL'))
  assert.ok(preview.diagnostics.some(item => item.location.row === 19 && item.code === 'DUPLICATE_ACCOUNT'))
  assert.deepEqual(await customers(), before, 'preview leaves native records untouched')
  assert.deepEqual(await h.api('imports', owner), [], 'preview creates no import job')

  const changed = upload(fixture.replace('Orchard Analytics LLC', 'Different Orchard LLC'))
  assert.equal((await h.api('import.apply', owner, { ...changed, fingerprint: preview.fingerprint }, 409)).error, 'reviewed_fingerprint_changed')
  const formPreview = await h.raw('/app/import/preview', { cookie: owner, form: multipart() })
  assert.equal(formPreview.status, 200)
  const html = await formPreview.text()
  assert.match(html, /Recurly accounts preview/)
  assert.match(html, /Apply this exact move/)
  assert.equal(html.match(/name="fingerprint" value="([a-f0-9]{64})"/)?.[1], preview.fingerprint)
  const formApply = multipart()
  formApply.set('fingerprint', preview.fingerprint)
  formApply.set('returnTo', '/app/import')
  const applied = await h.raw('/app/do/import.apply', { cookie: owner, form: formApply })
  assert.equal(applied.status, 303)
  assert.equal(applied.headers.get('location'), '/app/import?notice=Saved.')

  const records = await customers()
  const imported = records.filter(row => row.origin === 'import')
  assert.deepEqual(imported.map(row => row.external_id).sort(),
    ['AC-001', 'AC-002', 'AC-003', 'AC-004', 'AC-005', 'AC-007', 'AC-008', 'AC-015', 'AC-PEER', 'ap@fern.example'].map(id => `recurly:${id}`))
  const find = code => imported.find(row => row.external_id === `recurly:${code}`)
  const northstar = await customerRecord(find('AC-001').id)
  assert.equal(northstar.name, 'Northstar "Signals", Inc.')
  assert.equal(northstar.address, '12 Market St, Building B, Suite "A", Boston, MA, 02108, US')
  assert.equal(northstar.billing_email, 'ar@northstar.example')
  assert.equal(find('AC-002').name, 'Éva Dvořáková')
  assert.equal(find('AC-003').name, 'AC-003')
  assert.equal(find('AC-004').billing_email, '')
  assert.equal(find('AC-005').tax_exempt, 1)
  assert.equal((await customerRecord(find('AC-005').id)).tax_exempt_ref, 'recurly:AC-005')
  assert.equal(find('AC-007').billing_email, find('ap@fern.example').billing_email)
  assert.notEqual(find('AC-007').id, find('ap@fern.example').id)
  assert.equal(find('AC-008').name, '光データ株式会社')
  assert.equal((await customerRecord(find('AC-008').id)).address, '丸の内1丁目, ビル8F\r\n請求部, 千代田区, 東京都, 100-0005, JP')
  assert.deepEqual(await customerRecord(peer.id), peerBefore)
  assert.deepEqual(await customerRecord(collision.id), collisionBefore)

  const [job] = await h.api('imports', owner)
  assert.equal(job.kit, 'recurly')
  assert.equal(job.state, 'completed')
  assert.deepEqual(job.originalFiles, [])
  const writeCount = async () => (await h.api('audit', owner)).filter(row => row.action === 'import.record.write').length
  assert.equal(await writeCount(), 10)
  const repeat = await h.api('import.preview', owner, upload())
  assert.equal(repeat.newCustomers, 0)
  assert.equal(repeat.existingCustomers, 10)
  assert.equal(repeat.fingerprint, preview.fingerprint)
  assert.deepEqual(await h.api('import.apply', owner, { ...upload(), fingerprint: repeat.fingerprint }), { job: job.id, state: 'completed' })
  assert.deepEqual(await customers(), records)
  assert.equal(await writeCount(), 10)
  const changedPreview = await h.api('import.preview', owner, changed)
  assert.match(changedPreview.diagnostics.find(item => item.location.row === 5 && item.severity === 'error').message, /already imported with different values/)

  await runIsolated('recurly-accounts-peer', 'peerInstallation', async () => ({ peerInstallation: async (other, otherOwner) => {
    await other.api('customers', owner, undefined, 401)
    assert.deepEqual(await other.api('customers', otherOwner), [])
    await other.api('import.apply', otherOwner, { ...upload(), fingerprint: preview.fingerprint }, 409)
    const ownPreview = await other.api('import.preview', otherOwner, changed)
    const own = await other.api('import.apply', otherOwner, { ...changed, fingerprint: ownPreview.fingerprint })
    assert.equal(own.state, 'completed')
    assert.equal((await other.api('customers', otherOwner)).find(row => row.external_id === 'recurly:AC-004').name, 'Different Orchard LLC')
    assert.deepEqual(await customers(), records)
  } }))

  assert.equal((await h.api('import.job', owner, { job: job.id, action: 'undo' })).state, 'undone')
  assert.deepEqual(await customers(), before)
  const again = await h.api('import.apply', owner, { ...upload(), fingerprint: preview.fingerprint })
  assert.equal(again.state, 'completed')
  assert.notEqual(again.job, job.id)

  const request = await h.api('erasure.request', owner, { customer: northstar.id })
  const verification = new FormData()
  verification.set('request', request.id)
  verification.set('reason', 'Confirmed the request independently')
  verification.set('evidence', new File(['Account ownership verified.'], 'identity.txt', { type: 'text/plain' }))
  assert.equal((await h.raw('/api/nectar/erasure.verify', { cookie: owner, form: verification })).status, 200)
  const erased = await h.api('erasure.approve', owner, { request: request.id, confirm: true })
  assert.ok(erased.receipt.importCustody.receiptId)
  await h.assertStorageExcludes(['ar@northstar.example', 'recurly:AC-001'])
  assert.equal((await h.api('import.preview', owner, upload(), 409)).error, 'erased_import_source')
  assert.equal((await customerRecord(find('AC-002').id)).name, 'Éva Dvořáková')
  assert.deepEqual(await customerRecord(peer.id), peerBefore)
}
