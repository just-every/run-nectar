// The parts of Stripe's API that only a connected Nectar asks for: events and balance
// transactions. The account pays out in Australian dollars, so a charge in US dollars is
// converted on the balance transaction, as Stripe's OpenAPI text describes exchange_rate.
const RATE = 1.5
export const moreOfStripe = stripe => ({ request, resource, itemId, problem }) => {
  if (request.method !== 'GET' || !itemId) return null
  if (resource === 'events') { const row = stripe.events.find(row => row.id === itemId); return row ? Response.json(row) : problem(404, { code: 'resource_missing', message: `No such event: '${itemId}'` }) }
  if (resource === 'payment_intents' && !stripe.intents.has(itemId)) { // the one behind a charge Stripe Billing or the Dashboard made
    const paid = stripe.charges.findLast(row => row.payment_intent === itemId)
    return paid ? Response.json({ id: itemId, object: 'payment_intent', amount: paid.amount, amount_capturable: 0, amount_received: paid.paid ? paid.amount : 0, cancellation_reason: null, capture_method: 'automatic', created: paid.created, currency: paid.currency, customer: paid.customer, description: paid.description, last_payment_error: null, latest_charge: paid.id, livemode: true, metadata: paid.metadata, payment_method: paid.payment_method, payment_method_types: ['card'], status: paid.paid ? 'succeeded' : 'requires_payment_method' }) : null
  }
  if (resource !== 'balance_transactions') return null
  const charge = stripe.charges.find(row => row.balance_transaction === itemId), refund = stripe.refunds.find(row => row.balance_transaction === itemId), source = charge ?? refund
  if (!source) return problem(404, { code: 'resource_missing', message: `No such balance transaction: '${itemId}'` })
  const converted = source.currency !== 'aud', gross = Math.round(source.amount * (converted ? RATE : 1)), amount = refund ? -gross : gross, fee = refund ? 0 : Math.round(gross * 0.0175) + 30
  return Response.json({ id: itemId, object: 'balance_transaction', amount, available_on: source.created + 2 * 86400, balance_type: 'payments', created: source.created, currency: 'aud', description: null, exchange_rate: converted ? RATE : null, fee, fee_details: [], net: amount - fee, reporting_category: refund ? 'refund' : 'charge', source: source.id, status: stripe.now >= source.created + 2 * 86400 ? 'available' : 'pending', type: refund ? 'refund' : 'charge' })
}
