import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { file } from './harness.mjs'

export const businessTimezone = 'America/New_York'
const names = { customers: 'customer', items: 'item', item_prices: 'item_price', subscriptions: 'subscription', invoices: 'invoice', credit_notes: 'credit_note', transactions: 'transaction' }
const upload = (rows, site = 'review') => {
  const parts = { source: 'chargebee' }
  const manifest = { source: 'chargebee', site, files: {} }
  for (const [name, records] of Object.entries(rows)) {
    manifest.files[name] = { count: records.length, has_more: false }
    parts[name] = file(name + '.json', JSON.stringify({ list: records.map(row => ({ [names[name]]: row })) }))
  }
  parts.manifest = file('manifest.json', JSON.stringify(manifest))
  return parts
}

export async function chargebeeIntegrityFlow(h, owner) {
  const api = (path, body) => h.api(path, owner, body)
  const first = async name => JSON.parse(await readFile(new URL(`../fixtures/chargebee/${name}.json`, import.meta.url))).list[0][names[name]]
  const [customer, item, price, sub, invoice, credit, txn] = await Promise.all(Object.keys(names).map(first))
  const peer = { id: 'cad-customer', preferred_currency_code: 'CAD' }
  const [firstItem] = sub.subscription_items
  const subscription = { ...sub, subscription_items: [firstItem] }
  const document = { ...invoice, line_items: [{ ...invoice.line_items[0], proration_mode: 'delta', unit_amount: invoice.sub_total, amount: invoice.sub_total }] }
  delete document.line_items[0].is_prorated
  const realCredit = { ...credit, status: 'refund_due', taxes: [{ name: 'state', amount: 27 }, { name: 'county', amount: 4 }],
    total: 531, amount_refunded: 0, amount_available: 531 }
  const rows = {
    customers: [{ ...customer, taxability: 'exempt', exempt_number: 'REVIEW-EXEMPT' }, peer],
    items: [item, { ...item, id: 'included' }],
    item_prices: [{ ...price, is_taxable: false }, { ...price, id: 'included-month', item_id: 'included', pricing_model: 'per_unit', free_quantity: 3 }],
    subscriptions: [subscription,
      { ...subscription, id: 'overrated', subscription_items: [{ ...firstItem, amount: firstItem.amount - 1 }] },
      { ...subscription, id: 'free-seat', subscription_items: [{ ...firstItem, free_quantity: 1 }] },
      { ...subscription, id: 'limited', remaining_billing_cycles: 2 },
      { ...subscription, id: 'other-currency', customer_id: peer.id }],
    invoices: [document,
      { ...document, id: 'double-balance', amount_due: document.total },
      { ...document, id: 'different-line-owner', line_items: [{ ...document.line_items[0], customer_id: peer.id }] }],
    credit_notes: [realCredit, { ...realCredit, id: 'bad-tax', tax: 0 }, { ...realCredit, id: 'excess-credit', amount_allocated: 500 }, { ...realCredit, id: 'bad-tax-component', taxes: [{ name: 'city', amount: 0.5 }] }],
    transactions: [txn, { ...txn, id: 'partial-allocation', linked_invoices: [{ ...txn.linked_invoices[0], applied_amount: txn.amount - 10 }] },
      { ...txn, id: 'foreign-credit', customer_id: peer.id, type: 'refund', subscription_id: null, linked_invoices: [], linked_credit_notes: [{ cn_id: credit.id, applied_amount: txn.amount }] }],
  }
  const capture = upload(rows)
  const preview = await api('import.preview', capture)
  const applied = await api('import.apply', { ...capture, fingerprint: preview.fingerprint })
  assert.equal(applied.state, 'completed')
  const query = async sql => (await h.database.prepare(sql).all()).results
  const auditCount = async () => (await query('SELECT count(*) AS n FROM nc_audit'))[0].n
  const beforeResume = await auditCount()
  await api('import.job', { job: applied.job, action: 'resume' })
  const after = {
    extraResumeAudits: (await auditCount()) - beforeResume,
    proration: (await query("SELECT json_extract(lines_json,'$[0].proration') AS flag FROM nc_incumbent_invoices WHERE number='CB-202609-0001'"))[0].flag,
    customers: await query('SELECT currency,tax_exempt,tax_exempt_ref FROM nc_customers ORDER BY currency'),
    prices: await query('SELECT provider_ref,taxable FROM nc_prices ORDER BY provider_ref'),
    subscriptions: await query('SELECT external_id,billing_mode FROM nc_subscriptions ORDER BY external_id'),
    documents: await query('SELECT number,tax_cents,remaining_cents FROM nc_incumbent_invoices ORDER BY number'),
    payments: await query('SELECT provider_ref,amount_cents FROM nc_incumbent_history ORDER BY provider_ref'),
    skipped: preview.rejected.map(row => row.location.match(/\(([^()]*)\)$/)?.[1]).sort(),
  }
  // A subsequent file may introduce a second price for a catalog item already in Nectar.
  const second = upload({ customers: [], items: [item], item_prices: [{ ...price, id: 'replacement-price' }], subscriptions: [], invoices: [] })
  const next = await api('import.preview', second)
  after.incrementalPrices = next.receipt.find(row => row.file === 'item_prices').carried

  const privateCapture = upload({ ...rows, customers: [{ ...customer, payment_method: { card_number: 'fixture-only' } }] }, 'payment-security')
  after.paymentDataStatus = (await h.raw('/api/nectar/import.preview', { cookie: owner, body: privateCapture })).status

  const multipart = new FormData()
  multipart.set('source', 'chargebee')
  for (const id of ['one', 'two']) multipart.append('chargebee_customers', new Blob(['customer[id]\n' + id]), id + '.csv')
  after.repeatedFileStatus = (await h.raw('/api/nectar/import.preview', { cookie: owner, form: multipart })).status

  // A CSV original has the same credential boundary as a structured capture.
  const csvUpload = text => ({ source: 'chargebee', chargebee_customers: file('Customers.csv', text, 'text/csv') })
  const sensitive = await h.raw('/api/nectar/import.preview', { cookie: owner, body: csvUpload('customer[id],api_key\nexample,fixture-only') })
  after.credentialFileStatus = sensitive.status
  const csv = await api('import.preview', csvUpload('customer[id],customer[deleted]\nlive,false\ngone,true'))
  after.csvCustomers = csv.chargebee.customersToCreate.map(row => row.externalId)
  after.csvReceipt = csv.receipt[0]
  const original = csvUpload('customer[id],customer[company]\nknown,Source name')
  const initial = await api('import.preview', original)
  await api('import.apply', { ...original, fingerprint: initial.fingerprint })
  const known = (await api('customers')).find(row => row.external_id === 'chargebee:known')
  await api('customer.update', { customer: known.id, revision: (await api(`customers/${known.id}`)).revision, name: 'Locally edited', billing_email: 'edited@example.test' })
  const subsequent = await api('import.preview', csvUpload('customer[id],customer[company]\nknown,Source name\nnew,New name'))
  after.newFileReceipt = subsequent.receipt[0]
  assert.equal((await api(`customers/${known.id}`)).name, 'Locally edited')

  assert.deepEqual(after, {
    repeatedFileStatus: 400, paymentDataStatus: 422,
    customers: [{ currency: 'CAD', tax_exempt: 0, tax_exempt_ref: '' }, { currency: 'USD', tax_exempt: 1, tax_exempt_ref: 'REVIEW-EXEMPT' }],
    prices: [{ provider_ref: price.id, taxable: 0 }],
    subscriptions: [{ external_id: 'chargebee:review:' + sub.id, billing_mode: 'shadow' }],
    documents: [{ number: invoice.id, tax_cents: invoice.tax, remaining_cents: 0 }, { number: credit.id, tax_cents: 31, remaining_cents: 531 }],
    payments: [{ provider_ref: 'chargebee:review:' + txn.id, amount_cents: txn.amount }],
    skipped: ['bad-tax', 'bad-tax-component', 'different-line-owner', 'double-balance', 'excess-credit', 'foreign-credit', 'free-seat', 'included-month', 'limited', 'other-currency', 'overrated', 'partial-allocation'].sort(),
    newFileReceipt: { file: 'Customers.csv', input: 2, carried: 1, notCarried: 1 },
    extraResumeAudits: 0, proration: 1, incrementalPrices: 0, credentialFileStatus: 422, csvCustomers: ['chargebee:live'],
    csvReceipt: { file: 'Customers.csv', input: 2, carried: 1, notCarried: 1 },
  })
}

export async function chargebeeHistoryCentsFlow(h, owner) {
  const api = (path, body) => h.api(path, owner, body)
  // This valid integer-cent value loses its last cent if divided by 100 in binary floating point.
  const cents = Number.MAX_SAFE_INTEGER, date = 1792296000
  const capture = upload({ customers: [{ id: 'large' }], item_prices: [], subscriptions: [], invoices: [{
    id: 'large-balance', customer_id: 'large', date, currency_code: 'USD', status: 'payment_due',
    tax: 0, total: cents, amount_due: cents, amount_paid: 0,
    line_items: [{ id: 'charge', entity_type: 'adhoc', quantity: 1, amount: cents, unit_amount: cents, date_from: date, date_to: date }],
  }] })
  const preview = await api('import.preview', capture)
  assert.equal((await api('import.apply', { ...capture, fingerprint: preview.fingerprint })).state, 'completed')
  const [customer] = await api('customers')
  await api('portal.configure', { hosts: [h.origin], parents: [h.origin] })
  const session = await api('portal.session.issue', { customer: customer.id, origin: h.origin, audience: 'hosted' })
  const portal = path => h.raw(path + '?session=' + encodeURIComponent(session.token))
  const data = await (await portal('/portal/data')).json()
  assert.equal(data.chargebeeHistory[0].remaining_cents, cents)
  const page = await portal('/portal')
  assert.equal(page.status, 200)
  assert.ok((await page.text()).includes('90,071,992,547,409.91'), 'portal displays the payable balance to the original cent')
}
