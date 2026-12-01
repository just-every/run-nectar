import assert from 'node:assert/strict'

// CRM-002: a completed envelope crosses the same authenticated HTTP boundary as
// a signing integration. Only the approver uses a human session.
export async function inkwellOrders(h, owner) {
  const api = (path, body) => h.api(path, owner, body)
  const customer = await api('customer.create', { external_id: 'CEDAR', name: 'Cedar Research', billing_email: 'buyer@example.test' })
  const other = await api('customer.create', { external_id: 'MAPLE', name: 'Maple Research', billing_email: 'buyer@example.test' })
  const agent = { bearer: (await api('credential.issue', { name: 'Inkwell intake', scopes: ['prepare'] })).key }
  const usage = { bearer: (await api('credential.issue', { name: 'Metering only', scopes: ['usage'] })).key }
  const buyer = 'Buyer: Cedar Research (CEDAR).'
  const term = 'Service runs from 2027-01-01 until 2027-03-01, billed monthly in arrears, Net 30.'
  const fee = '§3.2 Two seats at USD 95.00 per seat per month.'
  const text = [buyer, term, fee, 'Signed by buyer and seller.', ''].join('\n')
  const event = {
    type: 'envelope.completed', envelope_id: 'ORDER-27',
    document: { name: 'executed-order.txt', text },
    terms: {
      customer: { external_id: 'CEDAR', quote: buyer },
      catalog: [{ key: 'seats', new_product: { code: 'crm002-seats', name: 'Research seats' }, kind: 'seat', unit_amount: '95', taxable: false, quote: fee }],
      subscription: { external_id: 'cedar-service', start_date: '2027-01-01', end_date: '2027-03-01', quote: term },
      items: [{ key: 'seats', price: 'seats', quantity: 2, from: '2027-01-01', to: '2027-03-01', quote: fee }],
    },
  }
  const deliver = (body = event, who = agent, status = 200) => h.api('inkwell.order.signed', who, body, status)
  const record = (id = customer.id) => api(`customers/${id}`)
  const before = await api('proposals')
  await deliver(event, null, 401)
  await deliver(event, usage, 403)
  await deliver({ ...event, type: 'envelope.sent' }, agent, 400)
  const unknown = structuredClone(event)
  unknown.terms.customer.external_id = 'UNKNOWN'
  await deliver(unknown, agent, 404)
  const invalid = structuredClone(event)
  invalid.terms.items[0].quote = 'Three paid seats.'
  await deliver(invalid, agent, 400)
  assert.deepEqual(await api('proposals'), before)
  assert.deepEqual((await record()).signedOrders, [])

  const deliveries = await Promise.all([deliver(), deliver()])
  const proposal = deliveries[0].id
  assert.equal(deliveries[1].id, proposal)
  assert.deepEqual(deliveries.map(r => r.replayed).sort(), [false, true])
  assert.deepEqual(await deliver(), { id: proposal, customer: customer.id, replayed: true })
  const changed = structuredClone(event)
  changed.document.text += 'Added after signing.'
  await deliver(changed, agent, 409)
  const reassigned = structuredClone(event)
  reassigned.terms.customer.external_id = 'MAPLE'
  await deliver(reassigned, agent, 409)
  assert.deepEqual((await record(other.id)).signedOrders, [])
  assert.equal((await api('proposals')).length, before.length + 1)

  const saved = await api(`proposals/${proposal}`)
  assert.equal(saved.status, 'pending')
  assert.equal(saved.payload.plan.customer.id, customer.id)
  assert.equal(saved.payload.source.execution_reference, 'Inkwell envelope ORDER-27')
  assert.ok(saved.impact.quotes.some(q => q.field === 'items.0' && q.quote === fee))
  assert.deepEqual(saved.impact.periods.map(p => p.calculation.totalCents), [19000, 19000])
  const pending = await record()
  assert.deepEqual(pending.signedOrders, [{ envelope: event.envelope_id, proposal, status: 'pending', name: event.document.name, subscription: null }])
  const customerPage = await h.page(`/app/customers/${customer.id}`, owner)
  assert.ok(customerPage.includes(`href="/app/proposals/${proposal}/source"`))
  assert.ok(customerPage.includes(`href="/app/proposals/${proposal}"`))
  assert.ok((await h.page(`/app/proposals/${proposal}`, owner)).includes(fee))
  const source = await h.raw(`/app/proposals/${proposal}/source`, { cookie: owner })
  assert.equal(await source.text(), text)
  const approve = { proposal, decision: 'approved' }
  await h.api('proposal.decide', agent, approve, 403)
  assert.equal((await record()).subscriptions.length, 0)
  await h.api(`subscriptions/${saved.payload.plan.subscription.id}`, owner, undefined, 404)

  const { subscription } = await api('proposal.decide', approve)
  assert.equal((await deliver()).id, proposal)
  await h.api('proposal.decide', owner, approve, 409)
  const approved = await record()
  assert.deepEqual(approved.subscriptions.map(s => s.id), [subscription])
  assert.deepEqual(approved.signedOrders, [{ ...pending.signedOrders[0], status: 'approved', subscription }])
  assert.equal((await api('proposals')).length, before.length + 1)

  // A reviewer may resolve an ambiguity in a new proposal. The customer still
  // has one document, and its review link follows the human resolution.
  const secondOrder = structuredClone(event)
  secondOrder.envelope_id = 'ORDER-28'
  secondOrder.document.text = text.replace(buyer, 'Buyer: Maple Research (MAPLE).')
  secondOrder.terms.customer = { external_id: 'MAPLE', quote: 'Buyer: Maple Research (MAPLE).' }
  secondOrder.terms.catalog = [{ key: 'seats', existing: saved.payload.plan.prices[0].id, quote: fee }]
  secondOrder.terms.subscription.external_id = 'maple-service'
  secondOrder.terms.ambiguities = [{ issue: 'Confirm the service account.' }]
  const original = await deliver(secondOrder)
  await h.api('proposal.decide', owner, { proposal: original.id, decision: 'approved' }, 409)
  const resolved = await api('setup.resolve', { proposal: original.id, resolution: ['Confirmed by the buyer.'] })
  assert.notEqual(resolved.id, original.id)
  assert.equal((await api(`proposals/${original.id}`)).stale, true)
  assert.deepEqual((await record(other.id)).signedOrders.map(order => order.proposal), [resolved.id])
  assert.equal((await deliver(secondOrder)).id, original.id)
  await h.api('setup.resolve', owner, { proposal: original.id, resolution: ['Try a second review.'] }, 409)
  await api('access.give', { email: 'order-review@example.test', name: 'Order reviewer', role: 'finance' })
  const reviewer = await h.signIn('order-review@example.test', { requested: true })
  const result = await h.api('proposal.decide', reviewer, { proposal: resolved.id, decision: 'approved' })
  const maple = await record(other.id)
  assert.deepEqual(maple.subscriptions.map(s => s.id), [result.subscription])
  assert.deepEqual(maple.signedOrders.map(o => [o.proposal, o.subscription, o.status]), [[resolved.id, result.subscription, 'approved']])
}
