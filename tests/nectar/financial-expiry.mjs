// Continue a real billing journey from the owner's approved erasure. The
// ordinary group comes due one day later, while the third stays in custody.
import assert from 'node:assert/strict'

export async function approveExpiry(h, owner, customer) {
  const { id: request } = await h.api('erasure.request', owner, { customer })
  const link = h.mails.at(-1).text.match(/https?:\/\/[^\s"<]+\/erase\/[a-f0-9]{64}/)[0]
  assert.equal((await h.raw(new URL(link).pathname, { form: new URLSearchParams({ confirm: 'yes' }) })).status, 200)
  return (await h.api('erasure.approve', owner, { request, confirm: true })).receipt
}

export async function expireAlongsidePeers(h, owner, { receipt, peerInvoice, ordinaryDate, laterDate, denied }) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  const rows = async (sql, ...params) => (await h.database.prepare(sql).bind(...params).all()).results
  const request = async id => (await api('erasures')).find(row => row.id === id)
  const bill = async (name, date) => {
    const { id: customer } = await api('customer.create', {
      external_id: 'expiry-' + name, name: 'Cedar ' + name, billing_email: name + '@cedar.example',
    })
    const { charge } = await api('charge.add', { customer, amount: '45', description: 'Service', taxable: false, effective_date: date })
    const { id: invoice } = await api('invoice.manual', { customer, charges: [charge], service_date: date })
    await api('invoice.approve', { invoice, acknowledge: true })
    await api('invoice.finalise', { invoice, issue_date: date })
    return { invoice, receipt: await approveExpiry(h, owner, customer) }
  }
  const ordinary = await bill('ordinary', ordinaryDate)
  await h.advanceClock(laterDate + 'T16:00:00Z')
  const later = await bill('later', laterDate)
  const at = day => day + 'T00:00:00Z' // Both journeys use UTC.
  const due = Date.parse(at(receipt.retained.until))
  assert.equal(Date.parse(at(ordinary.receipt.retained.until)), due + 86400000)
  assert.ok(later.receipt.retained.until > ordinary.receipt.retained.until)
  await h.advanceClock(new Date(due - 1000).toISOString())
  assert.deepEqual((await api('erasure.purge', {})).removed, [])
  const controls = async () => ({
    business: await api('business'), peer: await api('invoices/' + peerInvoice),
    later: await api('invoices/' + later.invoice), receipt: await request(later.receipt.request),
    settings: await rows('SELECT * FROM nc_prepaid_refund_mail_settings'),
    retries: await rows('SELECT * FROM nc_retry_selection_generation'),
    otherChanges: await rows('SELECT * FROM nc_plan_changes WHERE customer_id<>? ORDER BY id', receipt.customer),
    otherCredits: await rows('SELECT * FROM nc_credit_notes WHERE customer_id<>? ORDER BY id', receipt.customer),
  })
  const untouched = await controls()
  const snapshot = async () => Promise.all([
    'nc_erasure_requests', 'nc_erasure_financial', 'nc_invoices', 'nc_incumbent_invoices', 'nc_credit_notes',
    'nc_plan_changes', 'nc_numbering_sources', 'nc_privacy_generation', 'nc_privacy_context', 'nc_audit',
  ].map(table => rows('SELECT * FROM ' + table + ' ORDER BY rowid')))
  const before = await snapshot()
  await h.advanceClock(at(receipt.retained.until))
  await h.api('erasure.purge', denied, {}, 403)
  await h.rejectAudit('erasure.financial.remove')
  try { await api('erasure.purge', {}, 500) } finally { await h.rejectAudit(null) }
  assert.deepEqual(await snapshot(), before, 'A failed removal audit rolls back links, records, receipts and privacy state')

  await h.advanceClock(at(ordinary.receipt.retained.until))
  const dueRequests = [receipt.request, ordinary.receipt.request]
  const mails = h.mails.length
  assert.deepEqual((await api('erasure.purge', {})).removed.sort(), dueRequests.sort())
  assert.deepEqual((await api('erasure.purge', {})).removed, [])
  assert.equal(h.mails.length, mails)
  assert.deepEqual(await controls(), untouched)
  assert.deepEqual(await rows('PRAGMA foreign_key_check'), [])
  assert.deepEqual(await rows('SELECT * FROM nc_privacy_context'), [])
  await api('invoices/' + ordinary.invoice, undefined, 404)
  for (const id of dueRequests) {
    assert.deepEqual(await rows('SELECT 1 FROM nc_erasure_financial WHERE request_id=?', id), [])
    const saved = await request(id)
    const { removal } = JSON.parse(saved.receipt_json)
    assert.equal(removal.at, saved.purged_at)
    assert.equal(removal.retainedLegalIdentityRemoved, true)
    const audit = (await api('audit')).filter(row => row.action === 'erasure.financial.remove' && row.subject === id)
    assert.equal(audit.length, 1)
    assert.deepEqual(JSON.parse(audit[0].detail), removal)
  }
  return JSON.parse((await request(receipt.request)).receipt_json).removal
}
