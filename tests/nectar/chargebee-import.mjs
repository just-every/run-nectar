import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { file, harness } from './harness.mjs'

const filename = 'customers.csv'
const source = 'chargebee'
const upload = bytes => ({ source, chargebee_customers: file(filename, bytes, 'text/csv') })

export async function chargebeeImportFlow(h, owner) {
  const bytes = await readFile(new URL('../fixtures/chargebee/customers.csv', import.meta.url))
  const payload = upload(bytes)
  const api = (path, body, status) => h.api(path, owner, body, status)
  const native = await api('customer.create', { external_id: '000074', name: 'Native Osprey account', billing_email: 'accounts@osprey.example' })

  const malformed = await api('import.preview', upload('customer[id],customer[email]\n"bad,a@example.test'), 422)
  assert.equal(malformed.error, 'intake_malformed_row')
  assert.equal(malformed.detail.row, 2)
  assert.equal((await api('import.preview', upload('id,email\nabc,a@example.test'), 422)).error, 'chargebee_csv_expected_customer_headers')
  assert.equal((await api('import.preview', upload('customer[id],customer[email],subscription[id]\nabc,a@example.test,sub-1'), 422)).error, 'chargebee_csv_expected_customer_headers')
  const payment = await api('import.preview', upload('customer[id],bank_account[account_number]\nabc,synthetic-value'), 422)
  assert.equal(payment.error, 'chargebee_csv_contains_payment_details')
  assert.deepEqual(payment.detail, { row: 2, field: 'bank_account[account_number]' })
  await h.api('import.preview', null, payload, 401)
  await api('access.give', { email: 'reader@example.test', name: 'Read-only accountant', role: 'accountant' })
  const reader = await h.signIn('reader@example.test', { requested: true })
  await h.api('import.preview', reader, payload, 403)
  await h.api('import.apply', reader, { ...payload, fingerprint: '0'.repeat(64) }, 403)

  assert.match(await h.page('/app/import', owner), /Preview Chargebee customers/)
  const form = new FormData()
  form.set('source', source)
  form.set('chargebee_customers', new File([bytes], filename, { type: 'text/csv' }))
  const pagePreview = await h.raw('/app/import/preview', { cookie: owner, form })
  assert.equal(pagePreview.status, 200)
  const html = await pagePreview.text()
  assert.match(html, /duplicate customer row; matches row 2/)
  assert.match(html, /conflicting duplicate customer\[id\]/)
  assert.match(html, /Customers to create/)
  assert.match(html, /chargebee:acme-west/)
  assert.match(html, /Fields kept only in the original CSV/)
  assert.match(html, /customer\[created_at\]/)
  assert.match(html, /name="source" value="chargebee"/)
  assert.equal((await api('customers')).length, 1, 'The form preview writes nothing')

  const preview = await api('import.preview', payload)
  assert.equal(preview.create.customer, 8)
  assert.equal(preview.coverage[0].found, 15)
  assert.equal(preview.counts.duplicates, 1)
  assert.equal(preview.rejected.length, 6)
  const staged = preview.chargebee.customersToCreate.find(row => row.externalId === 'chargebee:acme-west')
  assert.deepEqual(staged, {
    location: 'customers.csv row 2', externalId: 'chargebee:acme-west', name: 'Acme "West", Inc.', billingEmail: 'ap@acme-west.example',
    address: '10 Main St, Building B, Suite "C"\nAccounts Payable, Boston, MA, 02108, US', currency: 'USD', taxExemptRef: '',
  })
  const omitted = Object.fromEntries(preview.chargebee.originalOnly.map(({ field, rows }) => [field, rows]))
  assert.equal(omitted['customer[created_at]'], 8)
  assert.equal(omitted['customer[first_name]'], 6)
  assert.equal(omitted['billing_address[state]'], 6)
  for (const reason of ['invalid billing email', 'missing customer[id]', 'tax exemption needs', 'preferred currency is unsupported']) {
    assert.ok(preview.rejected.some(row => row.reason.includes(reason) && row.location.startsWith('customers.csv row ')), reason)
  }
  assert.ok(preview.attention.some(row => row.reason.includes('billing email is blank')))
  assert.match(html, new RegExp(`name="fingerprint" value="${preview.fingerprint}"`))
  const changed = upload(Buffer.from(bytes.toString().replace('Nautilus Security', 'Nautilus Legal')))
  assert.equal((await api('import.apply', { ...changed, fingerprint: preview.fingerprint }, 409)).error, 'reviewed_fingerprint_changed')

  await h.submit('import.apply', owner, { source, fingerprint: preview.fingerprint, ...preview.carry }, '/app/import')
  const job = (await api('imports')).find(entry => entry.source === 'Chargebee')
  assert.equal(job.state, 'completed')
  assert.equal(job.originalFiles.length, 1)
  const originalPath = `/app/import/${job.id}/originals/${job.originalFiles[0].id}`
  const original = await h.raw(originalPath, { cookie: owner })
  assert.equal(original.status, 200)
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), bytes, 'The original includes the BOM, quoted fields and source dates')
  assert.equal((await h.raw(originalPath, { cookie: reader })).status, 403)

  let customers = await api('customers')
  assert.equal(customers.length, 9)
  const customer = id => customers.find(row => row.external_id === `chargebee:${id}`)
  assert.ok((await h.page('/app/import', owner)).includes(`Move ID <code>${job.id}</code>`))
  const acme = customer('acme-west')
  assert.equal(acme.name, 'Acme "West", Inc.')
  assert.equal(acme.billing_email, 'ap@acme-west.example')
  const detail = await api(`customers/${acme.id}`)
  assert.equal(detail.address, '10 Main St, Building B, Suite "C"\nAccounts Payable, Boston, MA, 02108, US')
  assert.equal(detail.provider_ref, null)
  assert.equal(detail.subscriptions.length, 0)
  assert.equal(customer('studio-nami').name, '葵 田中')
  assert.equal(customer('canopy-ca').currency, 'CAD')
  assert.equal(customer('birch-001').billing_email, '')
  assert.equal(customer('kestrel').name, 'kestrel')
  const library = await api(`customers/${customer('pine-library').id}`)
  assert.equal(library.tax_exempt, 1)
  assert.equal(library.tax_exempt_ref, 'CERT-ME-0127')
  assert.equal(customer('shared-id'), undefined)
  assert.notEqual(customer('000074').id, native.id, 'A matching raw id and email used by a native customer never merges the accounts')
  assert.equal(customers.find(row => row.id === native.id).name, 'Native Osprey account')

  const replay = await api('import.preview', payload)
  assert.equal(replay.create.customer, 0)
  assert.deepEqual(replay.chargebee.customersToCreate, [])
  assert.equal(replay.fingerprint, preview.fingerprint)
  assert.equal((await api('import.apply', { ...payload, fingerprint: replay.fingerprint })).job, job.id)
  assert.equal((await api('customers')).length, 9)
  const conflict = await api('import.preview', changed)
  assert.ok(conflict.rejected.some(row => row.reason.includes('already in Nectar with different records')))
  assert.equal((await api(`customers/${customer('nautilus').id}`)).name, 'Nautilus Security')

  const other = await harness({ settings: { OWNER_EMAIL: 'second-business@example.test' } })
  try {
    await other.api('customers', owner, undefined, 401)
    assert.equal((await other.raw('/auth/bootstrap', { body: { token: other.vars.SETUP_TOKEN, displayName: 'Second owner' } })).status, 303)
    const otherOwner = await other.signIn(other.vars.OWNER_EMAIL)
    await other.raw('/setup', { cookie: otherOwner, form: new URLSearchParams({ confirm: 'yes' }) })
    await other.api('business.configure', otherOwner, { legal_name: 'Second Business Ltd', timezone: 'America/New_York', invoice_prefix: 'SB', payment_terms_days: 30 })
    assert.deepEqual(await other.api('customers', otherOwner), [])
    assert.deepEqual(await other.api('imports', otherOwner), [])
    assert.equal((await other.raw(originalPath, { cookie: otherOwner })).status, 404)
    const otherPayload = upload('customer[id],customer[email],customer[company]\r\nacme-west,ap@elsewhere.example,Separate Company\r\n')
    const otherPreview = await other.api('import.preview', otherOwner, otherPayload)
    await other.api('import.apply', otherOwner, { ...otherPayload, fingerprint: otherPreview.fingerprint })
    assert.equal((await other.api('customers', otherOwner))[0].name, 'Separate Company')
    assert.equal((await api(`customers/${acme.id}`)).name, 'Acme "West", Inc.')
  } finally {
    await other.close()
  }

  await api('import.job', { job: job.id, action: 'undo' })
  customers = await api('customers')
  assert.deepEqual(customers.map(row => row.id), [native.id])
  const again = await api('import.apply', { ...payload, fingerprint: preview.fingerprint })
  assert.equal(again.state, 'completed')
  assert.notEqual(again.job, job.id)
  const request = await api('erasure.request', { customer: acme.id })
  await api('erasure.verify', { request: request.id, reason: 'Synthetic identity independently verified', evidence: file('verify.txt', 'Verified synthetic customer') })
  await api('erasure.approve', { request: request.id, confirm: true })
  assert.equal((await h.raw(originalPath, { cookie: owner })).status, 404, 'The old download selector is gone')
  const jobs = await api('imports')
  for (const id of [job.id, again.job]) {
    const [withdrawn] = jobs.find(entry => entry.id === id).originalFiles
    assert.equal(withdrawn.available, false, 'Erasure withdraws every retained copy of the same CSV')
    assert.equal((await h.raw(`/app/import/${id}/originals/${withdrawn.id}`, { cookie: owner })).status, 410)
  }
  assert.equal((await api('import.preview', payload, 409)).error, 'erased_import_source')
  assert.ok((await api('customers')).some(row => row.external_id === 'chargebee:000074'))

  const recoveryPayload = upload('"customer[id]","customer[company]","customer[net_term_days]"\nrecovery,Recovery Company,60\n')
  const recovery = await api('import.preview', recoveryPayload)
  assert.deepEqual(recovery.chargebee.originalOnly, [{ field: 'customer[net_term_days]', rows: 1 }])
  assert.equal(recovery.chargebee.customersToCreate[0].billingEmail, '')
  await h.rejectAudit('import.record.write')
  try {
    const response = await h.raw('/api/nectar/import.apply', { cookie: owner, body: { ...recoveryPayload, fingerprint: recovery.fingerprint } })
    assert.ok(response.status >= 400, 'The failed audit stops the native write')
    assert.ok(!(await api('customers')).some(row => row.external_id === 'chargebee:recovery'))
  } finally { await h.rejectAudit() }
  const pending = (await api('imports')).find(entry => entry.appliedAt === null)
  assert.equal(pending.source, 'Chargebee')
  assert.match(await h.page('/app/import', owner), /Continue this move/)
  assert.equal((await api('import.job', { job: pending.id, action: 'resume' })).state, 'completed')
  const recovered = (await api('customers')).find(row => row.external_id === 'chargebee:recovery')
  assert.equal(recovered.name, 'Recovery Company')
  assert.equal((await api('imports')).find(entry => entry.id === pending.id).state, 'completed')

  const { revision } = await api(`customers/${recovered.id}`)
  await api('customer.update', { customer: recovered.id, revision, name: 'Updated Company', billing_email: 'updated@example.test' })
  const editedJob = (await api('imports')).find(entry => entry.id === pending.id)
  assert.deepEqual(editedJob.blockers, [{ kind: 'customer', target: recovered.id, reason: 'edited since import' }])
  const nextPayload = upload('customer[id],customer[company]\nrecovery,Recovery Company\nextra,Another Company\n')
  const next = await api('import.preview', nextPayload)
  assert.deepEqual(next.chargebee.customersToCreate.map(row => row.externalId), ['chargebee:extra'])
  const nextJob = await api('import.apply', { ...nextPayload, fingerprint: next.fingerprint })
  assert.equal(nextJob.state, 'completed')
  const finalCustomers = await api('customers')
  assert.equal(finalCustomers.find(row => row.id === recovered.id).name, 'Updated Company')
  assert.equal(finalCustomers.find(row => row.external_id === 'chargebee:extra').name, 'Another Company')

  // A category is a native append-only edit. Undoing its parent would orphan
  // the metadata, which would then reappear on a later import of the same ID.
  const extra = finalCustomers.find(row => row.external_id === 'chargebee:extra')
  await api('metadata.write', { kind: 'customer', record: extra.id, revision: 0, metadata: { customer_category: 'Local pickup' } })
  const annotatedJob = (await api('imports')).find(entry => entry.id === nextJob.job)
  assert.ok(annotatedJob.blockers.some(blocker => blocker.target === extra.id))
  assert.equal((await api('import.job', { job: nextJob.job, action: 'undo' }, 409)).error, 'undo_blocked')
  assert.equal((await api(`customers/${extra.id}`)).metadata.customer_category, 'Local pickup')

  const secondRequest = await api('erasure.request', { customer: recovered.id })
  await api('erasure.verify', { request: secondRequest.id, reason: 'Synthetic identity independently verified', evidence: file('verify.txt', 'Verified recovery customer') })
  await api('erasure.approve', { request: secondRequest.id, confirm: true })
  const remainingJobs = await api('imports')
  for (const id of [pending.id, nextJob.job]) {
    assert.equal(remainingJobs.find(entry => entry.id === id).originalFiles[0].available, false, 'Erasure withdraws later CSVs that skipped an already imported customer')
  }
  assert.equal((await api('customers')).find(row => row.external_id === 'chargebee:extra').name, 'Another Company')

  // Reproduce stored data from before customer metadata fenced strict undo.
  await h.database.prepare('DELETE FROM nc_customers WHERE id = ?').bind(extra.id).run()
  const detached = await api('import.preview', upload('customer[id],customer[company]\nextra,Another Company\n'))
  assert.equal(detached.create.customer, 0)
  assert.ok(detached.rejected.some(row => row.reason.includes('earlier move left customer metadata')))
}
