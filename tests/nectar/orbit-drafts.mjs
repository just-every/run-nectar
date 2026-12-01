import assert from 'node:assert/strict'
import { harness } from './harness.mjs'
import { applyPolicy } from './policy-helper.mjs'

const h = await harness({ localTime: '2034-10-01T18:00:00Z' })
try {
  assert.equal((await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Nectar Owner' } })).status, 303)
  const owner = await h.signIn('owner@example.test')
  await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
  const api = (action, body, status) => h.api(action, owner, body, status)
  await api('business.configure', { legal_name: 'Orbit billing journey', timezone: 'UTC', invoice_prefix: 'ORB', payment_terms_days: 30 })
  await applyPolicy(h, owner, 'tax.declare', { tax_jurisdiction: 'CA', tax_mode: 'no_tax', tax_note: 'Synthetic Orbit billing journey' })
  await api('tax.review', { revision: (await api('business')).revision })
  for (const role of ['finance', 'accountant']) {
    await api('access.give', { role, name: role, email: `${role}@orbit.example.test` })
  }
  const finance = await h.signIn('finance@orbit.example.test', { requested: true })
  const accountant = await h.signIn('accountant@orbit.example.test', { requested: true })
  const customerExternal = 'orbit-account-synthetic-1'
  const email = 'billing@orbit.example.test'
  const { id: customer } = await api('customer.create', { external_id: customerExternal, name: 'Orbit Test Customer', billing_email: email })
  const { id: product } = await api('product.create', { code: 'orbit-seats', name: 'Orbit seat plan' })
  const { id: price } = await api('price.create', { product, kind: 'seat', unit_amount: '25.50', taxable: false, nickname: 'Quoted seat rate' })
  const { id: replacementProduct } = await api('product.create', { code: 'orbit-replacement', name: 'Replacement plan' })
  const { id: replacement } = await api('price.create', { product: replacementProduct, kind: 'seat', unit_amount: '40', taxable: false })
  const mapping = { product_code: 'orbit-seat-sku', won_stage: 'closed-won-sales', price }
  assert.equal((await h.api('orbit.mapping.save', finance, mapping, 403)).error, 'owner_required')
  assert.match(await h.page('/app/proposals', owner), /href="\/app\/orbit-drafts"/)
  assert.match(await h.page('/app/orbit-drafts', owner), /Orbit won stage/)
  assert.equal((await h.submit('orbit.mapping.save', owner, mapping, '/app/orbit-drafts')).searchParams.get('notice'), 'Saved.')
  assert.match(await h.page('/app/orbit-drafts', owner), /Quoted seat rate/)
  await api('credential.issue', { name: 'Mixed scopes', scopes: ['orbit', 'prepare'] }, 400)
  const credential = await api('credential.issue', { name: 'Orbit workflow', scopes: ['orbit'] })
  const orbit = { bearer: credential.key }
  const receive = (body, status) => h.api('orbit.deal.receive', orbit, body, status)
  const quote = {
    deal_id: 'orbit-deal-synthetic-1', stage: mapping.won_stage, product_code: mapping.product_code,
    customer_external_id: customerExternal, quantity: 3, term_months: 12, start_date: '2034-08-01',
  }
  await h.api('orbit.deal.receive', undefined, quote, 401)
  await api('orbit.deal.receive', quote, 403)
  await h.api('orbit-drafts', orbit, undefined, 403)
  assert.deepEqual(await receive({ deal_id: quote.deal_id, stage: 'negotiation', product_code: quote.product_code }), { ignored: true })
  assert.deepEqual(await api('orbit-drafts'), [])
  assert.equal((await receive({ ...quote, product_code: 'unmapped' }, 409)).error, 'orbit_product_unmapped')
  assert.equal((await receive({ ...quote, customer_external_id: 'unknown' }, 404)).error, 'customer_not_found')

  const deliveries = await Promise.all([receive(quote), receive(quote)])
  const draft = deliveries[0].id
  assert.equal(deliveries[1].id, draft)
  assert.deepEqual(deliveries.map(result => result.replayed).sort(), [false, true])
  assert.deepEqual(await receive(quote), { id: draft, replayed: true })
  assert.equal((await receive({ ...quote, quantity: 4 }, 409)).error, 'orbit_deal_changed')
  assert.deepEqual((await api('orbit-drafts')).map(row => row.id), [draft])
  const saved = await api(`orbit-drafts/${draft}`)
  assert.deepEqual([saved.deal_ref, saved.customer_id, saved.price_id, saved.quantity, saved.term_months, saved.start_date, saved.subscription_id],
    [quote.deal_id, customer, price, 3, 12, '2034-08-01', null])
  assert.match(await h.page('/app', finance), /Orbit subscription draft awaiting approval/)
  const path = `/app/orbit-drafts/${draft}`
  const form = await h.page(path, finance)
  assert.match(form, /Quoted seat rate/)
  assert.match(form, /name="quantity" value="3"/)
  assert.match(form, /name="start_date" value="2034-08-01"/)
  assert.doesNotMatch(await h.page(path, accountant), /Approve subscription/)
  assert.deepEqual((await api(`customers/${customer}`)).subscriptions, [])
  const prepare = async period => (await api(`runs/${(await api('billrun.prepare', { period })).id}`)).invoices
  assert.deepEqual(await prepare('2034-08'), [])
  assert.deepEqual(await prepare('2034-09'), [])

  const approved = { quantity: 5, term_months: 1, start_date: '2034-09-01' }
  const confirm = { draft, ...approved }
  await h.api('orbit.draft.approve', orbit, confirm, 403)
  await h.api('orbit.draft.approve', accountant, confirm, 403)
  await h.api('orbit.draft.approve', finance, { ...confirm, term_months: 2 }, 400)
  // A later mapping applies to future deals. The original quote keeps its price version.
  await api('orbit.mapping.save', { ...mapping, price: replacement })
  await h.rejectAudit('orbit.draft.approve')
  await h.api('orbit.draft.approve', finance, confirm, 500)
  await h.rejectAudit(null)
  assert.deepEqual((await api(`customers/${customer}`)).subscriptions, [])
  const approvals = await Promise.all([h.submit('orbit.draft.approve', finance, confirm, path), h.submit('orbit.draft.approve', finance, confirm, path)])
  assert.equal(approvals.filter(result => result.searchParams.get('notice') === 'Saved.').length, 1)
  assert.equal(approvals.filter(result => result.searchParams.get('error') === 'orbit_draft_already_approved').length, 1)
  const decision = await api(`orbit-drafts/${draft}`)
  assert.deepEqual(decision.approved_terms, approved)
  assert.equal(decision.approved_by, 'finance@orbit.example.test')
  assert.match(await h.page(path, finance), new RegExp(`/app/subscriptions/${decision.subscription_id}`))
  assert.deepEqual(await receive(quote), { id: draft, replayed: true })
  const [subscription] = (await api(`customers/${customer}`)).subscriptions
  assert.deepEqual([subscription.id, subscription.start_date, subscription.contract_term_months, subscription.contract_end_date],
    [decision.subscription_id, '2034-09-01', 1, '2034-10-01'])
  assert.deepEqual(await prepare('2034-08'), [])
  const invoices = await prepare('2034-09')
  assert.equal(invoices.length, 1)
  const invoice = invoices[0].id
  await h.api('invoice.approve', finance, { invoice, acknowledge: true })
  await h.api('invoice.finalise', finance, { invoice, issue_date: '2034-10-01' })
  const issued = await api(`invoices/${invoice}`)
  assert.deepEqual([issued.status, issued.subscription_id, issued.period_start, issued.period_end, issued.total_cents],
    ['issued', subscription.id, '2034-09-01', '2034-10-01', 12750])
  assert.deepEqual(issued.lines.map(line => [line.price_id, String(line.quantity), line.amount_cents]), [[price, '5', 12750]])
  assert.deepEqual(await prepare('2034-10'), [], 'the approved one-month term has ended')
  assert.deepEqual((await api('audit')).filter(row => row.subject === draft).map(row => row.action),
    ['orbit.draft.approve', 'orbit.draft.receive'])

  const erase = await api('erasure.request', { customer })
  const mail = h.mails.findLast(message => [message.to].flat().includes(email))
  const verify = new URL(`${mail.text ?? ''} ${mail.html ?? ''}`.match(/https?:\/\/[^\s"<]+\/erase\/[a-f0-9]{64}/)[0])
  assert.equal((await h.raw(verify.pathname, { form: new URLSearchParams({ confirm: 'yes' }) })).status, 200)
  await api('erasure.approve', { request: erase.id, confirm: true })
  assert.deepEqual(await api('orbit-drafts'), [])
  await api(`orbit-drafts/${draft}`, undefined, 404)
  await receive(quote, 410)
  await h.assertStorageExcludes([quote.deal_id])
  await api('credential.revoke', { key: credential.id })
  await receive(quote, 401)
  console.log('CRM-001 Orbit draft, concurrent replay and approval, first issued invoice, and erasure passed')
} finally {
  await h.close()
}
