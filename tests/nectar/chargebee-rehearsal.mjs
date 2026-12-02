import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from '@playwright/test'
import { file } from './harness.mjs'

export const businessTimezone = 'America/New_York'
export const harnessOptions = () => ({ assets: true })
const fixture = name => readFile(new URL(`../fixtures/chargebee/${name}`, import.meta.url))
const expected = {
  customers: [242, 240, 2],
  items: [4, 4, 0],
  item_prices: [5, 3, 2],
  subscriptions: [241, 238, 3],
  invoices: [481, 479, 2],
  credit_notes: [16, 16, 0],
  transactions: [447, 446, 1],
  coupons: [1, 0, 1],
  unbilled_charges: [6, 0, 6],
  usages: [8, 0, 8],
}
const storage = {
  customers: ['nc_customers', "origin='import'"],
  items: ['nc_products', "origin='import'"],
  item_prices: ['nc_prices', "origin='import'"],
  subscriptions: ['nc_subscriptions', "origin='import'"],
  invoices: ['nc_incumbent_invoices', "provider='chargebee' AND document_kind='invoice'"],
  credit_notes: ['nc_incumbent_invoices', "provider='chargebee' AND document_kind='credit-note'"],
  transactions: ['nc_incumbent_history', "provider='chargebee'"],
  coupons: ['nc_amendments', "origin='import'"],
  unbilled_charges: ['nc_charges', '1=1'],
  usages: ['nc_usage_events', '1=1'],
}
const day = seconds => new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeZone: businessTimezone }).format(new Date(seconds * 1000))
const displayDay = value => new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${value}T00:00:00Z`))
const money = cents => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', currencyDisplay: 'code' }).format(cents / 100).replaceAll('\u00a0', ' ')

async function completedMove(api, upload, fingerprint) {
  const result = await api('import.apply', { ...upload, fingerprint })
  let job = result
  let resumes = 0
  while (job.state === 'applying' && resumes < 50) {
    job = await api('import.job', { job: result.job, action: 'resume' })
    resumes++
  }
  assert.equal(job.state, 'completed')
  return { id: result.job, resumes }
}

export async function chargebeeRehearsalFlow(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  await h.advanceClock('2026-12-02T12:00:00Z')
  const files = await Promise.all(['manifest', ...Object.keys(expected)].map(async name =>
    [name, file(`${name}.json`, await fixture(`${name}.json`), 'application/json')]))
  const upload = { source: 'chargebee', ...Object.fromEntries(files) }
  const rows = async sql => (await h.database.prepare(sql).all()).results
  const snapshot = async () => Object.fromEntries(await Promise.all(Object.entries(storage).map(async ([entity, [table, where]]) =>
    [entity, await rows(`SELECT * FROM ${table} WHERE ${where} ORDER BY id`)])))
  const sideEffects = async () => ({
    sent: h.mails.length,
    ...((await rows(`SELECT (SELECT COUNT(*) FROM oa_operators) AS operators,
      (SELECT COUNT(*) FROM nc_members) AS members, (SELECT COUNT(*) FROM nc_notices) AS notices,
      (SELECT COUNT(*) FROM rer_mail_development_outbox) AS outbox,
      (SELECT COUNT(*) FROM nc_invoices) AS native_invoices, (SELECT COUNT(*) FROM nc_payments) AS native_payments`))[0]),
  })
  const before = await sideEffects()
  const invalidZone = JSON.parse(await fixture('manifest.json'))
  invalidZone.timezone = 'UTC'
  assert.equal((await api('import.preview', { ...upload, manifest: file('manifest.json', JSON.stringify(invalidZone)) }, 422)).error,
    'chargebee_business_timezone_mismatch')
  const started = performance.now()
  const preview = await api('import.preview', upload)
  const previewMs = Math.round(performance.now() - started)
  assert.deepEqual(Object.fromEntries(preview.receipt.map(row => [row.file, [row.input, row.carried, row.notCarried]])), expected)
  for (const [entity, [, , refused]] of Object.entries(expected)) {
    const reasons = preview.rejected.filter(row => row.location.startsWith(`${entity}.json #`))
    assert.equal(reasons.length, refused)
    assert.ok(reasons.every(row => row.reason))
  }
  assert.ok(preview.rejected.some(row => row.reason.includes('identical duplicate')))
  assert.ok(preview.rejected.some(row => row.reason.includes('deleted in Chargebee')))
  assert.ok(preview.rejected.some(row => row.reason.includes('contract price overrides')))
  assert.ok(preview.rejected.some(row => row.reason.includes('metered item price')))
  assert.ok(preview.rejected.some(row => row.reason === 'usage has no valid stable source ID'))
  assert.ok(preview.attention.some(row => row.reason.includes('meta_data')))
  assert.doesNotMatch(JSON.stringify(preview.attention), /files\.example\.com|Approved after/)
  assert.ok(Object.values(await snapshot()).every(records => records.length === 0))
  assert.equal((await rows('SELECT id FROM ik_jobs')).length, 0)

  const load = performance.now()
  const move = await completedMove(api, upload, preview.fingerprint)
  const applyMs = Math.round(performance.now() - load)
  const after = await snapshot()
  for (const [entity, [, carried]] of Object.entries(expected)) assert.equal(after[entity].length, carried, entity)
  assert.equal(after.items.find(row => row.provider_ref === 'legacy').status, 'archived')
  assert.equal(after.item_prices.find(row => row.provider_ref === 'legacy-USD-monthly').status, 'retired')
  const log = () => rows("SELECT id,state,checkpoint,fence FROM ik_jobs UNION ALL SELECT CAST(seq AS TEXT),action,0,0 FROM nc_audit ORDER BY 1,2")
  const firstLog = await log()
  const replayStart = performance.now()
  const replay = await api('import.preview', upload)
  assert.equal(replay.fingerprint, preview.fingerprint)
  assert.deepEqual(replay.receipt, preview.receipt)
  assert.ok(replay.mapped.every(row => row.existing))
  assert.deepEqual(await api('import.apply', { ...upload, fingerprint: replay.fingerprint }), { job: move.id, state: 'completed' })
  const replayMs = Math.round(performance.now() - replayStart)
  assert.deepEqual(await snapshot(), after)
  assert.deepEqual(await log(), firstLog)
  assert.deepEqual(await sideEffects(), before)

  const customers = await api('customers')
  const customer = customers.find(row => row.external_id === 'chargebee:cedar-robotics:cedar-cus-0001')
  assert.equal(customer.name, 'Atelier Lumière 合同会社')
  const view = await api(`customers/${customer.id}`)
  assert.equal(view.address, '55 Rue du Marché, Bâtiment “C”, New York, New York, 10001, US')
  assert.equal(view.billing_email, 'accounts+0001@example.com')
  assert.equal(view.subscriptions[0].billing_mode, 'shadow')
  assert.equal(view.subscriptions[0].anchor_day, 1)
  assert.equal(view.incumbentHistory.records.filter(row => row.kind === 'payment').length, 2)
  assert.equal(view.incumbentHistory.records.find(row => row.kind === 'refund').amount_cents, 500)

  const [invoices, credits] = await Promise.all(['invoices', 'credit_notes'].map(async name => JSON.parse(await fixture(`${name}.json`)).list))
  const sampled = [...new Map([...invoices, ...credits].map(entry => entry.invoice ?? entry.credit_note)
    .filter(row => !row.deleted && row.customer_id === 'cedar-cus-0001').map(row => [row.id, row])).values()]
  assert.equal(sampled.length, 5)
  const originalFacts = source => ({
    number: source.id,
    document_kind: source.reference_invoice_id ? 'credit-note' : 'invoice',
    currency: 'usd',
    status: { paid: 'paid', payment_due: 'open', voided: 'void', refunded: 'issued' }[source.status],
    issue_date: day(source.date),
    due_date: source.due_date ? day(source.due_date) : null,
    total_cents: source.total, tax_cents: source.reference_invoice_id ? source.taxes.reduce((sum, tax) => sum + tax.amount, 0) : source.tax,
    paid_cents: source.amount_paid ?? 0, remaining_cents: source.amount_due ?? 0,
  })
  await api('portal.configure', { hosts: [h.origin], parents: [h.origin] })
  const issue = customer => api('portal.session.issue', { customer, origin: h.origin, audience: 'hosted' })
  const customerSession = await issue(customer.id)
  const portalPath = (path, session) => `${path}?session=${encodeURIComponent(session.token)}`
  const portalData = async session => {
    const response = await h.raw(portalPath('/portal/data', session))
    assert.equal(response.status, 200)
    return response.json()
  }
  const data = await portalData(customerSession)
  assert.equal(data.customer.name, customer.name)
  const peer = customers.find(row => row.external_id === 'chargebee:cedar-robotics:cedar-cus-0002')
  const peerDocuments = [...invoices, ...credits].map(entry => entry.invoice ?? entry.credit_note)
    .filter(row => !row.deleted && row.customer_id === 'cedar-cus-0002').map(originalFacts)
  const byNumber = (a, b) => a.number.localeCompare(b.number)
  assert.ok(peerDocuments.length > 0)
  assert.deepEqual((await portalData(await issue(peer.id))).chargebeeHistory.sort(byNumber), peerDocuments.sort(byNumber))
  assert.equal((await h.raw('/portal/data')).status, 401)
  for (const source of sampled) {
    const facts = originalFacts(source)
    const operatorRecord = view.incumbentHistory.documents.find(row => row.number === source.id)
    assert.deepEqual(Object.fromEntries(Object.keys(facts).map(key => [key, operatorRecord[key]])), facts)
    assert.deepEqual(data.chargebeeHistory.find(row => row.number === source.id), facts)
    if (!source.reference_invoice_id) {
      assert.deepEqual(operatorRecord.lines.map(line => [line.source_id, line.quantity, line.unit_amount_cents, line.amount_cents, line.period_start]),
        source.line_items.map(line => [line.id, line.quantity, line.unit_amount, line.amount, day(line.date_from)]))
    }
  }
  assert.deepEqual(await sideEffects(), before)

  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] })
  try {
    const operator = await browser.newContext()
    await operator.addCookies(owner.split('; ').map(pair => {
      const split = pair.indexOf('=')
      return { name: pair.slice(0, split), value: pair.slice(split + 1), url: h.origin }
    }))
    const operatorPage = await operator.newPage()
    assert.equal((await operatorPage.goto(`${h.origin}/app/customers/${customer.id}`)).status(), 200)
    const customerPage = await browser.newPage({ viewport: { width: 390, height: 844 } })
    let portalResponse
    try { portalResponse = await customerPage.goto(h.origin + portalPath('/portal', customerSession)) }
    catch { assert.fail('Customer billing history could not be opened') }
    assert.equal(portalResponse?.status(), 200)
    for (const source of sampled) {
      const facts = originalFacts(source)
      const label = `${facts.document_kind === 'credit-note' ? 'Credit note' : 'Invoice'} ${source.id}`
      const article = page => page.locator('article').filter({ has: page.getByRole('heading', { name: label, exact: true }) })
      assert.equal(await article(operatorPage).count(), 1)
      assert.ok((await article(operatorPage).innerText()).includes(facts.status))
      const customerText = await article(customerPage).innerText()
      for (const value of [displayDay(facts.issue_date), money(facts.total_cents), money(facts.tax_cents), ...(facts.due_date ? [displayDay(facts.due_date)] : []), ...(facts.document_kind === 'invoice' ? [money(facts.paid_cents), money(facts.remaining_cents)] : [])]) {
        assert.ok(customerText.includes(value), `${source.id} displays ${value}`)
      }
    }
    assert.equal(await customerPage.locator('#chargebee-history').count(), 1)
    assert.ok(await customerPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  } finally { await browser.close() }
  console.log('CHARGEBEE COUNTS', JSON.stringify(preview.receipt))
  console.log('CHARGEBEE TIMINGS ms', JSON.stringify({ preview: previewMs, apply: applyMs, replay: replayMs, resumes: move.resumes }))
  console.log('CHARGEBEE SPOT CHECKS', sampled.map(row => row.id).join(' '))
}

export async function chargebeeCustomerDownloadFlow(h, owner) {
  const csv = await fixture('cedar-customers.csv')
  const api = (path, body, status) => h.api(path, owner, body, status)
  const upload = { source: 'chargebee', chargebee_customers: file('Customers.csv', csv, 'text/csv') }
  const preview = await api('import.preview', upload)
  assert.deepEqual(preview.receipt, [{ file: 'Customers.csv', input: 240, carried: 240, notCarried: 0 }])
  await api('import.preview', { ...upload, customers: file('customers.json', await fixture('customers.json')) }, 400)
  assert.equal((await api('customers')).length, 0)
  await completedMove(api, upload, preview.fingerprint)
  const customers = await api('customers')
  assert.equal(customers.length, 240)
  assert.equal(customers.find(row => row.external_id === 'chargebee:cedar-cus-0001').name, 'Atelier Lumière 合同会社')
  await completedMove(api, upload, preview.fingerprint)
  assert.deepEqual(await api('customers'), customers)
  assert.equal(h.mails.length, 1, 'only the initial local owner sign-in message was generated')
  console.log('CHARGEBEE CUSTOMER CSV COUNTS 240 / 240 / 0')
}
