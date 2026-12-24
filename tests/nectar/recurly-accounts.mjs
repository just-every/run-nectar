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
  assert.ok(preview.diagnostics.some(item => item.location.row === 6 && item.code === 'TAX_EXEMPT'))
  const omittedNames = preview.diagnostics.find(item => item.location.row === 2 && item.code === 'ACCOUNT_NAMES_OMITTED')
  assert.match(omittedNames?.message ?? '', /account_first_name, account_last_name/)
  assert.ok(!preview.diagnostics.some(item => item.location.row === 3 && item.code === 'ACCOUNT_NAMES_OMITTED'))
  assert.ok(preview.diagnostics.some(item => item.location.row === 19 && item.code === 'DUPLICATE_ACCOUNT'))
  assert.ok(['account_username', 'account_tax_exempt', 'account_vat_number', 'cc_emails', 'billing_info_id']
    .every(column => preview.omittedColumns.includes(column)))
  assert.deepEqual(await customers(), before, 'preview leaves native records untouched')
  assert.deepEqual(await h.api('imports', owner), [], 'preview creates no import job')

  const hierarchy = await h.api('import.preview', owner, upload([
    'account_code,account_email,account_company_name,account_first_name,account_last_name,parent_account_code,bill_to,Custom source field',
    'PARENT,billing@example.test,Parent Company,,,,self,private source value',
    'CHILD,child@example.test,Child Company,,,PARENT,parent,private source value',
    'OLD,old@example.test,Older Child,,,PARENT,,private source value',
    'SELF,self@example.test,Self-Paying Child,,,PARENT,self,private source value',
  ].join('\n')))
  assert.deepEqual(hierarchy.omittedColumns, ['parent_account_code', 'bill_to', 'Custom source field'])
  assert.deepEqual(hierarchy.customers.map(row => row.externalId), ['recurly:PARENT', 'recurly:SELF'])
  assert.deepEqual(hierarchy.diagnostics.map(item => item.location.row), [3, 4])
  assert.match(hierarchy.diagnostics[0].message, /parent/)
  assert.match(hierarchy.diagnostics[1].message, /version 9/)
  assert.ok(!JSON.stringify(hierarchy).includes('private source value'))

  const changed = upload(fixture.replace('Orchard Analytics LLC', 'Different Orchard LLC'))
  assert.equal((await h.api('import.apply', owner, { ...changed, fingerprint: preview.fingerprint }, 409)).error, 'reviewed_fingerprint_changed')
  const formPreview = await h.raw('/app/import/preview', { cookie: owner, form: multipart() })
  assert.equal(formPreview.status, 200)
  const html = await formPreview.text()
  assert.match(html, /Recurly accounts preview/)
  assert.match(html, /CSV columns omitted from customer records/)
  assert.match(html, /account_first_name, account_last_name stay in the source CSV/)
  assert.match(html.replaceAll('<wbr>', ''), /ar@northstar\.example/)
  assert.match(html, /Orchard Analytics LLC/)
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
  assert.equal(find('AC-005').tax_exempt, 0)
  assert.equal((await customerRecord(find('AC-005').id)).tax_exempt_ref, '')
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
  await h.assertStorageExcludes(['ap@northstar.example', 'gbs0recurly01'])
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

export async function recurlyAccountsBulkFlow(h, owner) {
  await h.api('access.give', owner, { email: 'finance@example.test', name: 'Finance', role: 'finance' })
  const finance = await h.signIn('finance@example.test', { requested: true })
  const bulk = upload(['account_code,account_email,account_company_name,account_first_name,account_last_name',
    ...Array.from({ length: 360 }, (_, i) => `bulk-${i},,Customer ${i},,`)].join('\n'))
  const preview = await h.api('import.preview', finance, bulk)
  assert.equal(preview.newCustomers, 360)
  const move = { ...bulk, fingerprint: preview.fingerprint }

  await h.rejectAudit('import.record.write')
  try {
    const failed = await h.raw('/api/nectar/import.apply', { cookie: finance, body: move })
    assert.ok(failed.status >= 400)
    assert.deepEqual(await h.api('customers', owner), [])
  } finally { await h.rejectAudit() }
  const [queued] = await h.api('imports', owner)
  assert.equal(queued.state, 'queued')
  assert.equal(queued.processed, 0)
  const queuedPage = await h.page('/app/import', owner)
  assert.match(queuedPage, /Resume this move/)
  assert.match(queuedPage, /Roll back this move/)
  assert.equal((await h.api('import.job', owner, { job: queued.id, action: 'rollback' })).state, 'rolled_back')

  let job = await h.api('import.apply', finance, move)
  assert.equal(job.state, 'applying')
  assert.notEqual(job.job, queued.id)
  const pending = (await h.api('imports', owner)).find(entry => entry.id === job.job)
  assert.ok(pending.processed > 0 && pending.processed < 360)
  for (let i = 0; i < 10 && job.state === 'applying'; i++) {
    job = await h.api('import.job', owner, { job: job.job, action: 'resume' })
  }
  assert.equal(job.state, 'completed')
  const imported = await h.api('customers', owner)
  assert.equal(imported.length, 360)
  assert.equal((await h.api('import.apply', finance, move)).job, job.job)
  assert.deepEqual(await h.api('customers', owner), imported)
  await h.api('note.add', owner, { kind: 'customer', record: imported[0].id, body: 'Finance reviewed this account.' })
  const blocked = await h.api('import.job', owner, { job: job.job, action: 'undo' }, 409)
  assert.equal(blocked.error, 'undo_blocked')
  assert.ok(blocked.detail.blockers.some(item => item.target === imported[0].id))
  assert.equal((await h.api('customers', owner)).length, 360)
  const used = imported[0].external_id.slice('recurly:'.length)
  const followUp = upload([
    'account_code,account_email,account_company_name,account_first_name,account_last_name',
    `${used},,${imported[0].name},,`,
    'follow-up,,A new customer,,',
  ].join('\n'))
  const next = await h.api('import.preview', owner, followUp)
  assert.equal(next.newCustomers, 1)
  assert.equal(next.rejected, 1)
  assert.match(next.diagnostics.find(item => item.severity === 'error').message, /edited or used/)
  assert.equal((await h.api('import.apply', owner, { ...followUp, fingerprint: next.fingerprint })).state, 'completed')
  assert.equal((await h.api('customers', owner)).length, 361)
  await interruptedRollback(h, owner, finance)
}

// Stop at real request boundaries, while some customers have arrived and then while only some have gone.
async function interruptedRollback(h, owner, finance) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  const before = await api('customers')
  const csv = upload(['account_code,account_email,account_company_name,account_first_name,account_last_name',
    ...Array.from({ length: 700 }, (_, i) => `back-${i},back-${i}@example.test,Synthetic rollback ${i},,`)].join('\n'))
  const move = { ...csv, fingerprint: (await h.api('import.preview', finance, csv)).fingerprint }
  const journal = async job => (await api('imports')).find(row => row.id === job)
  const start = async period => {
    const { job, state } = await h.api('import.apply', finance, move)
    assert.equal(state, 'applying')
    assert.equal((await api('import.job', { job, action: 'resume' })).state, 'applying')
    const partial = await journal(job)
    const rollback = await api('import.job', { job, action: 'rollback' })
    assert.equal(rollback.state, 'rolling_back')
    assert.equal(rollback.next.until, 'state is rolled_back')
    const left = (await api('customers')).length - before.length
    assert.ok(left > 0 && left < partial.processed && partial.processed < partial.effects)
    const blocked = await api('revenue.close', { period }, 409)
    assert.equal(blocked.error, 'import_unfinished')
    assert.equal(blocked.detail.job, job)
    return job
  }
  const plain = await start('2025-01')
  for (let i = 0; i < 5 && (await journal(plain)).state === 'rolling_back'; i++)
    await api('import.job', { job: plain, action: 'resume' })
  assert.equal((await journal(plain)).state, 'rolled_back')
  assert.deepEqual(await api('customers'), before)
  assert.equal((await api('revenue.close', { period: '2025-01' })).period, '2025-01')

  const job = await start('2025-02')
  assert.notEqual(job, plain)
  const pending = async () => (await api('customers')).filter(row => row.external_id.startsWith('recurly:back-'))
  const remaining = await pending(), [erased, used] = remaining
  const note = customer => api('note.add', { kind: 'customer', record: customer.id, body: 'Keep this synthetic decision.' })
  await note(used)
  const first = (await journal(job)).finish
  const { id: request } = await api('erasure.request', { customer: erased.id })
  await api('erasure.verify', { request, reason: 'Verified synthetic identity independently', evidence: file('proof.txt', 'Synthetic confirmation') })
  await api('erasure.approve', { request, confirm: true })
  const finish = review => ({ job, action: 'finish', confirm: true, fingerprint: review.fingerprint })
  assert.equal((await api('import.job', finish(first), 409)).error, 'undo_changed')
  await api('access.give', { email: 'other-finance@example.test', name: 'Other finance', role: 'finance' })
  const other = await h.signIn('other-finance@example.test', { requested: true })
  for (const action of ['resume', 'rollback']) {
    const blocked = await api('import.job', { job, action }, 409)
    assert.equal(blocked.error, 'undo_blocked')
    assert.equal(blocked.detail.next.until, 'state is rolled_back')
    assert.deepEqual(blocked.detail.finish.keep.map(row => row.target), [used.id])
    assert.deepEqual(blocked.detail.finish.remove, { customer: remaining.length - 2 })
  }
  const review = (await journal(job)).finish
  await h.api('import.job', other, finish(review), 403)
  await h.api('import.job', finance, { ...finish(review), confirm: false }, 400)
  assert.match(await h.page('/app/import', owner), /Finish this rollback/)
  assert.doesNotMatch(await h.page('/app/import', other), /Finish this rollback/)
  assert.equal((await api('revenue.close', { period: '2025-02' }, 409)).error, 'import_unfinished')
  const accepted = (await journal(job)).finish
  assert.equal((await api('import.job', finish(accepted))).state, 'rolling_back')
  assert.equal((await api('import.job', finish(accepted), 409)).error, 'undo_changed')

  // A decision already recorded stays put. A new use between batches needs a new decision.
  const another = (await pending()).find(row => row.id !== used.id)
  assert.ok(another)
  await note(another)
  const next = (await journal(job)).finish
  assert.deepEqual(next.keep.map(row => row.target), [another.id])
  assert.equal((await api('import.job', { job, action: 'resume' }, 409)).error, 'undo_blocked')
  const ended = await h.submit('import.job', finance, finish(next), '/app/import')
  assert.equal(ended.searchParams.get('error'), null)
  const done = { job, state: 'rolled_back', kept: 2 }
  assert.deepEqual(await api('import.job', { job, action: 'rollback' }), done)
  assert.deepEqual(await api('import.job', { job, action: 'resume' }), done)
  assert.equal((await api('import.job', finish(next), 409)).error, 'invalid_import_state')
  assert.equal((await journal(job)).kept, 2)
  assert.deepEqual((await pending()).map(row => row.id).sort(), [used.id, another.id].sort())
  for (const row of [used, another]) assert.equal((await api(`notes/customer/${row.id}`)).length, 1)
  const original = new Set(before.map(row => row.id))
  assert.deepEqual((await api('customers')).filter(row => original.has(row.id)), before)
  assert.equal((await api('import.preview', csv, 409)).error, 'erased_import_source')
  await h.assertStorageExcludes([erased.billing_email])
  const decisions = (await api('audit')).filter(row => row.action === 'import.rollback.keep' && row.subject === job)
  assert.deepEqual(decisions.map(row => JSON.parse(row.detail).fingerprint).sort(), [accepted.fingerprint, next.fingerprint].sort())
  assert.equal((await api('revenue.close', { period: '2025-02' })).period, '2025-02')
  assert.equal((await api('revenue.close', { period: '2025-02' }, 409)).error, 'period_already_closed')
}
