// The first thing a company sells, prepared by an agent: a new product and its
// monthly price (or prices already in the catalog), or a one-time amount, with
// the payment link a buyer opens. Preparation saves terms and writes no catalog
// or link. Approval is the owner's own link authorization: a fresh factor, the
// reviewed tax policy, the mode the offer was prepared in and any second approver all apply.
import type { Bindings } from '../auth.server'
import { actorLabel, requireOwner, type Actor } from './actor'
import type { Business } from './business'
import { CODE, featureStatement, productStatement } from './catalog'
import { clockInstant } from './clock'
import { all, fingerprint, insist, NectarError, newId, one, parseJson, type Audit, type Row } from './core'
import { canonicalDecimal, micros } from './decimal'
import { Input } from './input'
import { modeOf } from './live-payment-links'
import { currentLinkTerms, newLinkTerms, paymentLinkAuthorization, paymentLinkCheckoutDates, paymentLinkHasCapacity, paymentLinkPrices, type LinkTerms } from './payment-links'
import { priceStatements } from './price-drafts'

const LINK = ['name', 'kind', 'max_uses']
const RENEWAL = ['months', 'auto_renew', 'notice_days', 'uplift_percent']
const FIELDS = ['payment_link', ...LINK, 'new_product', 'prices', 'trial_days', 'promotion_code', ...RENEWAL, 'amount', 'description', 'taxable']
const PRODUCT = ['code', 'name', 'description', 'features', 'kind', 'unit_amount', 'nickname', 'taxable', 'quantity', 'billing_timing']

const record = (value: unknown, code: string): Record<string, unknown> => {
  insist(value && typeof value === 'object' && !Array.isArray(value), code)
  return value as Record<string, unknown>
}
/** Tax treatment is the company's fact. An agent states it; Nectar never assumes it. */
function stated(input: Input, name: string) {
  insist(input.has(name), `missing_${name}`)
  const value = input.json(name)
  insist(typeof value === 'boolean', `invalid_${name}`)
  return value
}

/** Reads what the agent sent. Record IDs for the new product and price are fixed
 * here, so the reviewed terms name the records that approval creates. */
function readOffer(payload: Row): Row {
  const input = Input.of(payload)
  input.only(FIELDS)
  const kind = input.text('kind', { max: 20, optional: true }) || 'subscription'
  insist(kind === 'subscription' || kind === 'one_time', 'invalid_payment_link_kind', 400, { kinds: ['subscription', 'one_time'] })
  const link = { payment_link: true, name: input.text('name', { max: 160 }), kind, max_uses: input.integer('max_uses', { min: 1, max: 1000000, optional: true }) }
  if (kind === 'one_time') {
    input.only(['payment_link', ...LINK, 'amount', 'description', 'taxable'])
    return { ...link, amount: canonicalDecimal(input.text('amount', { max: 20 }), 'amount'), description: input.text('description', { max: 300 }), taxable: stated(input, 'taxable') }
  }
  input.only(FIELDS.filter(field => !['amount', 'description', 'taxable'].includes(field)))
  for (const field of RENEWAL) insist(input.has(field), `missing_${field}`)
  const terms = { ...link, trial_days: input.integer('trial_days', { min: 0, max: 365, optional: true }) ?? 0, promotion_code: input.text('promotion_code', { max: 40, optional: true }),
    months: input.integer('months', { min: 1, max: 120 }), auto_renew: stated(input, 'auto_renew'), notice_days: input.integer('notice_days', { min: 1, max: 365 }), uplift_percent: input.text('uplift_percent', { max: 24 }) }
  insist(input.has('new_product') !== input.has('prices'), 'new_product_or_prices_required')
  if (input.has('prices')) {
    const prices = input.json('prices')
    insist(Array.isArray(prices) && prices.length > 0 && prices.length <= 20, 'items_required')
    return { ...terms, prices: prices.map(value => {
      const line = Input.of(record(value, 'invalid_prices'))
      line.only(['price', 'quantity'])
      return { price: line.text('price', { max: 100 }), quantity: line.integer('quantity', { min: 1, max: 1000000, optional: true }) ?? 1 }
    }) }
  }
  const product = Input.of(record(input.json('new_product'), 'invalid_new_product'))
  product.only(PRODUCT)
  const code = product.text('code', { max: 60 }).toLowerCase()
  insist(CODE.test(code), 'invalid_code')
  const priceKind = product.text('kind', { max: 10 })
  insist(priceKind === 'flat' || priceKind === 'seat', 'invalid_price_kind', 400, { kinds: ['flat', 'seat'] })
  const unitAmount = canonicalDecimal(product.text('unit_amount', { max: 24 }), 'unit_amount')
  insist(micros(unitAmount) <= 1_000_000n * 1_000_000n, 'invalid_unit_amount')
  const timing = product.text('billing_timing', { max: 10, optional: true }) || 'arrears'
  insist(timing === 'advance' || timing === 'arrears', 'invalid_billing_timing')
  const features = [...new Set(product.list('features').map(feature => feature.toLowerCase()))]
  insist(features.length <= 50 && features.every(feature => CODE.test(feature)), 'invalid_feature')
  return { ...terms, new_product: { product: newId(), price: newId(), code, name: product.text('name', { max: 120 }), description: product.text('description', { max: 500, optional: true }),
    features, kind: priceKind, unit_amount: unitAmount, nickname: product.text('nickname', { max: 80, optional: true }) || 'Monthly', taxable: stated(product, 'taxable'),
    quantity: product.integer('quantity', { min: 1, max: 1000000, optional: true }) ?? 1, billing_timing: timing } }
}

export async function offerPlan(env: Bindings, business: Business, payload: Row, saved: boolean) {
  insist(business.currency === 'USD', 'payment_link_currency_unsupported', 409)
  const offer = saved ? payload : readOffer(payload), created = offer.new_product as Row | undefined
  const prices = await paymentLinkPrices(env)
  if (created) {
    insist(!await one(env, 'SELECT 1 FROM nc_products WHERE code=?', created.code), 'code_in_use', 409)
    prices.push({ id: created.price, product_id: created.product, product_name: created.name, nickname: created.nickname, kind: created.kind,
      unit_amount: created.unit_amount, taxable: created.taxable ? 1 : 0, billing_timing: created.billing_timing })
  }
  const lines = created ? [{ price: created.price, quantity: created.quantity }] : (offer.prices ?? []) as { price: string; quantity: number }[]
  const terms = await newLinkTerms(env, business, Input.of({ ...offer, price: lines.map(line => line.price), quantity: lines.map(line => String(line.quantity)) }), prices)
  paymentLinkCheckoutDates(terms, clockInstant(env))
  return { normalized: offer, impact: { offer: { terms, creates: created ? { product: created.code, name: created.name, features: created.features } : null, mode: modeOf(terms),
      approval: `${modeOf(terms) === 'live' ? 'This offer is live: buyers pay with real cards. It can be approved only while the owner has live payment links turned on at /app/payment-links/live.' : 'This offer is in test mode: it takes no real money, and it does not become live when the Stripe key changes.'} The owner approves on this proposal page with a fresh second factor. A subscription offer also waits for any other owner or finance approver. Nothing is created, published or charged before that.` } },
    basis: { offer: await fingerprint({ offer, terms }) } }
}

export async function offerStatements(env: Bindings, actor: Actor, payload: Row, terms: LinkTerms, confirmSingle: boolean) {
  requireOwner(actor)
  const created = payload.new_product as Row | undefined, catalog: D1PreparedStatement[] = [], audits: Audit[] = []
  if (created) {
    const draft = { product: created.product, version: 1, currency: 'USD', kind: created.kind, amount: created.unit_amount, meterId: null, taxable: created.taxable,
      nickname: created.nickname, pricing: null, dimensions: {}, billing: { unit: 'month', count: 1, timing: created.billing_timing } }
    catalog.push(productStatement(env, { id: created.product, code: created.code, name: created.name, description: created.description }),
      ...priceStatements(env, actor, draft, created.price), ...created.features.map((feature: string) => featureStatement(env, actor, created.product, feature)))
    audits.push({ actor: actorLabel(actor), action: 'product.create', subject: created.product, detail: { code: created.code, name: created.name } },
      { actor: actorLabel(actor), action: 'price.create', subject: created.price, detail: draft },
      ...created.features.map((feature: string) => ({ actor: actorLabel(actor), action: 'feature.grant', subject: created.product, detail: { feature } })))
  }
  const link = await paymentLinkAuthorization(env, actor, { name: payload.name, terms, maxUses: payload.max_uses, confirmSingle }, catalog)
  return { statements: link.statements, audits: [...audits, link.audit],
    result: { link: link.id, path: link.path, linkStatus: link.approved ? 'active' : 'pending_second_approval', ...(created ? { product: created.product, price: created.price } : {}) } }
}

/** Whether a buyer can use the link this minute, by the same checks the buyer meets. */
export async function linkStatus(env: Bindings, row: Row) {
  if (row.approval_status !== 'approved') return row.approval_status === 'pending' ? 'pending_second_approval' : 'rejected'
  try { await currentLinkTerms(env, row) } catch (error) {
    if (error instanceof NectarError && error.status < 500) return ({ payment_link_unavailable: 'inactive', payment_link_test_mode_required: 'live_off', payment_link_mode_changed: 'other_mode' } as Record<string, string>)[error.code] ?? 'terms_changed'
    throw error
  }
  return paymentLinkHasCapacity(row) ? 'active' : 'full'
}

/** What the approved link is doing now, for the agent that prepared it. */
export async function offerState(env: Bindings, link: string) {
  const row = await one(env, 'SELECT * FROM nc_payment_links WHERE id=?', link)
  if (!row) return null
  const signups = await all(env, `SELECT a.id,a.status,a.customer_id,a.subscription_id,a.invoice_id,a.payment_id,a.completed_at,c.external_id FROM nc_payment_link_attempts a
    LEFT JOIN nc_customers c ON c.id=a.customer_id WHERE a.link_id=? AND c.erased_at IS NULL AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (a.id,a.customer_id))
    ORDER BY a.created_at DESC,a.id LIMIT 20`, link)
  return { id: row.id, mode: modeOf(parseJson(row.terms_json, null)), status: await linkStatus(env, row),
    path: `/pay-links/${row.id}`, url: `${env.AUTH_ORIGIN}/pay-links/${row.id}`, totalCents: parseJson<Row>(row.terms_json, {}).totalCents, currency: 'USD',
    uses: row.used_count, reserved: row.reserved_count, maxUses: row.max_uses,
    signups: signups.map(signup => ({ id: signup.id, status: signup.status, customer: signup.customer_id, externalId: signup.external_id, subscription: signup.subscription_id,
      invoice: signup.invoice_id, payment: signup.payment_id, completedAt: signup.completed_at })) }
}
