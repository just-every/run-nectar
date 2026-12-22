// One-time charge records are immutable. Only invoice issue consumes them.
import type { Bindings } from '../auth.server'
import { actorLabel, requireCapability, type Actor } from './actor'
import { requirePrice } from './catalog'
import { all, commit, guard, insist, newId, now, one, parseJson, stmt, type Row } from './core'
import { canonicalDecimal, cents, lineCents, micros, plainMoney } from './decimal'
import { requireDate } from './dates'
import type { Input } from './input'
import { rateQuantityPrice, storedQuantityPrice } from './price-model'
import type { ChargeIn } from './charge-lines'
import { assertSameCurrency, billingCurrency, customerCurrencyGuard } from './currency'
import { assuranceCharge } from './assurance'
import { CANCELLED, RETIRED_CHARGE } from './planned-bill-sql'

export interface ChargeRecord {
  id: string
  customer: string
  subscription: string | null
  priceId: string | null
  description: string
  quantity: string
  unit: string
  amountCents: number
  currency: string
  taxable: boolean
  effectiveDate: string
  evidence: Row
}

export function insertCharge(env: Bindings, actor: Actor, charge: ChargeRecord) {
  return stmt(env, 'INSERT INTO nc_charges (id,customer_id,subscription_id,price_id,description,quantity,unit_amount,amount_cents,currency,taxable,effective_date,pricing_evidence_json,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    charge.id, charge.customer, charge.subscription, charge.priceId, charge.description, charge.quantity, charge.unit,
    charge.amountCents, charge.currency, charge.taxable ? 1 : 0, charge.effectiveDate, JSON.stringify(charge.evidence), actorLabel(actor), now())
}

/** Stage the recomputed approved amount in the same transaction as the proposal decision. */
export function rampCatchUpCharge(env: Bindings, actor: Actor, proposal: string, source: string, link: Row,
  charge: Pick<ChargeRecord, 'customer' | 'subscription' | 'description' | 'amountCents' | 'currency' | 'taxable' | 'effectiveDate'>) {
  const id = newId()
  const evidence = { assuranceCase: source, assurance: link, rampCatchUpProposal: proposal, customAmountCents: charge.amountCents, approval: 'requires invoice approval before issue' }
  return {
    id,
    statement: insertCharge(env, actor, { ...charge, id, priceId: null, quantity: '1.00', unit: plainMoney(charge.amountCents), evidence }),
  }
}

export const chargeInput = (r: Row): ChargeIn => ({ id: r.id, description: r.description, quantity: r.quantity, unitAmount: r.unit_amount, amountCents: r.amount_cents, taxable: !!r.taxable, priceId: r.price_id, date: r.effective_date, evidence: parseJson(r.pricing_evidence_json, {}) })

export async function pendingCharges(env: Bindings, subscription: string, before: string) {
  return (await all(env, 'SELECT * FROM nc_charges WHERE subscription_id=? AND invoice_id IS NULL AND effective_date<? ORDER BY effective_date,id', subscription, before)).map(chargeInput)
}

/** A caller's own lasting reference names one sale: a charge, or a proposed one-off invoice. */
export const CHARGE_REFERENCE = `SELECT id FROM nc_charges WHERE json_extract(pricing_evidence_json,'$.callerReference')=? AND NOT ${RETIRED_CHARGE}`
export const INVOICE_REFERENCE = `SELECT id FROM nc_proposals WHERE json_extract(payload_json,'$.one_off_invoice')=1 AND json_extract(payload_json,'$.reference')=? AND status<>'rejected' AND NOT ${CANCELLED}`

/** The amount of one charge: an active catalogue price for a quantity, or a stated total. */
export async function chargeTerms(env: Bindings, input: Input, currency: string) {
  const priceId = input.text('price', { max: 100, optional: true }) || null
  insist(!(priceId && input.has('amount')), 'choose_price_or_custom_amount')
  let description = input.text('description', { max: 300, optional: true }), quantity = '1.00', unit = '', amountCents: number, taxable: boolean, evidence: Row
  if (priceId) {
    const price = await requirePrice(env, priceId)
    assertSameCurrency(currency, price.currency)
    insist(price.status === 'active', 'price_retired', 409)
    quantity = canonicalDecimal(input.text('quantity', { max: 24, optional: true }) || '1', 'quantity')
    const model = price.pricing_model === 'simple' ? null : rateQuantityPrice(storedQuantityPrice(price as any)!, micros(quantity))
    amountCents = model?.amountCents ?? Number(lineCents(micros(price.unit_amount), micros(quantity)))
    unit = model ? '' : price.unit_amount
    description ||= `${price.product_name}${price.nickname ? ` — ${price.nickname}` : ''} (v${price.version})`
    taxable = !!price.taxable; evidence = { price: priceId, version: price.version, ...(model?.evidence ?? { unit, quantity }) }
  } else {
    amountCents = cents(input.text('amount', { max: 20 }))
    insist(description, 'missing_description')
    unit = plainMoney(amountCents); taxable = input.flag('taxable'); evidence = { customAmountCents: amountCents, approval: 'requires invoice approval before issue' }
  }
  insist(Number.isSafeInteger(amountCents) && amountCents > 0 && amountCents <= 100_000_000_000, 'invalid_amount')
  return { priceId, description, quantity, unit, amountCents, taxable, evidence }
}

export async function addCharge(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'records')
  const customer = await one(env, "SELECT * FROM nc_customers WHERE id=? AND status='active'", input.text('customer', { max: 100 }))
  insist(customer, 'customer_not_found', 404)
  const currency = billingCurrency(input.text('currency', { max: 3, optional: true }), billingCurrency(customer.currency))
  assertSameCurrency(currency, customer.currency)
  const subscription = input.text('subscription', { max: 100, optional: true }) || null
  const date = requireDate(input.text('effective_date', { max: 10 }), 'effective_date')
  if (subscription) {
    const sub = await one(env, 'SELECT * FROM nc_subscriptions WHERE id=? AND customer_id=?', subscription, customer.id)
    insist(sub && sub.billing_mode === 'live', 'subscription_not_live', 409)
    insist(date >= (sub.cutover_start || sub.start_date) && (!sub.end_date || date < sub.end_date), 'invalid_effective_date')
  }
  const terms = await chargeTerms(env, input, currency), { priceId, amountCents: amount, evidence } = terms
  if (!priceId) evidence.preparedBy = actorLabel(actor)
  const reference = input.text('reference', { max: 120, optional: true })
  if (reference) {
    const used = await one(env, `SELECT * FROM nc_charges WHERE id IN (${CHARGE_REFERENCE})`, reference), sold = await one(env, INVOICE_REFERENCE, reference)
    const same = used && used.customer_id === customer.id && used.subscription_id === subscription && used.price_id === priceId && used.effective_date === date
      && used.amount_cents === amount && used.description === terms.description && used.quantity === terms.quantity && !!used.taxable === terms.taxable
    if (same) return { id: customer.id, charge: used.id as string, replayed: true }
    insist(!used && !sold, 'reference_in_use', 409, used ? { charge: used.id, invoice: used.invoice_id } : { proposal: sold?.id })
    evidence.callerReference = reference
  }
  const linked = await assuranceCharge(env, actor, input, customer.id, subscription, amount)
  if (linked) { insist(!priceId, 'assurance_fix_custom_amount_only'); Object.assign(evidence, linked.evidence) }
  const id = newId()
  await commit(env, [customerCurrencyGuard(env, customer.id, currency),...(linked?.guards ?? []),
    ...(reference ? [guard(env, 'reference_in_use', `NOT EXISTS(${CHARGE_REFERENCE}) AND NOT EXISTS(${INVOICE_REFERENCE})`, reference, reference)] : []),
    insertCharge(env, actor, { ...terms, id, customer: customer.id, subscription, currency, effectiveDate: date })],
    { actor: actorLabel(actor), action: 'charge.add', subject: id, detail: { customer: customer.id, subscription, price: priceId, amount, currency, date } })
  return { id: customer.id, charge: id }
}
