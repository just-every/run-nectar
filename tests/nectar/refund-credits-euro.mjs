// A company that bills in EUR with 23% VAT refunds half an invoice in Stripe. The
// credit a second person approves lowers that month's revenue and VAT, in euros.
import assert from 'node:assert/strict'
import { applyPolicy } from './policy-helper.mjs'
import { processorEdge } from './processor-edge.mjs'
import { deliverProcessorEvent, webhookSecret } from './processor-events.mjs'

const edge = processorEdge(), DAY = '2026-10-22'
export const businessTimezone = 'Europe/Dublin'
export const harnessOptions = () => ({ localTime: `${DAY}T12:00:00Z`, stripeFetch: edge.fetch, stripeSecret: 'synthetic-nectar-1', stripeWebhookSecret: webhookSecret })

export async function euroRefundCreditFlow(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  await api('business.configure', { revision: (await api('business')).revision, legal_name: 'Heron Leabhair Teoranta', address: '4 Quay Street, Galway', address_country: 'IE', address_region: 'County Galway', currency: 'EUR', timezone: businessTimezone, invoice_prefix: 'HER', payment_terms_days: 30 })
  await applyPolicy(h, owner, 'tax.declare', { tax_country: 'IE', tax_mode: 'vat', tax_rate: '23', tax_registration: 'IE1234567T', tax_note: 'Synthetic euro refund credits' })
  await api('tax.review', { revision: (await api('business')).revision })
  await api('access.give', { email: 'euro-finance@example.test', name: 'Robin Finance', role: 'finance' })
  const finance = await h.signIn('euro-finance@example.test', { requested: true })
  const customer = (await api('customer.create', { external_id: 'euro-refund', name: 'Heron Books', billing_email: 'ap@heron.example', tax_country: 'IE', currency: 'EUR' })).id
  await api('collection.customer.bind', { customer, account_ref: edge.account, stripe_customer_ref: edge.customerRef, confirm: true })
  const { charge } = await api('charge.add', { customer, amount: '100', description: 'Euro service', taxable: true, effective_date: DAY })
  const { id: invoice } = await api('invoice.manual', { customer, charges: [charge], service_date: DAY })
  await api('invoice.approve', { invoice, acknowledge: true })
  await api('invoice.finalise', { invoice, issue_date: DAY })

  const paid = edge.seed(invoice, 12300, 'euro')
  for (const object of [paid.intent, paid.charge, paid.transaction]) object.currency = 'eur'
  await deliverProcessorEvent(h, edge.event('synthetic-euro-paid', 'charge.succeeded', paid.charge))
  const refund = { object: 'refund', id: 'synthetic-euro-refund', charge: paid.charge.id, payment_intent: paid.intent.id, status: 'succeeded', amount: 6150, currency: 'eur', created: edge.at + 60, livemode: false, balance_transaction: 'synthetic-euro-txn-refund' }
  edge.objects.set(refund.id, refund)
  edge.transactions.set(refund.balance_transaction, { object: 'balance_transaction', id: refund.balance_transaction, type: 'refund', source: refund.id, amount: -6150, fee: 0, net: -6150, currency: 'eur', status: 'available', created: edge.at + 60, available_on: edge.at + 60 })
  await deliverProcessorEvent(h, edge.event('synthetic-euro-refunded', 'refund.created', refund, edge.at + 60))

  const month = async () => {
    const reports = await Promise.all(['tax', 'credits', 'refunds', 'collections'].map(metric => api(`reports/${metric}?period=2026-10`)))
    assert.deepEqual([...new Set(reports.map(row => row.reportingCurrency))], ['EUR'])
    return reports.map(row => row.totalCents)
  }
  assert.deepEqual(await month(), [2300, 0, -6150, 12300], 'The cash is back; revenue and VAT wait for the credit')

  // 61.50 is under the number of the US dollar limit, and still needs a second person.
  await applyPolicy(h, owner, 'credit.policy', { two_person_above: '1000' })
  const request = { invoice, amount: '61.50', refund: refund.id, reason: 'Half the order returned' }
  assert.equal((await api('credit.issue', request, 409)).error, 'second_approver_required')
  const prepared = await api('credit.prepare', request)
  assert.equal((await api('credit.approve', { request: prepared.request }, 409)).error, 'second_approver_required')
  assert.deepEqual(await month(), [2300, 0, -6150, 12300])
  await h.api('credit.approve', finance, { request: prepared.request })
  assert.deepEqual(await month(), [1150, 6150, -6150, 12300])
  const [credit] = (await api(`invoices/${invoice}`)).credits
  assert.deepEqual([credit.currency, credit.amount_cents, credit.subtotal_cents, credit.tax_cents], ['EUR', 6150, 5000, 1150])
  console.log('A refund made in Stripe in EUR: second approver under a US dollar limit, one credit, and lower VAT and revenue for its month passed')
}
