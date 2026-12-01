import assert from 'node:assert/strict'
import { once } from 'node:events'
import { ticketServer } from '../../examples/happytohelp/ticket.mjs'
import { seedPartialInvoice } from './invoice-partial-payments.mjs'

export const harnessOptions = () => ({ localTime: '2026-10-01T18:00:00Z' })

export async function supportContextFlow(h, owner) {
  const api = (path, body) => h.api(path, owner, body)
  const company = async name => (await api('customer.create', {
    name, external_id: name, billing_email: 'private-ap@example.test',
  })).id
  const customer = await company('Juniper'), other = await company('Alder')
  const path = `customers/${customer}/support-context`
  const request = { name: 'HappyToHelp', scopes: ['happytohelp.read'], customer }
  const refusedIssue = async (fields, status) => {
    const response = await h.raw('/api/nectar/credential.issue', { cookie: owner, body: fields })
    assert.equal(response.status, status, 'credential issuance refused')
  }
  await refusedIssue({ ...request, customer: '' }, 400)
  await refusedIssue({ ...request, customer: 'missing' }, 404)
  for (const scope of ['prepare', 'usage']) await refusedIssue({ ...request, scopes: [...request.scopes, scope] }, 400)
  await refusedIssue({ ...request, scopes: ['prepare'] }, 400)

  const accessPage = await h.page('/app/access', owner)
  assert.match(accessPage, /HappyToHelp ticket access/)
  // Issue via the same form that an owner sees. Keep its one-time value out of diagnostics.
  const issued = await h.raw('/app/access/credential', {
    cookie: owner, form: new URLSearchParams({ name: request.name, scopes: request.scopes[0], customer }),
  })
  assert.equal(issued.status, 200)
  const key = (await issued.text()).match(/<code class="secret">([^<]+)<\/code>/)?.[1]
  assert.ok(key, 'Access displayed the credential once')
  const { id } = (await api('credentials')).find(row => row.support_customer_id === customer)
  const who = { bearer: key }
  const context = () => h.api(path, who)
  await h.api(path, undefined, undefined, 401)
  await h.api(`customers/${other}/support-context`, who, undefined, 403)
  for (const route of ['customers', `customers/${customer}`, 'invoices', 'payments']) {
    await h.api(route, who, undefined, 403)
  }
  const spec = await h.api('openapi', who)
  assert.equal(spec.paths['/api/nectar/customers/{id}/support-context'].get.operationId, 'getSupportContext')

  // An integration can safely retry issuance after losing the first response.
  const retryIssue = body => h.raw('/api/nectar/credential.issue', {
    cookie: owner, body, headers: { 'Idempotency-Key': 'ticket-integration-install' },
  })
  const otherRequest = { ...request, customer: other }
  const issuedOther = await retryIssue(otherRequest)
  assert.equal(issuedOther.status, 200)
  const otherKey = await issuedOther.json()
  const replay = await retryIssue(otherRequest)
  assert.equal(replay.status, 200)
  assert.equal(replay.headers.get('idempotent-replayed'), 'true')
  const repeated = await replay.json()
  assert.ok(repeated.id === otherKey.id && repeated.key === otherKey.key, 'retry returns the original credential')
  assert.equal((await retryIssue(request)).status, 409, 'the retry cannot change customer')
  assert.equal((await api('credentials')).filter(row => row.support_customer_id === other).length, 1)
  assert.equal((await h.api(`customers/${other}/support-context`, { bearer: repeated.key })).customer.id, other)
  await h.api(path, { bearer: repeated.key }, undefined, 403)
  await h.assertStorageExcludes([otherKey.key, key])

  const empty = await context()
  assert.deepEqual(empty, { customer: { id: customer, name: 'Juniper', currency: 'USD' }, planItems: [],
    openInvoices: [], outstanding: [{ currency: 'USD', balance_cents: 0 }] })

  const product = (await api('product.create', { code: 'juniper-team', name: 'Juniper Team' })).id
  const price = (await api('price.create', { product, kind: 'flat', unit_amount: '120', nickname: 'Monthly', taxable: false })).id
  const subscribe = async (companyId, start_date) => (await api('subscription.create', { customer: companyId, start_date, price: [price] })).id
  const subscription = await subscribe(customer, '2026-09-01')
  await subscribe(customer, '2026-11-01')
  await subscribe(other, '2026-09-01')

  const invoice = await seedPartialInvoice(h, owner, customer, { amount: '120' })
  const second = await seedPartialInvoice(h, owner, customer, { amount: '30' })
  await seedPartialInvoice(h, owner, customer, { amount: '500', issue: false })
  await seedPartialInvoice(h, owner, other, { amount: '700' })
  const first = await context()
  assert.deepEqual(first.planItems, [{ subscription_id: subscription, product: 'Juniper Team', price: 'Monthly', quantity: 1 }])
  assert.deepEqual(first.openInvoices, [invoice, second].map(row => ({
    number: row.number, due_date: row.due_date, currency: 'USD', total_cents: row.total_cents, balance_cents: row.total_cents,
  })))
  assert.deepEqual(first.outstanding, [{ currency: 'USD', balance_cents: 15000 }])
  const cash = await api('payment.record', { customer, amount: '150', received_on: '2026-09-30', method: 'check', reference: 'HT-1042' })
  const allocation = { payment: cash.payment, invoice: invoice.id, amount: '45' }
  await h.api('payment.allocate', who, allocation, 403)
  await h.api('credit.issue', who, { invoice: invoice.id, amount: '1', reason: 'Ticket correction' }, 403)
  assert.deepEqual(await context(), first, 'unallocated cash and denied writes leave the amount owed unchanged')

  const ticket = ticketServer({ origin: h.origin, customer, credential: key })
  ticket.listen(0, '127.0.0.1')
  try {
    await once(ticket, 'listening')
    const address = `http://127.0.0.1:${ticket.address().port}/tickets/HT-1042`
    const readTicket = async () => {
      const response = await fetch(address)
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('cache-control'), 'no-store')
      const html = await response.text()
      assert.ok(!html.includes(key), 'the server keeps its credential private')
      assert.match(html, /Did our payment arrive\?/)
      return html
    }
    const original = await readTicket()
    assert.match(original, /Juniper Team · Monthly/)
    assert.match(original, /USD\s+150\.00/)
    assert.ok(original.includes(second.number))
    await api('payment.allocate', { ...allocation, invoice: second.id, amount: '30' })
    await api('payment.allocate', allocation)
    const partial = await context()
    assert.deepEqual(partial.openInvoices, [{ ...first.openInvoices[0], balance_cents: 7500 }])
    assert.deepEqual(partial.outstanding, [{ currency: 'USD', balance_cents: 7500 }])
    const updated = await readTicket()
    assert.match(updated, /USD\s+75\.00/)
    assert.ok(updated.includes(invoice.number) && !updated.includes(second.number), 'only the unpaid invoice remains')
    await api('payment.allocate', { ...allocation, amount: '75' })
    assert.match(await readTicket(), /No open invoices/)
    assert.deepEqual((await context()).outstanding, [{ currency: 'USD', balance_cents: 0 }])

    await h.submit('credential.revoke', owner, { key: id }, '/app/access')
    assert.equal((await h.api(path, who, undefined, 401)).error, 'invalid_credential')
    await h.api('openapi', who, undefined, 401)
    assert.equal((await h.api(`customers/${other}/support-context`, { bearer: repeated.key })).customer.id, other)
    const revoked = await readTicket()
    assert.match(revoked, /Billing context unavailable/)
    assert.doesNotMatch(revoked, /Juniper|USD/)
  } finally {
    await new Promise(resolve => ticket.close(resolve))
  }
  console.log('INT-002 ticket shows plan, open invoices and allocated balance; customer isolation, write refusal and revocation passed')
}
