import { totp } from './mfa.mjs'
import { applyPolicy } from './policy-helper.mjs'
import { publishPrice } from './price-helper.mjs'
import assert from 'node:assert/strict'

export async function oneTimeBilling(h, owner) {
  const previous = await h.api('business', owner)
  await applyPolicy(h, owner, 'tax.declare', { tax_jurisdiction: 'CA', tax_mode: 'flat_rate', tax_rate: '10', tax_note: 'Reviewed declared rate for services and recurring charges' })
  await h.api('tax.review', owner, { revision: (await h.api('business', owner)).revision })
  const customer = (await h.api('customer.create', owner, { external_id: 'CAT006-SUB', name: 'Juniper Engineering', billing_email: 'ap@juniper.example' })).id
  const standalone = (await h.api('customer.create', owner, { external_id: 'CAT006-SERVICE', name: 'Harbor Services', billing_email: 'ap@harbor.example' })).id
  const product = async (code, name, amount, kind = 'flat') => {
    const p = (await h.api('product.create', owner, { code, name })).id
    return (await h.api('price.create', owner, { product: p, kind, unit_amount: amount, taxable: true })).id
  }
  const base = await product('cat006-base', 'Engineering platform', '100')
  const fee = await product('cat006-implementation', 'Implementation', '2500')
  const seats = await product('cat006-seats', 'Seat pack', '20', 'seat')
  const consulting = await product('cat006-services', 'Services hour', '40')
  const subscription = (await h.api('subscription.create', owner, { customer, start_date: '2026-04-01', price: [base] })).id
  const charge = (await h.api('charge.add', owner, { customer, subscription, price: fee, effective_date: '2026-04-01' })).charge
  await h.api('price.retire', owner, { price: fee })
  await h.api('charge.add', owner, { customer, price: fee, effective_date: '2026-04-01' }, 409)
  await h.api('subscription.addon', owner, { subscription, price: seats, quantity: 10, effective_date: '2026-04-16' })
  await h.api('subscription.addon', owner, { subscription, price: seats, quantity: 10, effective_date: '2026-04-16' }, 409)
  await h.api('subscription.addon', owner, { subscription, price: seats, quantity: 10, effective_date: '2026-04-01' }, 409)
  const recurring = async month => {
    const run = await h.api('billrun.prepare', owner, { period: month })
    const invoice = (await h.api(`runs/${run.id}`, owner)).invoices.find(i => i.customer_id === customer)
    assert.ok(invoice)
    return await h.api(`invoices/${invoice.id}`, owner)
  }
  const issue = async invoice => {
    await h.api('invoice.approve', owner, { invoice: invoice.id, acknowledge: true })
    await h.api('invoice.finalise', owner, { invoice: invoice.id, issue_date: invoice.invoice_kind === 'manual' ? invoice.period_start : invoice.period_end })
    return await h.api(`invoices/${invoice.id}`, owner)
  }
  const april = await issue(await recurring('2026-04'))
  assert.deepEqual([april.subtotal_cents, april.tax_cents, april.total_cents], [270000, 27000, 297000])
  assert.equal(april.lines.filter(l => l.kind === 'one_time').length, 1)
  assert.equal(april.lines.find(l => l.kind === 'one_time').evidence.charge, charge)
  assert.equal(april.lines.find(l => l.price_id === seats).amount_cents, 10000)
  assert.equal(april.lines.find(l => l.price_id === seats).evidence.days, 15)
  const frozen = april.calculation
  await h.api('subscription.addon', owner, { subscription, price: consulting, effective_date: '2026-04-20' }, 409)
  const may = await issue(await recurring('2026-05'))
  assert.deepEqual([may.subtotal_cents, may.tax_cents, may.total_cents], [30000, 3000, 33000])
  assert.equal(may.lines.some(l => l.kind === 'one_time'), false)
  // Standalone work has no subscription, yet uses the normal approval, tax and ledger.
  const custom = (await h.api('charge.add', owner, { customer: standalone, amount: '750.00', description: 'Architecture workshop', taxable: true, effective_date: '2026-06-05' })).charge
  const manual = await h.api('invoice.manual', owner, { customer: standalone, charges: [custom], service_date: '2026-06-05' })
  const competitor = await h.api('invoice.manual', owner, { customer: standalone, charges: [custom], service_date: '2026-06-05' })
  let detail = await h.api(`invoices/${manual.id}`, owner)
  assert.equal(detail.subscription_id, null); assert.equal(detail.invoice_kind, 'manual')
  await h.api('invoice.finalise', owner, { invoice: detail.id, issue_date: '2026-06-05' }, 409)
  const services = await issue(detail)
  assert.deepEqual([services.subtotal_cents, services.tax_cents, services.total_cents], [75000, 7500, 82500])
  assert.equal(new Set([april.number, may.number, services.number]).size, 3)
  await h.api('invoice.approve', owner, { invoice: competitor.id, acknowledge: true }, 409)
  await h.api('invoice.manual', owner, { customer: standalone, charges: [custom], service_date: '2026-06-05' }, 409)
  await h.api('invoice.finalise', owner, { invoice: services.id, issue_date: '2026-06-05' }, 409)
  assert.equal((await h.api(`customers/${standalone}`, owner)).subscriptions.length, 0)
  // A subscription-linked charge may also be billed now instead of waiting for its next run.
  const immediate = (await h.api('charge.add', owner, { customer, subscription, price: consulting, quantity: '3', effective_date: '2026-06-10' })).charge
  const beforeImmediate = await recurring('2026-06')
  const now = await h.api('invoice.manual', owner, { customer, charges: [immediate], service_date: '2026-06-10' })
  const immediateInvoice = await issue(await h.api(`invoices/${now.id}`, owner))
  assert.equal(immediateInvoice.total_cents, 13200)
  await h.api('invoice.approve', owner, { invoice: beforeImmediate.id, acknowledge: true }, 409)
  const june = await issue(await recurring('2026-06'))
  assert.equal(june.lines.some(l => l.evidence.charge === immediate), false)
  assert.equal(june.total_cents, 33000)
  await h.api('credit.issue', owner, { invoice: services.id, amount: '50', reason: 'Workshop goodwill adjustment' })
  const payment = await h.api('payment.record', owner, { customer: standalone, amount: '25', received_on: '2026-06-10', method: 'bank_transfer', reference: 'CAT006-WIRE' })
  await h.api('payment.allocate', owner, { payment: payment.payment, invoice: services.id, amount: '25' })
  detail = await h.api(`invoices/${services.id}`, owner)
  assert.equal(detail.balanceCents, 75000)
  assert.deepEqual((await h.api(`invoices/${april.id}`, owner)).calculation, frozen)
  assert.equal((await h.api(`customers/${customer}`, owner)).charges.filter(c => c.invoice_id).length, 2)
  assert.match(await (await h.raw('/app/exports/invoices.csv', { cookie: owner })).text(), new RegExp(services.number))
  assert.match(await h.page(`/app/invoices/${services.id}`, owner), /Architecture workshop/)
  await applyPolicy(h, owner, 'tax.declare', { tax_jurisdiction: previous.tax_jurisdiction, tax_mode: previous.tax_mode, tax_rate: previous.tax_rate, tax_note: previous.tax_note })
  if (previous.taxReady) await h.api('tax.review', owner, { revision: (await h.api('business', owner)).revision })
  console.log('CAT-006 queued and immediate one-time charges, prorated add-ons, standalone approval, tax, numbering and exactly-once billing passed')
  return { customer, standalone, subscription, invoice: services.id }
}

export async function invoiceVoidFlow(h, owner, { onState = async () => {} } = {}) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  await h.advanceClock('2026-06-10T18:00:00Z')
  await api('business.configure', { ...await api('business'), timezone: 'UTC' })
  const customer = (await api('customer.create', { external_id: 'synthetic-nectar-void-1', name: 'Synthetic invoice correction customer', billing_email: 'synthetic-nectar-void-1@example.test' })).id
  const issue = async (amount, taxable = false) => {
    const charge = (await api('charge.add', { customer, amount, description: 'Synthetic service correction', taxable, effective_date: '2026-06-05' })).charge
    const draft = await api('invoice.manual', { customer, charges: [charge], service_date: '2026-06-05' })
    await api('invoice.approve', { invoice: draft.id, acknowledge: true })
    await api('invoice.finalise', { invoice: draft.id, issue_date: '2026-06-05' })
    return api(`invoices/${draft.id}`)
  }
  await applyPolicy(h, owner, 'credit.policy', { two_person_above: '1000' })
  await api('access.give', { email: 'synthetic-nectar-void-2@example.test', name: 'Synthetic second approver', role: 'finance' })
  const finance = await h.signIn('synthetic-nectar-void-2@example.test', { requested: true })
  const agent = { bearer: (await api('credential.issue', { name: 'Synthetic void agent', scopes: ['prepare'] })).key }
  const high = await issue('1500'), low = await issue('900'), paid = await issue('100'), partial = await issue('100')
  const body = invoice => ({ invoice: invoice.id, basis: invoice.source_fingerprint, reason: 'Replace the original service invoice', confirm: true })
  const unchanged = async invoice => assert.deepEqual(await api(`invoices/${invoice.id}`), invoice)
  await api('invoice.void', body(high), 409); await unchanged(high)
  for (const action of ['invoice.void.prepare', 'invoice.void']) await h.api(action, agent, body(high), 403)
  const screen = async (invoice, person = owner) => (await h.page(`/app/invoices/${invoice.id}`, person)).replace(/<[^>]*>/g, ' ')
  assert.match(await screen(low), /Reason for the void/, 'The bill itself offers the void the guide describes')
  assert.match(await screen(high), /Ask another approver to void/)
  const request = await api('invoice.void.prepare', body(high))
  assert.match(await screen(high, finance), /Approve void and reissue/, 'The second approver finds the request on the bill')
  assert.doesNotMatch(await screen(high), /Approve void and reissue/)
  const preparation = (await api('audit')).find(row => row.action === 'invoice.void.prepare' && row.subject === request.request)
  assert.equal(preparation.actor, h.vars.OWNER_EMAIL)
  assert.equal(JSON.parse(preparation.detail).invoice, high.id)
  assert.equal(JSON.parse(preparation.detail).amount, 150000)
  await h.api('credit.approve', finance, { request: request.request }, 409)
  await api('invoice.void', { ...body(high), request: request.request }, 409)
  assert.equal((await api(`invoices/${high.id}`)).balanceCents, 150000)
  const replacement = await h.api('invoice.void', finance, { ...body(high), request: request.request })
  const voided = await api(`invoices/${high.id}`)
  assert.equal(voided.balanceCents, 0); assert.equal(voided.voidedBy.void_replacement_id, replacement.id)
  assert.deepEqual(voided.calculation, high.calculation); assert.deepEqual(voided.lines, high.lines)
  for (const key of ['status','number','subtotal_cents','tax_cents','total_cents','issue_date','issued_by','issued_at']) assert.equal(voided[key], high[key])
  assert.deepEqual(voided.credits.map(row => [row.amount_cents, row.applied_cents, row.tax_cents]), [[150000, 150000, 0]])
  const draft = await api(`invoices/${replacement.id}`)
  assert.equal(draft.status, 'draft'); assert.equal(draft.reissuedFrom.invoice, high.id)
  assert.equal(draft.total_cents, 150000); assert.equal(draft.tax_cents, 0)
  assert.deepEqual(draft.lines.map(row => [row.description, row.amount_cents, row.evidence]), high.lines.map(row => [row.description, row.amount_cents, row.evidence]))
  await api('invoice.finalise', { invoice: replacement.id }, 409)
  await api('invoice.approve', { invoice: replacement.id, acknowledge: true })
  await api('invoice.finalise', { invoice: replacement.id, issue_date: '2026-06-10' })
  const reissued = await api(`invoices/${replacement.id}`)
  assert.equal(reissued.balanceCents, 150000); assert.notEqual(reissued.number, high.number)
  await h.api('invoice.void', finance, { ...body(high), request: request.request }, 409)
  assert.deepEqual(await api(`invoices/${high.id}`), voided)
  const audit = (await api('audit')).find(row => row.action === 'invoice.void' && row.subject === high.id)
  const detail = JSON.parse(audit.detail)
  assert.equal(detail.preparedBy, h.vars.OWNER_EMAIL); assert.equal(detail.approvedBy, 'synthetic-nectar-void-2@example.test')
  assert.equal(detail.replacement, replacement.id); assert.equal(detail.credit, replacement.credit)
  await h.rejectAudit('invoice.void')
  await api('invoice.void', body(low), 500)
  await h.rejectAudit(null)
  await unchanged(low)
  const competing = await Promise.all([0,1].map(() => h.raw('/api/nectar/invoice.void', { cookie: owner, body: body(low) })))
  assert.deepEqual(competing.map(row => row.status).sort(), [200,409], 'Concurrent voids commit one credit and one replacement')
  const single = await competing.find(row => row.status === 200).json()
  assert.equal((await api(`invoices/${low.id}`)).balanceCents, 0)
  assert.equal((await api(`invoices/${single.id}`)).total_cents, 90000)
  const payment = await api('payment.record', { customer, amount: '100', received_on: '2026-06-10', method: 'bank_transfer', reference: 'synthetic-nectar-void-payment' })
  await api('payment.allocate', { payment: payment.payment, invoice: paid.id, amount: '100' })
  await api('invoice.void', body(paid), 409)
  for (const settled of [paid, high]) assert.doesNotMatch(await screen(settled), /Reason for the void/)
  await api('credit.issue', { invoice: partial.id, amount: '1', reason: 'Synthetic partial adjustment' })
  await api('invoice.void', body(partial), 409)
  const product = (await api('product.create', { code: 'synthetic-nectar-void-plan', name: 'Synthetic recurring service' })).id
  const price = (await api('price.create', { product, kind: 'flat', unit_amount: '300', taxable: false })).id
  const seatProduct = (await api('product.create', { code: 'synthetic-nectar-void-seats', name: 'Synthetic seats' })).id
  const seat = (await api('price.create', { product: seatProduct, kind: 'seat', unit_amount: '20', taxable: false })).id
  const meter = (await api('meter.create', { code: 'synthetic-nectar-void-meter', name: 'Synthetic source-preserved units', unit_label: 'units' })).id
  const usageProduct = (await api('product.create', { code: 'synthetic-nectar-void-usage', name: 'Synthetic usage' })).id
  const unit = (await api('price.create', { product: usageProduct, meter, kind: 'unit', unit_amount: '0.07', taxable: false })).id
  const subscription = (await api('subscription.create', { customer, start_date: '2026-05-01', price: [price,seat,unit], quantity: ['','7',''] })).id
  await api('usage.submit', { events: [{ event_id: 'synthetic-nectar-void-event', customer: 'synthetic-nectar-void-1', meter: 'synthetic-nectar-void-meter', quantity: '23', occurred_at: '2026-05-15T12:00:00Z' }] })
  const run = await api('billrun.prepare', { period: '2026-05' })
  const recurring = (await api(`runs/${run.id}`)).invoices.find(row => row.subscription_id === subscription)
  assert.ok(recurring)
  await api('invoice.approve', { invoice: recurring.id, acknowledge: true })
  await api('invoice.finalise', { invoice: recurring.id, issue_date: '2026-06-01' })
  const recurringOriginal = await api(`invoices/${recurring.id}`)
  assert.equal(recurringOriginal.total_cents, 44161)
  assert.deepEqual(recurringOriginal.lines.map(row => row.kind).sort(), ['flat','seat','usage'])
  assert.deepEqual(recurringOriginal.calculation.consumedEvents, ['synthetic-nectar-void-event'])
  const recurringReplacement = await api('invoice.void', body(recurringOriginal))
  await api('invoice.approve', { invoice: recurringReplacement.id, acknowledge: true })
  await api('invoice.finalise', { invoice: recurringReplacement.id, issue_date: '2026-06-10' })
  assert.equal((await api(`invoices/${recurring.id}`)).balanceCents, 0)
  const recurringReissued = await api(`invoices/${recurringReplacement.id}`)
  assert.equal(recurringReissued.balanceCents, 44161)
  assert.deepEqual(recurringReissued.lines.map(({id,invoice_id,...row}) => row), recurringOriginal.lines.map(({id,invoice_id,...row}) => row))
  assert.deepEqual(recurringReissued.calculation.consumedEvents, [])
  assert.equal(recurringReissued.givenLastDayCents, 100, 'The one credit counts against the limit of the day; a void gives nothing and does not')
  const revenueShape = source => source.schedules.map(row => ({ kind: row.kind, amountCents: row.amountCents, entries: row.entries.map(entry => [entry.period,entry.amountCents]) })).sort((a,b) => a.kind.localeCompare(b.kind))
  const expectedRevenue = [{ kind: 'flat', amountCents: 30000, entries: [['2026-05',30000]] }, { kind: 'seat', amountCents: 14000, entries: [['2026-05',14000]] }, { kind: 'usage', amountCents: 161, entries: [['2026-05',161]] }]
  assert.deepEqual(revenueShape(await api(`revenue/${recurring.id}`)), expectedRevenue)
  assert.deepEqual(revenueShape(await api(`revenue/${recurringReplacement.id}`)), expectedRevenue, 'Replacement revenue preserves the saved usage dates and exact service amounts')
  assert.deepEqual((await api(`invoices/${recurring.id}`)).calculation, recurringOriginal.calculation)
  const again = await api('billrun.prepare', { period: '2026-05' })
  assert.equal((await api(`runs/${again.id}`)).invoices.length, 0, 'A replacement never releases the original recurring period for billing again')

  await applyPolicy(h, owner, 'tax.declare', { tax_jurisdiction: 'CA', tax_mode: 'flat_rate', tax_rate: '10', tax_note: 'Synthetic original service tax' })
  await api('tax.review', { revision: (await api('business')).revision })
  const taxed = await issue('600', true)
  assert.deepEqual([taxed.subtotal_cents,taxed.tax_cents,taxed.total_cents], [60000,6000,66000])
  await applyPolicy(h, owner, 'tax.declare', { tax_jurisdiction: 'CA', tax_mode: 'flat_rate', tax_rate: '20', tax_note: 'Synthetic later service tax' })
  await api('tax.review', { revision: (await api('business')).revision })
  const taxedReplacement = await api('invoice.void', body(taxed))
  const taxedVoided = await api(`invoices/${taxed.id}`)
  assert.deepEqual(taxedVoided.lines, taxed.lines); assert.deepEqual(taxedVoided.calculation, taxed.calculation)
  assert.deepEqual(taxedVoided.credits.map(n => [n.amount_cents,n.subtotal_cents,n.tax_cents,n.applied_cents]), [[66000,60000,6000,66000]])
  assert.equal(taxedVoided.balanceCents, 0)
  assert.equal((await api(`reports/tax?period=2026-06&customer=${customer}`)).totalCents, 0, 'The original declared tax is reversed exactly once before reissue')
  await api('invoice.approve', { invoice: taxedReplacement.id, acknowledge: true })
  await api('invoice.finalise', { invoice: taxedReplacement.id, issue_date: '2026-06-10' })
  const taxedReissued = await api(`invoices/${taxedReplacement.id}`)
  assert.deepEqual([taxedReissued.subtotal_cents,taxedReissued.tax_cents,taxedReissued.total_cents,taxedReissued.balanceCents], [60000,6000,66000,66000], 'Reissue preserves original 10% tax despite the current 20% policy')
  const taxes = await api(`reports/tax?period=2026-06&customer=${customer}`)
  assert.equal(taxes.totalCents, 6000)
  assert.deepEqual(taxes.entries.filter(row => row.amountCents !== 0).map(row => row.amountCents).sort((a,b) => a-b), [-6000,6000,6000])
  for (const entry of taxes.entries) assert.equal((await api(entry.href.replace('/app/',''))).components.reduce((sum,row) => sum+row.amountCents,0), entry.amountCents)
  const taxCsv = await h.raw(`/app/exports/reports/tax.csv?period=2026-06&customer=${customer}`, { cookie: owner })
  assert.equal(taxCsv.status, 200)
  const { csvRows } = await import('./financial-reports.mjs')
  assert.deepEqual(csvRows(await taxCsv.text()).filter(row => row.source !== 'TOTAL' && Math.round(Number(row.amount.replace(/[^0-9.-]/g,''))*100) !== 0).map(row => Math.round(Number(row.amount.replace(/[^0-9.-]/g,''))*100)).sort((a,b) => a-b), [-6000,6000,6000])
  const revenue = await api(`revenue?period=2026-06&customer=${customer}`)
  assert.ok(revenue)
  const taxRevenue = await api(`revenue/${taxed.id}`)
  assert.deepEqual(taxRevenue.credits.map(row => row.amountCents), [-60000], 'Tax never becomes contra revenue')
  await api('invoice.void', body(taxed), 409)
  assert.deepEqual(await api(`invoices/${taxed.id}`), taxedVoided)

  const funding = await api('prepaid.prepare', { subscription, mode: 'grant', kind: 'money', source: 'purchase', amount: '500', effective_date: '2026-06-10', expires_date: '2026-09-01', priority: 0, expiry_consent: true })
  await h.api('prepaid.decide', finance, { request: funding.request, decision: 'approved' })
  const purchase = await api('prepaid.purchase.prepare', { intent: funding.request, issue_date: '2026-06-10' })
  await api('invoice.approve', { invoice: purchase.invoice, acknowledge: true })
  await api('invoice.finalise', { invoice: purchase.invoice, issue_date: '2026-06-10' })
  const purchaseOriginal = await api(`invoices/${purchase.invoice}`)
  const purchaseReplacement = await api('invoice.void', body(purchaseOriginal))
  assert.equal((await api(`invoices/${purchase.invoice}`)).balanceCents, 0)
  assert.deepEqual((await api(`invoices/${purchase.invoice}`)).calculation, purchaseOriginal.calculation)
  assert.deepEqual((await api(`prepaid/${subscription}`)).grants, [])
  await api('prepaid.funding.confirm', { intent: funding.request, confirm: true }, 409)
  await api('invoice.approve', { invoice: purchaseReplacement.id, acknowledge: true })
  await api('invoice.finalise', { invoice: purchaseReplacement.id, issue_date: '2026-06-10' })
  const purchaseReissued = await api(`invoices/${purchaseReplacement.id}`)
  assert.equal(purchaseReissued.total_cents, 50000); assert.equal(purchaseReissued.subscription_id, subscription)
  assert.deepEqual(purchaseReissued.lines.map(row => row.evidence), purchaseOriginal.lines.map(row => row.evidence))
  const fundingPayment = await api('payment.record', { customer, amount: '500', received_on: '2026-06-10', method: 'bank_transfer', reference: 'synthetic-nectar-void-funding' })
  await api('payment.allocate', { payment: fundingPayment.payment, invoice: purchase.invoice, amount: '500' }, 409)
  await api('payment.allocate', { payment: fundingPayment.payment, invoice: purchaseReplacement.id, amount: '500' })
  await api('prepaid.funding.confirm', { intent: funding.request, confirm: true })
  await api('prepaid.funding.confirm', { intent: funding.request, confirm: true }, 409)
  const funded = await api(`prepaid/${subscription}`)
  assert.equal(funded.grants.length, 1)
  assert.equal(funded.grants[0].purchaseInvoice, purchaseReplacement.id)
  assert.equal(funded.grants[0].valueCents, 50000)
  await api('invoice.void', body(purchaseReissued), 409)
  for (const [label,id] of [['taxed-voided-original',taxed.id],['taxed-replacement-issued',taxedReplacement.id],['funding-voided-original',purchase.invoice],['funding-replacement-issued',purchaseReplacement.id]]) await onState({label,id,owner})
  const stale = await issue('1500'), staleRequest = await api('invoice.void.prepare', body(stale))
  await applyPolicy(h, owner, 'credit.policy', { two_person_above: '1001' })
  await h.api('invoice.void', finance, { ...body(stale), request: staleRequest.request }, 409)
  assert.equal((await api(`invoices/${stale.id}`)).balanceCents, 150000)
  await api('invoice.void', { ...body(stale), basis: 'synthetic-nectar-stale' }, 409)
  for (const [label, id] of [['voided-original', high.id], ['replacement-issued', replacement.id]]) {
    const page = await h.page(`/app/invoices/${id}`, owner)
    assert.ok(page.includes(label === 'voided-original' ? replacement.id : high.id))
    await onState({ label, id, owner })
  }
  await api('access.give', { email: 'synthetic-nectar-void-3@example.test', name: 'Synthetic former approver', role: 'finance' })
  const former = await h.signIn('synthetic-nectar-void-3@example.test', { requested: true })
  const formerRequest = await h.api('invoice.void.prepare', former, body(stale))
  const member = (await api('members')).find(row => row.email === 'synthetic-nectar-void-3@example.test')
  await api('access.end', { member: member.id })
  assert.equal((await api('invoice.void', { ...body(stale), request: formerRequest.request }, 409)).error, 'void_preparer_no_longer_authorized')
  assert.equal((await api(`invoices/${stale.id}`)).balanceCents, 150000)
  await api('mfa.policy', { scope: 'roles', roles: ['finance'] })
  const factor = await h.api('mfa.totp.start', finance, {})
  await h.api('mfa.totp.confirm', finance, { factor: factor.factor, code: totp(factor.secret, Date.parse('2026-06-10T18:00:00Z')) })
  await h.advanceClock('2026-06-10T18:16:00Z')
  for (const action of ['invoice.void.prepare', 'invoice.void']) assert.equal((await h.api(action, finance, body(stale), 403)).error, 'mfa_step_up_required')
  assert.equal((await api(`invoices/${stale.id}`)).balanceCents, 150000)
  await h.api('mfa.verify', finance, { code: totp(factor.secret, Date.parse('2026-06-10T18:16:00Z')) })
  const fresh = await h.api('invoice.void.prepare', finance, body(stale))
  await h.api('invoice.void', finance, { ...body(stale), request: fresh.request }, 409)
  const freshReplacement = await api('invoice.void', { ...body(stale), request: fresh.request })
  assert.equal((await api(`invoices/${freshReplacement.id}`)).total_cents, 150000)
  const erase = await api('erasure.request', { customer })
  const link = h.mails.at(-1).text.match(/https?:\/\/[^\s"<]+\/erase\/[a-f0-9]{64}/)[0]
  assert.equal((await h.raw(new URL(link).pathname, { form: new URLSearchParams({ confirm: 'yes' }) })).status, 200)
  await api('erasure.approve', { request: erase.id, confirm: true })
  await api('invoice.void', body(stale), 404)
  await api('invoice.approve', { invoice: single.id, acknowledge: true }, 409)
  assert.equal((await api(`invoices/${high.id}`)).voidedBy.void_replacement_id, replacement.id)
  console.log('INV-005 unpaid invoice void and ordinary governed reissue: exact originals, independent threshold approval, one-person low amount, stale, duplicate, paid and partial refusal passed')
  await soldElsewhere(h, owner, finance, agent, api)
  return { original: high.id, replacement: replacement.id }
}

// A tool that holds signed offers has their stages billed for exactly what was
// signed, once each, and reads back payments, credits and refunds by reference.
async function signedElsewhere(h, api, agent, read) {
  const customer = { external_id: 'synthetic-signed-1', name: 'Synthetic signed buyer', billing_email: 'synthetic-signed-1@example.test' }
  // The company's rate is 20%. The signed tax of a stage can be a cent off this bill's own rounding.
  const bill = (stage, amount, tax, total, more = {}) => ({ reference: `offer-9/2/USD/${stage}`, source: { agreement: 'offer-9', revision: 2, stage: `Stage ${stage}`, title: 'Synthetic rebrand', signed_on: '2026-06-09' }, customer, currency: 'USD',
    lines: [{ description: `Rebrand: stage ${stage}`, amount, taxable: true }], tax: { label: 'Sales tax', rate: '20.00', amount: tax }, total, due_date: '2026-06-20', ...more })
  const deposit = bill(0, '1972.22', '394.45', '2366.67'), stage = bill(1, '1000.00', '200.00', '1200.00'), send = async bills => (await h.api('bills.propose', agent, { bills })).results
  const { next_since: start } = await read('billed'), made = await send([deposit, stage])
  assert.deepEqual(made.map(r => [r.total_cents, r.tax_cents, r.signed.ownTaxCents, r.status]), [[236667, 39445, 39444, 'pending'], [120000, 20000, undefined, 'pending']])
  assert.deepEqual((await send([deposit, { ...stage, due_date: '2026-06-28' }])).map(r => [r.proposal, r.replayed]), made.map(r => [r.proposal, true]), 'A lost answer is asked for again and bills nothing twice')

  const refusals = await send([{ ...stage, lines: [{ ...stage.lines[0], amount: '1100.00' }], tax: { ...stage.tax, amount: '220.00' }, total: '1320.00' }, bill(2, '100.00', '10.00', '110.00', { tax: { label: 'Tax', rate: '10.00', amount: '10.00' } }), bill(3, '100.00', '20.00', '119.00'),
    { ...bill(0, '50.00', '10.00', '60.00'), reference: 'offer-9/3/USD/0', source: { ...deposit.source, revision: 3 } }, { ...bill(4, '10.00', '2.00', '12.00'), reference: 'offer-10/1/USD/0', source: { ...deposit.source, agreement: 'offer-10' }, customer: { ...customer, external_id: 'synthetic-signed-2', billing_email: 'synthetic-nectar-sold-1@example.test' } }])
  assert.deepEqual(refusals.map(r => r.refused), ['reference_in_use', 'signed_total_differs', 'bill_does_not_add_up', 'other_revision_billed', 'customer_may_exist'])
  assert.deepEqual([refusals[1].detail.signed.total_cents, refusals[1].detail.nectar.total_cents], [11000, 12000], 'Another total than the signed one is said plainly')
  assert.ok(refusals.every(r => r.next))

  await h.api('proposal.decide', agent, { proposal: made[0].proposal, decision: 'approved' }, 403)
  const [first, second] = [(await api('proposal.decide', { proposal: made[0].proposal, decision: 'approved' })).invoice, (await api('proposal.decide', { proposal: made[1].proposal, decision: 'approved' })).invoice]
  assert.equal((await api('customers')).filter(c => c.external_id === customer.external_id).length, 1, 'Two bills for one new customer make one customer')
  const buyer = (await api(`invoices/${first}`)).customer_id, state = b => [b.reference, b.status, b.total_cents, b.tax_cents, b.balance_cents, b.payments.length, b.refunds.length, b.credits.length]
  const issued = await read(`billed?since=${start}`)
  assert.deepEqual(issued.billed.map(state), [[deposit.reference, 'issued', 236667, 39445, 236667, 0, 0, 0], [stage.reference, 'issued', 120000, 20000, 120000, 0, 0, 0]])
  assert.deepEqual((await read(`billed?since=${issued.next_since}`)).billed, [])

  const payment = (await api('payment.record', { customer: buyer, amount: '2366.67', received_on: '2026-06-10', method: 'bank_transfer', reference: 'SYNTHETIC-SIGNED-1' })).payment
  await api('payment.allocate', { payment, invoice: first, amount: '2366.67' })
  await api('credit.issue', { invoice: second, amount: '90', reason: 'Synthetic dropped layout' })
  await api('payment.return', { payment, amount: '60', returned_on: '2026-06-10', reference: 'SYNTHETIC-SIGNED-BACK', reason: 'Synthetic goodwill' })
  const moved = await read(`billed?since=${issued.next_since}`), one = async bill => (await read(`billed?reference=${encodeURIComponent(bill.reference)}`)).billed[0]
  assert.deepEqual(moved.billed.map(state).sort(), [[deposit.reference, 'issued', 236667, 39445, 0, 1, 1, 1], [stage.reference, 'issued', 120000, 20000, 111000, 0, 0, 1]])
  assert.deepEqual(await one(deposit), moved.billed.find(b => b.reference === deposit.reference), 'One reference reads the same as the whole list')
  assert.deepEqual((await read('billed?reference=unknown')).missing, ['unknown'])

  // A rejected bill can be proposed again under its reference, only by naming what was rejected.
  const again = { ...bill(5, '10.00', '2.00', '12.00') }, [turned] = await send([again])
  await api('proposal.decide', { proposal: turned.proposal, decision: 'rejected', reason: 'Synthetic' })
  assert.equal((await one(again)).status, 'rejected')
  assert.equal((await send([again]))[0].status, 'rejected')
  assert.equal((await send([{ ...again, replaces: turned.proposal }]))[0].status, 'pending')
  assert.equal((await one(again)).status, 'proposed')
}

// A tool that sold something bills it, finds what changed and matches the
// payment through its own prepare credential; one person decides.
async function soldElsewhere(h, owner, finance, agent, api) {
  const read = path => h.api(path, agent)
  const { next_since: since } = await read('changes')
  const sale = { kind: 'amendment', title: 'Synthetic onboarding', payload: { one_off_invoice: true, reference: 'synthetic-deal-1',
    new_customer: { external_id: 'synthetic-nectar-sold-1', name: 'Synthetic sold customer', billing_email: 'synthetic-nectar-sold-1@example.test' },
    lines: [{ description: 'Synthetic onboarding', amount: '500', taxable: true }], due_date: '2026-06-25' } }
  const proposals = await Promise.all([1, 2, 3].map(() => h.api('proposal.create', agent, sale)))
  assert.equal(new Set(proposals.map(p => p.id)).size, 1, 'One reference makes one proposal, even at the same moment')
  const [{ id }] = proposals
  assert.equal((await h.api('proposal.create', agent, { ...sale, payload: { ...sale.payload, due_date: '2026-06-26' } }, 409)).error, 'reference_in_use')
  await h.api('proposal.decide', agent, { proposal: id, decision: 'approved' }, 403)
  assert.equal((await api('customers')).some(c => c.external_id === 'synthetic-nectar-sold-1'), false, 'A proposal writes no customer')
  const approved = await api('proposal.decide', { proposal: id, decision: 'approved' })
  assert.equal((await h.api('proposal.create', agent, sale)).id, id, 'A repeat after approval charges nothing')
  const invoice = await read(`invoices/${approved.invoice}`)
  assert.deepEqual([invoice.status, invoice.due_date, invoice.subtotal_cents, invoice.tax_cents, invoice.total_cents], ['issued', '2026-06-25', 50000, 10000, 60000])
  assert.equal((await api(`customers/${invoice.customer_id}`)).ledger.invoicedCents, 60000)

  const wire = (await api('payment.record', { customer: invoice.customer_id, amount: '600', received_on: '2026-06-10', method: 'bank_transfer', reference: 'SYNTHETIC-WIRE-9',
    evidence: JSON.stringify({ kind: 'verified_processor_capture', livemode: true }) })).payment
  await api('payment.allocate', { payment: wire, invoice: invoice.id, amount: '600' })
  assert.equal((await read(`payments?customer=${invoice.customer_id}`))[0].mode, null, 'Evidence a person types never makes a payment live')
  const processed = (await api('payment.record', { customer: invoice.customer_id, amount: '1', received_on: '2026-06-10', method: 'bank_transfer', reference: 'stripe:acct_synthetic:pi_synthetic' })).payment
  const small = await h.api('proposal.create', agent, { ...sale, payload: { one_off_invoice: true, reference: 'synthetic-deal-2', customer: invoice.customer_id, lines: [{ description: 'Synthetic extra', amount: '1', taxable: false }], due_date: '2026-06-25' } })
  const extra = (await api('proposal.decide', { proposal: small.id, decision: 'approved' })).invoice
  await api('payment.allocate', { payment: processed, invoice: extra, amount: '1' })
  assert.equal((await api('payment.return', { payment: processed, amount: '1', returned_on: '2026-06-10', reference: 'SYNTHETIC-RETURN-1', reason: 'Refunded there' }, 409)).error, 'processor_refund_required')
  const matched = async () => { const row = (await read(`payments?customer=${invoice.customer_id}`)).find(entry => entry.id === wire); return [row.id, row.method, row.before_tax_cents, row.tax_cents, row.allocations.map(a => a.invoice_number), row.refunds] }
  assert.deepEqual(await matched(), [wire, 'bank_transfer', 50000, 10000, [invoice.number], []])

  const back = { payment: wire, amount: '120', returned_on: '2026-06-10', reference: 'SYNTHETIC-RETURN-9', reason: 'Synthetic partial return' }
  await h.api('payment.return', agent, back, 403)
  const taxBefore = (await api('reports/tax?period=2026-06')).totalCents
  const returned = await api('payment.return', back)
  assert.deepEqual([returned.status, returned.taxCents, (await api('payment.return', back)).id], ['completed', 2000, returned.id])
  assert.equal((await api('payment.return', { ...back, reference: 'SYNTHETIC-RETURN-10', amount: '480.01' }, 409)).detail.returnableCents, 48000)
  assert.equal((await read(`invoices/${invoice.id}`)).balanceCents, 0, 'The paid invoice stays settled')
  assert.deepEqual((await matched())[5], [{ kind: 'refund', invoice: invoice.id, reference: 'SYNTHETIC-RETURN-9', date: '2026-06-10', amount_cents: 12000 }])
  const taken = (await (await h.raw('/app/exports/payments.csv', { cookie: owner })).text()).split('\r\n').find(line => line.startsWith(wire))
  assert.match(taken, /,600\.00,USD,.*,120\.00,"\[\{""kind"":""refund"",[^\]]*""amount"":""120\.00"",""reference"":""SYNTHETIC-RETURN-9""\}\]"/, 'the payments file says what was sent back')
  const refunds = (await read(`reports/refunds?period=2026-06&customer=${invoice.customer_id}`)).entries
  assert.deepEqual(refunds.map(e => [e.amountCents, e.date, e.sourceReference]), [[-12000, '2026-06-10', 'SYNTHETIC-RETURN-9']])
  assert.equal((await api('reports/tax?period=2026-06')).totalCents, taxBefore - 2000)

  // A clinic's desk terminal: a person records each card payment, so the person's record of a refund is the only one.
  const patient = (await api('customer.create', { external_id: 'synthetic-aud-1', name: 'Synthetic patient', billing_email: 'synthetic-aud-1@example.test', currency: 'AUD' })).id
  const visit = (await api('charge.add', { customer: patient, amount: '140', description: 'Synthetic visit', effective_date: '2026-06-10', taxable: false })).charge
  const desk = (await api('invoice.manual', { customer: patient, charges: [visit], service_date: '2026-06-10' })).id
  await api('invoice.approve', { invoice: desk }); await api('invoice.finalise', { invoice: desk })
  const card = (await api('payment.record', { customer: patient, amount: '140', received_on: '2026-06-10', method: 'card_external', reference: 'SYNTHETIC-TERMINAL-1', evidence: 'Synthetic terminal slip' })).payment
  await api('payment.allocate', { payment: card, invoice: desk, amount: '140' })
  await h.api('policy.decide', finance, { request: (await api('credit.policy', { two_person_above: '' })).request, decision: 'approved' })
  const deskReturn = await api('payment.return', { payment: card, amount: '100', returned_on: '2026-06-10', reference: 'SYNTHETIC-TERMINAL-2', reason: 'Synthetic complaint' })
  const settled = await read(`invoices/${desk}`)
  assert.deepEqual([deskReturn.status, settled.balanceCents, settled.credits.map(c => [c.amount_cents, c.currency])], ['completed', 0, [[10000, 'AUD']]])
  assert.equal((await read(`payments?customer=${patient}`))[0].refunded_cents, 10000)
  const cash = `reports/refunds?period=2026-06&customer=${patient}`
  assert.equal((await api(cash, undefined, 409)).error, 'daily_rate_required', 'AUD is never added up as USD')
  await api('currency.rate.record', { currency: 'AUD', rate_date: '2026-06-10', usd_per_unit: '0.65', source: 'Synthetic daily rate' })
  assert.deepEqual((await api(cash)).entries.map(e => [e.amountCents, e.nativeCurrency, e.nativeAmountCents]), [[-6500, 'AUD', -10000]])
  assert.equal((await api(`reports/refunds/${deskReturn.id}?period=2026-06&customer=${patient}`)).components[0].amountCents, -6500)

  const limit = await api('credit.policy', { two_person_above: '100' })
  await h.api('policy.decide', finance, { request: limit.request, decision: 'approved' })
  // The limit is a USD amount: 40.00 AUD is below its number and still waits for a second person, and moves nothing until then.
  const foreign = await api('payment.return', { payment: card, amount: '40', returned_on: '2026-06-10', reference: 'SYNTHETIC-TERMINAL-3', reason: 'Synthetic complaint' })
  assert.deepEqual([foreign.status, foreign.needsSecondApprover, foreign.credit], ['pending', true, null])
  const alone = await api('payment.return', { refund: foreign.id }, 409)
  assert.equal(alone.error, 'second_approver_required'); assert.match(alone.next, /not compared with other currencies/)
  assert.equal((await api(cash)).totalCents, -6500)
  assert.equal((await read(`invoices/${desk}`)).credits.length, 1)
  assert.equal((await h.api('payment.return', finance, { refund: foreign.id })).status, 'completed')
  assert.equal((await api(cash)).totalCents, -9100)
  assert.deepEqual((await read(`invoices/${desk}`)).credits.map(c => [c.amount_cents, c.currency]).sort((a, b) => a[0] - b[0]), [[4000, 'AUD'], [10000, 'AUD']])
  const large = await api('payment.return', { ...back, reference: 'SYNTHETIC-RETURN-11', amount: '480' })
  assert.equal(large.status, 'pending')
  assert.deepEqual((await read(`invoices/${invoice.id}`)).refunds.map(row => [row.mode, row.delivery]), [[null, 'sent'], [null, 'unconfirmed']])
  await api('payment.return', { refund: large.id }, 409)
  assert.equal((await h.api('payment.return', finance, { refund: large.id })).status, 'completed')

  const product = (await api('product.create', { code: 'synthetic-sold-seats', name: 'Synthetic team' })).id
  const price = (await publishPrice(h, owner, { product, kind: 'seat', unit_amount: '20', taxable: false })).id
  const subscription = (await api('subscription.create', { customer: invoice.customer_id, external_id: 'synthetic-sub-9', price: [price], quantity: ['5'], start_date: '2026-06-10', anchor_day: 1 })).id
  await api('change.prepare', { subscription, item: (await api(`subscriptions/${subscription}`)).items[0].id, quantity: 8, effective_date: '2026-06-20' })
  await api('change.decide', { change: (await api(`subscriptions/${subscription}`)).changes[0].id, decision: 'approved' })
  await api('subscription.cancel', { subscription, revision: (await api(`subscriptions/${subscription}`)).revision, mode: 'immediate', effective_date: '2026-07-01', reason: 'Synthetic end' })
  const listed = (await read('subscriptions')).find(row => row.id === subscription)
  assert.deepEqual([listed.external_id, listed.customer_external_id, listed.status, listed.cancels_on, listed.items[0].quantity],
    ['synthetic-sub-9', 'synthetic-nectar-sold-1', 'cancellation_scheduled', '2026-07-01', 5])
  assert.equal(listed.mode, null, 'A subscription a person created has no card mode')
  assert.equal(listed.revision, (await api(`subscriptions/${subscription}`)).revision)
  await signedElsewhere(h, api, agent, read)
  const seen = []
  let page = await read(`changes?since=${since}&limit=2`)
  for (;;) { seen.push(...page.data); if (!page.next_cursor) break; page = await read(`changes?since=${since}&limit=2&cursor=${encodeURIComponent(page.next_cursor)}`) }
  assert.deepEqual(seen.map(row => [row.type, row.subscription, row.from?.quantity, row.to?.quantity]),
    [['subscription_created', subscription, undefined, undefined], ['seat_change', subscription, 5, 8], ['cancellation', subscription, undefined, undefined]])
  assert.deepEqual((await read(`changes?since=${page.next_since}`)).data, [])

  // A person may answer weeks later and may answer twice: the sale is billed once.
  const lateSale = { ...sale, payload: { one_off_invoice: true, reference: 'synthetic-deal-late', customer: invoice.customer_id, lines: [{ description: 'Synthetic late sale', amount: '70', taxable: false }], due_date: '2026-07-31' } }
  const waiting = await h.api('proposal.create', agent, lateSale)
  const billed = async () => (await api(`customers/${invoice.customer_id}`)).ledger.invoicedCents
  const before = await billed(), clock = h.vars.NECTAR_LOCAL_TIME
  await h.advanceClock(new Date(Date.parse(clock) + 29 * 86400_000).toISOString())
  const answers = await Promise.all([1, 2].map(() => h.raw('/api/nectar/proposal.decide', { cookie: owner, body: { proposal: waiting.id, decision: 'approved' } })))
  const results = await Promise.all(answers.map(async answer => [answer.status, await answer.json()]))
  assert.equal(results.filter(([status]) => status === 200).length >= 1, true)
  assert.equal(new Set(results.filter(([status]) => status === 200).map(([, body]) => body.invoice)).size, 1, 'Two yeses at one moment make one invoice')
  await api('proposal.decide', { proposal: waiting.id, decision: 'approved' }, 409)
  assert.equal((await h.api('proposal.create', agent, lateSale)).id, waiting.id)
  assert.equal(await billed(), before + 7000, 'A late yes and a double yes bill the sale once')
  await h.advanceClock(clock)
}
