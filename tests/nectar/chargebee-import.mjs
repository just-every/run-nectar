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
  assert.match(html, /name="source" value="chargebee"/)
  assert.equal((await api('customers')).length, 1, 'The form preview writes nothing')

  const preview = await api('import.preview', payload)
  assert.equal(preview.create.customer, 8)
  assert.equal(preview.coverage[0].found, 15)
  assert.equal(preview.counts.duplicates, 1)
  assert.equal(preview.rejected.length, 6)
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
}
