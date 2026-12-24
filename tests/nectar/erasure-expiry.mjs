// Continue the paid-credit correction journey with two independent sets of
// books. All business changes go through the built Worker's public doors.
import assert from 'node:assert/strict'
import { totp } from './mfa.mjs'
import { configureNotices } from './prepaid-refund-intake.mjs'

export async function correctionExpiry(h, owner, finance, { customer, request, purchase, issued }) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  const row = (sql, ...params) => h.database.prepare(sql).bind(...params).first()
  const bill = async (suffix, date) => {
    const customer = (await api('customer.create', { external_id: 'expiry-' + suffix, name: 'Cedar ' + suffix, billing_email: suffix + '@cedar.example' })).id
    const { charge } = await api('charge.add', { customer, amount: '45', description: 'Maintenance', taxable: false, effective_date: date })
    const { id: invoice } = await api('invoice.manual', { customer, charges: [charge], service_date: date })
    await api('invoice.approve', { invoice, acknowledge: true })
    await api('invoice.finalise', { invoice, issue_date: date })
    const { payment } = await api('payment.record', { customer, amount: '45', received_on: date, method: 'bank_transfer', reference: 'receipt-' + suffix })
    await api('payment.allocate', { invoice, payment, amount: '45' })
    return { customer, invoice }
  }
  const erase = async customer => {
    const { id } = await api('erasure.request', { customer })
    const path = new URL(h.mails.at(-1).text.match(/https?:\/\/[^\s"<]+\/erase\/[a-f0-9]{64}/)[0]).pathname
    assert.equal((await h.raw(path, { form: new URLSearchParams({ confirm: 'yes' }) })).status, 200)
    return (await api('erasure.approve', { request: id, confirm: true })).receipt
  }
  const receipt = async id => JSON.parse((await api('erasures')).find(r => r.id === id).receipt_json)
  const generation = async table => (await row(`SELECT value FROM ${table} WHERE id=1`))?.value
  const counts = async () => {
    const tables = (await h.database.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name GLOB 'nc_*'").all()).results
    const counts = await h.database.batch(tables.map(({ name }) => h.database.prepare(`SELECT COUNT(*) AS n FROM "${name}"`)))
    return Object.fromEntries(tables.map(({ name }, i) => [name, counts[i].results[0].n]))
  }

  assert.equal((await receipt(request)).retained.until, '2033-03-01')
  const peer = await bill('continuing', '2026-02-20')
  const notices = await configureNotices(h, owner, { refunded: 'processor', failed: 'off' })
  await h.advanceClock('2028-02-29T19:00:00Z')
  const factor = await api('mfa.totp.start', {})
  await api('mfa.totp.confirm', { factor: factor.factor, code: totp(factor.secret, Date.parse('2028-02-29T19:00:00Z')) })
  await api('retry.policy.configure', { max_attempts: 3, window_days: 7, confirm: true })
  const later = await bill('later', '2028-02-29'), laterReceipt = await erase(later.customer)
  assert.equal(laterReceipt.retained.until, '2035-02-28', 'The seventh anniversary clamps to the last local day of February')

  await h.advanceClock('2033-03-01T07:59:59Z')
  assert.deepEqual((await api('erasure.purge', {})).removed, [], 'Still February in Los Angeles')
  for (const id of [purchase, ...issued.map(i => i.id)]) {
    const invoice = await api('invoices/' + id)
    assert.equal(invoice.retainedFinancial.retain_until, '2033-03-01')
    assert.equal(invoice.retainedFinancial.legal_name, 'Synthetic prepaid correction LLC')
  }

  await h.advanceClock('2033-03-02T18:00:00Z')
  await h.api('erasure.purge', finance, {}, 403)
  const controls = async () => ({
    business: await api('business'), peer: await api('customers/' + peer.customer), peerInvoice: await api('invoices/' + peer.invoice),
    retained: await api('invoices/' + later.invoice), receipt: await receipt(laterReceipt.request),
  })
  const untouched = await controls(), before = await counts()
  const privacy = await generation('nc_privacy_generation'), retries = await generation('nc_retry_selection_generation')
  assert.ok(Number.isInteger(privacy) && retries > 0)
  assert.ok(await row('SELECT 1 FROM nc_usage_replays WHERE customer_id=? AND id=1', customer))
  const mails = h.mails.length
  assert.deepEqual((await api('erasure.purge', {})).removed, [request])
  assert.deepEqual((await api('erasure.purge', {})).removed, [])
  assert.equal(h.mails.length, mails)
  assert.deepEqual(await controls(), untouched)
  assert.deepEqual(await api('prepaid/refund-notices'), notices)
  assert.equal(await generation('nc_retry_selection_generation'), retries)
  assert.ok(await generation('nc_privacy_generation') > privacy)
  assert.equal(await row('SELECT 1 FROM nc_erased_records WHERE record_id=?', '1'), null, 'A replay sequence is local to its table')

  const expected = {
    nc_usage_corrections: 2, nc_usage_replays: 3, nc_usage_voids: 2, nc_usage_correction_mail: 2, nc_usage_events: 3,
    nc_prepaid_corrections: 2, nc_prepaid_ledger: 5, nc_prepaid_grants: 1, nc_prepaid_requests: 1, nc_prepaid_funding_intents: 1,
    nc_invoices: 3, nc_invoice_lines: 5, nc_credit_notes: 2, nc_payments: 1, nc_payment_receipts: 1, nc_allocations: 1,
    nc_revenue_entries: 4, nc_revenue_schedules: 5, nc_revenue_credits: 2,
  }
  const after = await counts(), lost = {}
  for (const [kind, n] of Object.entries(before)) if (after[kind] < n) lost[kind] = n - after[kind]
  assert.deepEqual(lost, { ...expected, nc_erasure_financial: 6 }, 'Only the issued history and its retained exceptions disappear')
  const { removal } = await receipt(request)
  assert.deepEqual(Object.fromEntries(removal.records.map(r => [r.kind, r.records])), expected)
  assert.equal(removal.retainedLegalIdentityRemoved, true)
  assert.equal(await row('SELECT 1 FROM nc_erasure_financial WHERE request_id=?', request), null)
  assert.ok(await row("SELECT 1 FROM nc_usage_corrections WHERE customer_id=? AND status='rejected'", customer))
  assert.ok(await row('SELECT 1 FROM nc_usage_events WHERE customer_id=? AND invoice_id IS NULL', customer))
  assert.ok(await row("SELECT 1 FROM nc_prepaid_grants WHERE customer_id=? AND source='promotion'", customer))
  for (const id of [purchase, ...issued.map(i => i.id)]) await api('invoices/' + id, undefined, 404)
  const audit = (await api('audit')).filter(r => r.action === 'erasure.financial.remove' && r.subject === request)
  assert.equal(audit.length, 1)
  assert.ok(!JSON.stringify([audit, removal]).includes('Synthetic prepaid correction'))
  await h.assertStorageExcludes(['synthetic-nectar-352@example.test', 'Synthetic prepaid correction LLC'])

  await h.advanceClock('2035-02-28T07:59:59Z')
  assert.deepEqual((await api('erasure.purge', {})).removed, [])
  await h.advanceClock('2035-02-28T08:00:00Z')
  assert.deepEqual((await api('erasure.purge', {})).removed, [laterReceipt.request])
  await api('invoices/' + later.invoice, undefined, 404)
  const fresh = await bill('subsequent', '2035-02-28'), next = await erase(fresh.customer)
  assert.equal(next.retained.until, '2042-02-28')
  assert.equal((await api('invoices/' + fresh.invoice)).retainedFinancial.legal_name, 'Cedar subsequent')
  assert.deepEqual((await api('erasure.purge', {})).removed, [])
  assert.deepEqual(await api('invoices/' + peer.invoice), untouched.peerInvoice)
  assert.deepEqual(await api('prepaid/refund-notices'), notices)
}
