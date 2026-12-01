// The real Nectar Worker and D1 use local HTTP for Purse's documented supplier
// order flow. The fixture does not establish native Purse interoperability.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { harness } from './harness.mjs'
import { seedPartialInvoice } from './invoice-partial-payments.mjs'
import { applyPolicy } from './policy-helper.mjs'

const orders = new Map(['PO-101', 'PO-202'].map(number => [number, { received: new Map(), attempts: 0 }]))
const buyerExternalId = 'purse-buyer'
let origin, failure, expectedPdf
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, origin)
    const number = url.pathname.match(/^\/supplier\/order\/(PO-\d+)$/)?.[1]
    const order = orders.get(number)
    if (!order || url.search !== '?access=synthetic-supplier-link') {
      res.writeHead(404).end()
      return
    }
    if (req.method === 'POST') {
      order.attempts++
      assert.equal(req.headers.origin, origin)
      const form = await new Request(url, { method: 'POST', headers: req.headers, body: req, duplex: 'half' }).formData()
      assert.equal(form.get('invoice_date'), '2026-09-01')
      assert.equal(Number(form.get('quantity_service')), 1)
      assert.equal(form.get('freight'), '0.00')
      assert.equal(form.get('tax'), '0.00')
      assert.equal(form.get('confirmation'), 'synthetic-form-field')
      assert.equal(form.get('document').type, 'application/pdf')
      assert.ok(Buffer.from(await form.get('document').arrayBuffer()).equals(expectedPdf.get(number)), 'the uploaded bytes match Nectar’s issued PDF')
      const invoice = form.get('invoice_number')
      assert.ok(!order.received.has(invoice))
      if (order.reject) {
        res.writeHead(422).end()
        return
      }
      order.received.set(invoice, 'Received')
      // Simulate a lost acknowledgment after the invoice was saved in Purse.
      res.writeHead(503).end()
      return
    }
    const rows = [...order.received].map(([invoice, status]) => `<tr><td>${invoice}</td><td>${status}</td></tr>`).join('')
    const form = order.closed ? '' : `<form method="post" enctype="multipart/form-data" action="${url.pathname}${url.search}">
      <input name="confirmation" type="hidden" value="synthetic-form-field">
      <input name="invoice_number" required><input name="invoice_date" type="date" required>
      <table><tr><th>Line</th><th>Unit price</th><th>Quantity</th></tr><tr><td>Service</td><td>USD 100.00</td><td><input name="quantity_service" type="number"></td></tr></table>
      <input name="freight"><input name="tax"><input name="document" type="file" required>
      <button>Submit invoice</button></form>`
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<h1>Purchase order ${number}</h1>${form}
      <table><tr><th>Invoice number</th><th>Status</th></tr>${rows}</table>`)
  } catch (error) {
    failure = error
    res.writeHead(500).end()
  }
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
origin = `http://127.0.0.1:${server.address().port}`
const h = await harness({
  localTime: '2026-10-01T12:00:00Z',
  settings: { PURSE_ORIGIN: origin, PURSE_CUSTOMER_EXTERNAL_ID: buyerExternalId },
})
try {
  await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Nectar Owner' } })
  const owner = await h.signIn(h.vars.OWNER_EMAIL)
  await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
  const api = (path, body, status) => h.api(path, owner, body, status)
  await api('business.configure', { legal_name: 'Cedar Supply', timezone: 'UTC', invoice_prefix: 'CD', payment_terms_days: 30 })
  await applyPolicy(h, owner, 'tax.declare', { tax_jurisdiction: 'CA', tax_mode: 'no_tax', tax_note: 'Synthetic invoice supplier' })
  await api('tax.review', { revision: (await api('business')).revision })
  await api('portal.configure', { hosts: [h.origin], parents: [] })
  const role = async name => {
    const email = `${name}@example.test`
    await api('access.give', { email, name, role: name })
    return h.signIn(email)
  }
  const finance = await role('finance'), accountant = await role('accountant')
  const createBuyer = (external_id, poNumber) => api('customer.create', {
    external_id, name: `Synthetic buyer ${external_id}`, billing_email: `${external_id}@example.test`,
    invoice_settings: { poRequired: true, poNumber },
  })
  const issue = async (customer, po) => {
    const invoice = await seedPartialInvoice(h, owner, customer, { amount: '100' })
    const portalSession = await api('portal.session.issue', { customer, origin: h.origin, audience: 'hosted' })
    const response = await h.raw(`/portal/invoices/${invoice.id}?format=pdf&session=${encodeURIComponent(portalSession.token)}`)
    assert.equal(response.status, 200)
    return { invoice, pdf: Buffer.from(await response.arrayBuffer()), supplier_link: `${origin}/supplier/order/${po}?access=synthetic-supplier-link` }
  }
  const { id: buyer } = await createBuyer(buyerExternalId, 'PO-101')
  const { id: unrelatedBuyer } = await createBuyer('unrelated-buyer', 'PO-101')
  const first = await issue(buyer, 'PO-101')
  const foreign = await issue(unrelatedBuyer, 'PO-101')
  const customer = await api(`customers/${buyer}`)
  await api('customer.update', {
    customer: buyer, revision: customer.revision, name: customer.name, billing_email: customer.billing_email,
    invoice_settings: { poRequired: true, poNumber: 'PO-202' },
  })
  const second = await issue(buyer, 'PO-202')
  expectedPdf = new Map([['PO-101', first.pdf], ['PO-202', second.pdf]])
  const pagePath = record => `/app/invoices/${record.invoice.id}`
  const snapshot = record => api(`invoices/${record.invoice.id}`)
  const payload = (record, supplier_link = record.supplier_link) => ({ invoice: record.invoice.id, supplier_link })
  const submit = (record, status = 200, supplier_link) => h.api('invoice.purse.submit', finance, payload(record, supplier_link), status)
  const screen = async (record, expected, action = 'refresh') => {
    const html = await h.page(pagePath(record), finance)
    const card = html.match(/<section[^>]+aria-labelledby="purse-invoice-heading"[\s\S]+?<\/section>/)?.[0]
    assert.ok(card)
    assert.ok(card.includes(expected))
    assert.ok(card.includes(`/app/do/invoice.purse.${action}`))
    assert.ok(!card.includes('synthetic-supplier-link'))
  }

  await screen(first, 'Ready to submit', 'submit')
  assert.doesNotMatch(await h.page(pagePath(first), accountant), /Submit invoice to Purse/)
  await h.api('invoice.purse.submit', null, payload(first), 401)
  await h.api('invoice.purse.submit', accountant, payload(first), 403)
  assert.doesNotMatch(await h.page(pagePath(foreign), finance), /Submit invoice to Purse/)
  assert.equal((await submit(foreign, 409)).error, 'purse_buyer_mismatch')
  assert.equal((await submit(first, 400, 'https://example.test/supplier/order/PO-101')).error, 'purse_invalid_link')
  assert.equal((await submit(first, 400, `blob:${first.supplier_link}`)).error, 'purse_invalid_link')
  assert.equal((await submit(first, 409, second.supplier_link)).error, 'purse_po_mismatch')
  orders.get('PO-101').closed = true
  assert.equal((await submit(first, 409)).error, 'purse_invoice_access_required')
  orders.get('PO-101').closed = false
  assert.equal(orders.get('PO-101').attempts, 0)

  await Promise.all([
    h.submit('invoice.purse.submit', finance, payload(first), pagePath(first)).then(redirect => assert.equal(redirect.searchParams.get('error'), null)),
    submit(first),
  ])
  assert.ifError(failure)
  assert.equal(orders.get('PO-101').attempts, 1)
  assert.equal(orders.get('PO-101').received.size, 1)
  assert.equal((await submit(first)).status, 'received')
  assert.equal(orders.get('PO-101').attempts, 1)
  assert.equal((await snapshot(second)).purse, undefined)
  orders.get('PO-202').reject = true
  assert.equal((await submit(second, 409)).error, 'purse_submission_rejected')
  assert.equal((await snapshot(second)).purse, undefined)
  await screen(second, 'Ready to submit', 'submit')
  orders.get('PO-202').reject = false
  assert.equal((await submit(second)).status, 'received')
  assert.equal(orders.get('PO-202').attempts, 2)
  assert.equal(orders.get('PO-202').received.size, 1)
  assert.ifError(failure)
  await screen(first, 'Received')

  const refresh = async (record, stage) => {
    const redirect = await h.submit('invoice.purse.refresh', finance, payload(record), pagePath(record))
    assert.equal(redirect.searchParams.get('error'), null)
    assert.equal((await snapshot(record)).purse.status, stage.toLowerCase())
    await screen(record, stage)
  }
  for (const stage of ['Approved', 'Scheduled', 'Paid']) {
    orders.get('PO-101').received.set(first.invoice.number, stage)
    await refresh(first, stage)
    assert.equal((await snapshot(second)).purse.status, 'received')
  }
  assert.equal((await snapshot(first)).balanceCents, 10000, 'Purse status does not write to the Nectar ledger')
  assert.equal((await snapshot(first)).paidCents, 0)
  assert.equal((await snapshot(foreign)).purse, undefined)
  await h.api('invoice.purse.refresh', finance, payload(first, second.supplier_link), 409)
  assert.equal(orders.get('PO-101').attempts, 1)
  await h.assertStorageExcludes(['synthetic-supplier-link', 'synthetic-form-field'])
  console.log('Purse HTTP fixture: issued PDF, scoped access, one submission, and invoice-specific status refresh passed')
} finally {
  await h.close()
  server.close()
  await once(server, 'close')
}
