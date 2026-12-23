import assert from 'node:assert/strict'
import { file } from './harness.mjs'

export const businessTimezone = 'UTC'
const seconds = iso => Date.parse(iso) / 1000

function capture() {
  const ref = 'cedar-subscription'
  const customer = { id: 'cedar-customer', company: 'Cedar Imports', first_name: 'Cedar Contact', email: 'account@cedar.example.test',
    contacts: [{ first_name: 'Cedar', last_name: 'Payables', email: 'Payables@cedar.example.test', enabled: true, send_billing_email: true }, { email: 'billing@cedar.example.test', enabled: true, send_billing_email: true }],
    billing_address: { line3: 'Building C', email: 'billing@cedar.example.test' }, metadata: { private_note: 'Cedar private original value' } }
  const price = { item_type: 'plan', pricing_model: 'flat_fee', price: 12345, currency_code: 'USD', period_unit: 'month', period: 1 }
  const subscription = {
    id: ref, customer_id: customer.id, currency_code: 'USD', status: 'active',
    started_at: seconds('2026-07-01T00:00:00Z'), current_term_start: seconds('2026-08-01T00:00:00Z'),
    billing_period: 1, billing_period_unit: 'month', auto_collection: 'on',
    subscription_items: [{ item_price_id: 'platform-usd-month', quantity: 1, unit_price: 12345 }, { item_price_id: 'seat-usd-month', quantity: 3, unit_price: 777 }],
  }
  const invoice = (id, from, to, seatAmount) => {
    const line = { date_from: seconds(from), date_to: seconds(to) - 1, subscription_id: ref }
    const total = price.price + seatAmount
    return { id, customer_id: customer.id, status: 'paid', currency_code: 'USD',
      date: seconds(from), tax: 0, total, amount_paid: total, amount_due: 0, price_type: 'tax_exclusive',
      line_items: [
        { ...line, id: `${id}-platform`, entity_id: 'platform-usd-month', entity_type: 'plan_item_price', quantity: 1, unit_amount: price.price, amount: price.price,
          description: 'Synthetic source prose confined to the original' },
        { ...line, id: `${id}-seats`, entity_id: 'seat-usd-month', entity_type: 'addon_item_price', quantity: 3, unit_amount: 777, amount: seatAmount },
      ],
    }
  }
  const shifted = invoice('CB-44', '2026-10-01T00:00:00Z', '2026-11-01T00:00:00Z', 2331)
  shifted.line_items[0].date_from += 3600
  const changedUnit = invoice('CB-43', '2026-09-01T00:00:00Z', '2026-10-01T00:00:00Z', 2331)
  changedUnit.line_items[1].unit_amount = 778
  const lists = {
    customers: { list: [{ customer }] },
    item_prices: { list: [
      { item_price: { ...price, id: 'platform-usd-month', item_id: 'platform', name: 'Platform' } },
      { item_price: { ...price, id: 'seat-usd-month', item_id: 'seat', item_type: 'addon', name: 'Seats', pricing_model: 'per_unit', price: 777 } },
      { item_price: { ...price, id: 'platform-sek-month', item_id: 'platform', currency_code: 'SEK' } },
    ] },
    subscriptions: { list: [{ subscription }] },
    invoices: { list: [
      { invoice: invoice('CB-42', '2026-08-01T00:00:00Z', '2026-09-01T00:00:00Z', 2331) },
      { invoice: invoice('CB-41', '2026-07-01T00:00:00Z', '2026-08-01T00:00:00Z', 2332) },
      { invoice: changedUnit }, { invoice: shifted },
    ] },
  }
  return { manifest: { source: 'chargebee', site: 'cedar', files: Object.fromEntries(Object.entries(lists).map(([name, response]) =>
    [name, { count: response.list.length, has_more: false }])) }, ...lists }
}

const jsonFile = (name, value) => file(`${name}.json`, JSON.stringify(value), 'application/json')
const captureFiles = capture => Object.fromEntries(Object.entries(capture).map(([name, value]) => [name, jsonFile(name, value)]))

export async function chargebeeMoveFlow(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  await h.advanceClock('2026-11-01T12:00:00Z')
  const source = capture()
  const files = captureFiles(source)
  const upload = { source: 'chargebee', ...files }

  assert.match(await h.page('/app/import', owner), /href="\/app\/import\?source=chargebee"/)
  const chargebeePage = await h.page('/app/import?source=chargebee', owner)
  assert.match(chargebeePage, /Move in from Chargebee/)
  assert.match(chargebeePage, /name="item_prices"/)
  assert.match(chargebeePage, /name="source" value="chargebee"/)
  const form = new FormData()
  form.set('source', 'chargebee')
  for (const [name, value] of Object.entries(files)) {
    form.set(name, new Blob([Buffer.from(value.base64, 'base64')], { type: value.type }), value.filename)
  }
  const response = await h.raw('/app/import/preview', { cookie: owner, form })
  assert.equal(response.status, 200)
  const review = await response.text()
  assert.match(review, /Capture coverage/)
  assert.match(review, /Manifest count/)
  assert.match(review, /Records to move/)
  assert.match(review, /Nectar does not bill in SEK/)
  assert.match(review, /Source fields retained in the original file only: metadata, first_name, email/)
  assert.match(review, /line_items\[\]\.description/)
  assert.doesNotMatch(review, /Cedar private original value/)
  const fingerprint = review.match(/name="fingerprint" value="([a-f0-9]{64})"/)?.[1]
  assert.ok(fingerprint, 'the page carries the reviewed fingerprint into apply')

  const partial = file('customers.json', JSON.stringify({ ...source.customers, next_offset: 'next-page' }), 'application/json')
  assert.equal((await api('import.preview', { ...upload, customers: partial }, 400)).error, 'capture_incomplete')
  const { customers: _, ...withoutCustomers } = upload
  assert.equal((await api('import.preview', { ...withoutCustomers, customers_b64: 'a', customers_name: 'customers.json' }, 400)).error, 'invalid_base64')
  const customerJson = JSON.stringify(source.customers)
  const padded = Buffer.from(Buffer.byteLength(customerJson) % 3 ? customerJson : customerJson + ' ').toString('base64')
  const carried = { ...withoutCustomers, customers_b64: padded, customers_name: 'customers.json' }
  const paddedPreview = await api('import.preview', carried)
  assert.equal((await api('import.preview', { ...carried, customers_b64: padded.replace(/=+$/, '') })).fingerprint, paddedPreview.fingerprint)
  const malformed = Buffer.concat([Buffer.from('{"list":[],"extra":"'), Buffer.from([255]), Buffer.from('"}')])
  const badEncoding = file('customers.json', malformed, 'application/json')
  assert.equal((await api('import.preview', { ...upload, customers: badEncoding }, 400)).error, 'invalid_json_file')
  assert.equal((await api('import.preview', { ...upload, manifest: jsonFile('manifest', { ...source.manifest, site: undefined }) }, 400)).error, 'chargebee_site_required')
  const extra = { ...source.manifest, files: { ...source.manifest.files, credit_notes: { count: 1, has_more: false } } }
  assert.equal((await api('import.preview', { ...upload, manifest: jsonFile('manifest', extra) }, 400)).error, 'unsupported_capture_files')
  const wrongCustomer = structuredClone(source)
  wrongCustomer.subscriptions.list[0].subscription.customer_id = 'another-customer'
  const wrongPreview = await api('import.preview', { source: 'chargebee', ...captureFiles(wrongCustomer) })
  assert.equal(wrongPreview.create.invoice, 0, 'an invoice cannot link to a different customer’s subscription')
  const invalidEmail = structuredClone(source)
  invalidEmail.customers.list[0].customer.billing_address.email = 'invalid-email'
  const invalidPreview = await api('import.preview', { source: 'chargebee', ...captureFiles(invalidEmail) })
  assert.equal(invalidPreview.create.customer, 0)
  assert.ok(invalidPreview.rejected.some(row => row.reason === 'invalid billing email'))
  const preview = await api('import.preview', upload)
  assert.equal(preview.source, 'chargebee')
  assert.equal(preview.fingerprint, fingerprint)
  assert.deepEqual(preview.create, { customer: 1, product: 2, price: 2, subscription: 1, invoice: 4 })
  assert.equal(preview.mapped.length, 8)
  assert.ok(preview.mapped.every(row => !row.existing))
  assert.equal(preview.rejected.length, 1)
  assert.equal((await api('customers')).length, 0, 'preview writes no customers')
  assert.equal((await api('imports')).length, 0, 'preview writes no jobs')
  const changed = structuredClone(source.customers)
  changed.list[0].customer.company = 'Changed after review'
  const changedFiles = { ...upload, customers: file('customers.json', JSON.stringify(changed), 'application/json') }
  assert.equal((await api('import.apply', { ...changedFiles, fingerprint }, 409)).error, 'reviewed_fingerprint_changed')

  const reviewedForm = new URLSearchParams([...review.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)].map(([, name, value]) => [name, value]))
  assert.equal(reviewedForm.get('fingerprint'), fingerprint)
  assert.equal(reviewedForm.get('source'), 'chargebee')
  for (const [name, value] of Object.entries(preview.carry)) assert.equal(reviewedForm.get(name), value)
  const applied = await h.raw('/app/do/import.apply', { cookie: owner, form: reviewedForm })
  assert.equal(applied.status, 303)
  assert.equal(new URL(applied.headers.get('location'), h.origin).searchParams.get('error'), null)
  let [job] = await api('imports')
  assert.equal(job.source, 'chargebee')
  assert.equal(job.state, 'completed')
  const originals = job.originalFiles.find(original => original.name === 'invoices.json')
  const download = await h.raw(`/app/import/${job.id}/originals/${originals.id}`, { cookie: owner })
  assert.equal(download.status, 200)
  assert.equal(download.headers.get('content-type'), 'application/octet-stream')
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), Buffer.from(files.invoices.base64, 'base64'))

  assert.deepEqual(await api('import.apply', { ...upload, fingerprint }), { job: job.id, state: 'completed' })
  assert.equal((await api('imports')).length, 1)
  assert.ok((await api('import.preview', upload)).mapped.every(row => row.existing))
  assert.equal((await api('import.preview', changedFiles, 409)).error, 'chargebee_capture_conflicts_with_import')
  const undone = await api('import.job', { job: job.id, action: 'undo' })
  assert.equal(undone.state, 'undone')
  assert.equal((await api('customers')).length, 0)
  const reapplied = await api('import.apply', { ...upload, fingerprint })
  assert.notEqual(reapplied.job, job.id)
  assert.equal(reapplied.state, 'completed')
  job = (await api('imports')).find(entry => entry.id === reapplied.job)
  const [customer, ...duplicates] = await api('customers')
  assert.equal(duplicates.length, 0)
  assert.equal(customer.external_id, 'chargebee:cedar:cedar-customer')
  const catalog = await api('catalog')
  assert.equal(catalog.products.length, 2)
  assert.equal(catalog.prices.length, 2)
  const view = await api(`customers/${customer.id}`)
  assert.equal(view.address, 'Building C')
  assert.equal(view.billing_email, 'billing@cedar.example.test')
  assert.equal(view.subscriptions.length, 1)
  const [subscription] = view.subscriptions
  assert.equal(subscription.billing_mode, 'shadow')
  assert.equal(view.incumbentHistory.documents.length, 4)
  const august = view.incumbentHistory.documents.find(invoice => invoice.number === 'CB-42')
  assert.equal(august.provider, 'chargebee')
  assert.equal(august.provider_ref, 'chargebee:cedar:CB-42')
  assert.equal(august.total_cents, 14676)
  assert.equal(august.lines.length, 2)
  assert.equal(august.lines[1].unit_amount_cents, 777)
  assert.equal((await api('reports/billings?period=2026-08')).totalCents, 14676)
  assert.equal((await api('reports/mrr?period=2026-08')).totalCents, 14676)
  const customerPage = await h.page(`/app/customers/${customer.id}`, owner)
  assert.match(customerPage, /History from Chargebee/)
  assert.doesNotMatch(customerPage, /Synthetic source prose/)

  const shadow = async period => {
    const run = await api('billrun.prepare', { period })
    const view = await api(`runs/${run.id}`)
    assert.equal(view.invoices.length, 1)
    return view.invoices[0]
  }
  const july = await shadow('2026-07')
  assert.equal(july.comparison.incumbent.reconciled, false)
  assert.equal(july.comparison.incumbent.incumbentTotalCents, 14677)
  assert.equal(july.total_cents, 14676)
  const draft = await shadow('2026-08')
  assert.equal(draft.status, 'shadow')
  assert.equal(draft.total_cents, august.total_cents)
  assert.deepEqual(draft.comparison.incumbent.rows, [
    { price: 'platform-usd-month', nectarCents: 12345, incumbentCents: 12345, matches: true, differences: [] },
    { price: 'seat-usd-month', nectarCents: 2331, incumbentCents: 2331, matches: true, differences: [] },
  ])
  assert.equal(draft.comparison.incumbent.reconciled, true)
  const invoicePage = await h.page(`/app/invoices/${draft.id}`, owner)
  assert.match(invoicePage, /Chargebee \(CB-42\): agrees on every line and the invoice total/)
  assert.doesNotMatch(invoicePage, /Approve this invoice|Number and issue this invoice/)
  assert.equal((await api('invoice.approve', { invoice: draft.id }, 409)).error, 'shadow_invoice')
  assert.equal((await api('invoice.finalise', { invoice: draft.id }, 409)).error, 'nothing_approved')
  assert.equal((await api('subscription.adopt', { subscription: subscription.id, cutover_start: '2026-09-01' }, 409)).error, 'cutover_overlaps_previous_biller')
  assert.equal((await api('move.rollback.prepare', { subscription: subscription.id, cutover_start: '2026-09-01' }, 409)).error, 'shadow_subscription_required')
  assert.equal((await api(`invoices/${draft.id}`)).number, null)
  const september = await shadow('2026-09')
  assert.equal(september.total_cents, september.comparison.incumbent.incumbentTotalCents)
  assert.equal(september.comparison.incumbent.rows[1].matches, false)
  assert.deepEqual(september.comparison.incumbent.rows[1].differences, ['Unit price'])
  assert.equal(september.comparison.incumbent.reconciled, false)
  const october = await shadow('2026-10')
  assert.equal(october.comparison.incumbent.found, false, 'a line shifted by an hour does not represent the full period')
  assert.deepEqual(await api('import.apply', { ...upload, fingerprint }), { job: job.id, state: 'completed' })
  assert.equal((await api('import.job', { job: job.id, action: 'undo' }, 409)).error, 'undo_blocked')

  const captureId = `${source.manifest.site}:${source.customers.list[0].customer.id}`
  const csvUpload = {
    source: 'chargebee',
    chargebee_customers: file('customers.csv', [
      'customer[id],customer[email],customer[company]',
      `${captureId},csv-company@example.test,CSV Company`,
      `customer:${captureId},csv-record@example.test,CSV Record`,
    ].join('\n'), 'text/csv'),
  }
  const csvPreview = await api('import.preview', csvUpload)
  assert.equal(csvPreview.create.customer, 2, 'CSV IDs and capture keys can coexist')
  const csvApply = await api('import.apply', { ...csvUpload, fingerprint: csvPreview.fingerprint })
  const csvCustomer = (await api('customers')).find(row => row.name === 'CSV Company')
  assert.equal(csvCustomer.external_id, `chargebee:${captureId.replaceAll(':', '%3A')}`)

  const peer = structuredClone(source)
  peer.manifest.site = 'maple'
  peer.customers.list[0].customer = { id: source.customers.list[0].customer.id, company: 'Maple Imports', email: 'maple@example.test' }
  const peerUpload = { source: 'chargebee', ...captureFiles(peer) }
  const peerPreview = await api('import.preview', peerUpload)
  assert.deepEqual(peerPreview.create, preview.create, 'site-local identifiers can be reused without connecting businesses')
  const peerApply = await api('import.apply', { ...peerUpload, fingerprint: peerPreview.fingerprint })
  const peerCustomer = (await api('customers')).find(row => row.name === 'Maple Imports')
  const peerView = await api(`customers/${peerCustomer.id}`)
  assert.notEqual(peerView.subscriptions[0].id, subscription.id)
  assert.equal(peerView.incumbentHistory.documents.find(invoice => invoice.number === 'CB-42').provider_ref, 'chargebee:maple:CB-42')

  const request = await api('erasure.request', { customer: customer.id })
  await api('erasure.verify', { request: request.id, reason: 'Verified the synthetic customer independently', evidence: file('verification.txt', 'Synthetic verification', 'text/plain') })
  const erased = await api('erasure.approve', { request: request.id, confirm: true })
  assert.ok(erased.receipt.importCustody.recordsErased >= 6)
  const withdrawn = (await api('imports')).find(entry => entry.id === job.id).originalFiles.find(original => original.sha256 === originals.sha256)
  assert.equal(withdrawn.available, false)
  const unavailable = await h.raw(`/app/import/${job.id}/originals/${withdrawn.id}`, { cookie: owner })
  assert.equal(unavailable.status, 410)
  assert.equal(unavailable.headers.get('content-disposition'), null)
  assert.equal((await api('import.preview', upload, 409)).error, 'erased_import_source')
  await h.assertStorageExcludes(['Cedar private original value', 'billing@cedar.example.test'])
  const csvJob = (await api('imports')).find(entry => entry.id === csvApply.job)
  assert.equal(csvJob.originalFiles[0].available, true, 'Erasing the captured customer leaves the separate CSV customer intact')
  assert.equal((await api(`customers/${csvCustomer.id}`)).name, 'CSV Company')
  const peerJob = (await api('imports')).find(entry => entry.id === peerApply.job)
  const peerInvoiceFile = peerJob.originalFiles.find(original => original.name === 'invoices.json')
  assert.equal((await h.raw(`/app/import/${peerJob.id}/originals/${peerInvoiceFile.id}`, { cookie: owner })).status, 200)
  assert.deepEqual((await api(`customers/${peerCustomer.id}`)).incumbentHistory, peerView.incumbentHistory)
  assert.equal((await api('reports/billings?period=2026-08')).entries.filter(entry => entry.sourceProvider === 'chargebee').length, 2)
}
