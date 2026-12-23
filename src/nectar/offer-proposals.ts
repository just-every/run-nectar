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
import { currentLinkTerms, linkTerms, newLinkTerms, paymentLinkAuthorization, paymentLinkCheckoutDates, paymentLinkHasCapacity, paymentLinkPrices, type LinkTerms } from './payment-links'
import { closedInvoiceLink, invoiceLinkTerms } from './payment-links-invoice'
import { releaseReason } from './payment-links-payment'
import { START_WITHIN, startWithinDays } from './payment-links-start'
import { priceStatements } from './price-drafts'
import { BILL_EXISTING_HOW } from './saved-card'
import { standingApproval } from './standing-terms'

const LINK = ['name', 'kind', 'max_uses']
const RENEWAL = ['months', 'auto_renew', 'notice_days', 'uplift_percent']
const FIELDS = ['payment_link', ...LINK, 'new_product', 'new_price', 'prices', 'seats_min', 'seats_max', 'trial_days', START_WITHIN, 'promotion_code', ...RENEWAL, 'automatic_charges', 'amount', 'description', 'taxable', 'invoice']
const PRICE = ['kind', 'unit_amount', 'nickname', 'taxable', 'quantity', 'interval', 'billing_timing']

const intervalMonths = (product: Row) => product.interval === 'year' ? 12 : 1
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
  if (input.has('invoice')) {
    // The invoice names its own amount, tax and customer; the page takes one payment.
    input.only(['payment_link', 'name', 'kind', 'invoice'])
    insist((input.text('kind', { max: 20, optional: true }) || 'one_time') === 'one_time', 'invalid_payment_link_kind', 400, { kinds: ['one_time'] })
    return { payment_link: true, name: input.text('name', { max: 160, optional: true }) || 'Invoice payment', kind: 'one_time', max_uses: null, invoice: input.text('invoice', { max: 100 }) }
  }
  const kind = input.text('kind', { max: 20, optional: true }) || 'subscription'
  insist(kind === 'subscription' || kind === 'one_time', 'invalid_payment_link_kind', 400, { kinds: ['subscription', 'one_time'] })
  const link = { payment_link: true, name: input.text('name', { max: 160 }), kind, max_uses: input.integer('max_uses', { min: 1, max: 1000000, optional: true }) }
  if (kind === 'one_time') {
    input.only(['payment_link', ...LINK, 'amount', 'description', 'taxable'])
    return { ...link, amount: canonicalDecimal(input.text('amount', { max: 20 }), 'amount'), description: input.text('description', { max: 300 }), taxable: stated(input, 'taxable') }
  }
  input.only(FIELDS.filter(field => !['amount', 'description', 'taxable'].includes(field)))
  for (const field of RENEWAL) insist(input.has(field), `missing_${field}`)
  const terms = { ...link, trial_days: input.integer('trial_days', { min: 0, max: 365, optional: true }) ?? 0, ...(input.has(START_WITHIN) ? { [START_WITHIN]: startWithinDays(input).startWithinDays } : {}), promotion_code: input.text('promotion_code', { max: 40, optional: true }),
    months: input.integer('months', { min: 1, max: 120 }), auto_renew: stated(input, 'auto_renew'), notice_days: input.integer('notice_days', { min: 1, max: 365 }), uplift_percent: input.text('uplift_percent', { max: 24 }),
    ...Object.fromEntries(['seats_min', 'seats_max'].filter(field => input.has(field)).map(field => [field, input.integer(field, { min: 1, max: 1000000 })])),
    ...(input.has('automatic_charges') && stated(input, 'automatic_charges') ? { automatic_charges: true } : {}) }
  insist(['new_product', 'new_price', 'prices'].filter(field => input.has(field)).length === 1, 'new_product_or_prices_required')
  if (input.has('prices')) {
    const prices = input.json('prices')
    insist(Array.isArray(prices) && prices.length > 0 && prices.length <= 20, 'items_required')
    return { ...terms, prices: prices.map(value => {
      const line = Input.of(record(value, 'invalid_prices'))
      line.only(['price', 'quantity'])
      return { price: line.text('price', { max: 100 }), quantity: line.integer('quantity', { min: 1, max: 1000000, optional: true }) ?? 1 }
    }) }
  }
  if (input.has('new_price')) {
    const price = Input.of(record(input.json('new_price'), 'invalid_new_price'))
    price.only(['product', ...PRICE])
    return { ...terms, new_price: { product: price.text('product', { max: 100 }), ...readNewPrice(price) } }
  }
  const product = Input.of(record(input.json('new_product'), 'invalid_new_product'))
  product.only(['code', 'name', 'description', 'features', ...PRICE])
  const code = product.text('code', { max: 60 }).toLowerCase()
  insist(CODE.test(code), 'invalid_code')
  const features = [...new Set(product.list('features').map(feature => feature.toLowerCase()))]
  insist(features.length <= 50 && features.every(feature => CODE.test(feature)), 'invalid_feature')
  return { ...terms, new_product: { product: newId(), code, name: product.text('name', { max: 120 }), description: product.text('description', { max: 500, optional: true }), features, ...readNewPrice(product) } }
}

function readNewPrice(product: Input) {
  const priceKind = product.text('kind', { max: 10 })
  insist(priceKind === 'flat' || priceKind === 'seat', 'invalid_price_kind', 400, { kinds: ['flat', 'seat'] })
  const unitAmount = canonicalDecimal(product.text('unit_amount', { max: 24 }), 'unit_amount')
  insist(micros(unitAmount) <= 1_000_000n * 1_000_000n, 'invalid_unit_amount')
  const timing = product.text('billing_timing', { max: 10, optional: true }) || 'arrears'
  insist(timing === 'advance' || timing === 'arrears', 'invalid_billing_timing')
  const interval = product.text('interval', { max: 10, optional: true }) || 'month'
  insist(interval === 'month' || interval === 'year', 'invalid_interval', 400, { intervals: ['month', 'year'] })
  return { price: newId(), kind: priceKind, unit_amount: unitAmount, nickname: product.text('nickname', { max: 80, optional: true }) || (interval === 'year' ? 'Yearly' : 'Monthly'), ...(interval === 'year' ? { interval } : {}), taxable: stated(product, 'taxable'),
    quantity: product.integer('quantity', { min: 1, max: 1000000, optional: true }) ?? 1, billing_timing: timing }
}
/** The next price of a product already sold: a yearly plan, or a new price for new buyers. */
async function priceOfProduct(env: Bindings, asked: Row, saved: boolean): Promise<Row> {
  const product = await one(env, 'SELECT * FROM nc_products WHERE id=? OR code=?', asked.product, String(asked.product).toLowerCase())
  insist(product, 'product_not_found', 404)
  insist(product.status === 'active', 'product_archived', 409)
  return saved ? asked : { ...asked, product: product.id, code: product.code, name: product.name,
    version: (await one<{ v: number }>(env, 'SELECT COALESCE(MAX(version),0)+1 AS v FROM nc_prices WHERE product_id=?', product.id))!.v }
}

export async function offerPlan(env: Bindings, business: Business, payload: Row, saved: boolean) {
  insist(business.currency === 'USD', 'payment_link_currency_unsupported', 409)
  const offer = saved ? payload : readOffer(payload)
  if (offer.new_price) offer.new_price = await priceOfProduct(env, offer.new_price, saved)
  const created = (offer.new_product ?? offer.new_price) as Row | undefined
  const prices = await paymentLinkPrices(env)
  if (created) {
    insist(offer.new_price || !await one(env, 'SELECT 1 FROM nc_products WHERE code=?', created.code), 'code_in_use', 409)
    prices.push({ id: created.price, product_id: created.product, product_name: created.name, nickname: created.nickname, kind: created.kind,
      unit_amount: created.unit_amount, taxable: created.taxable ? 1 : 0, billing_timing: created.billing_timing, interval_unit: 'month', interval_count: intervalMonths(created) })
  }
  const lines = created ? [{ price: created.price, quantity: created.quantity }] : (offer.prices ?? []) as { price: string; quantity: number }[]
  const terms = offer.invoice ? await invoiceLinkTerms(env, business, offer.invoice) : await newLinkTerms(env, business, Input.of({ ...offer, price: lines.map(line => line.price), quantity: lines.map(line => String(line.quantity)) }), prices)
  paymentLinkCheckoutDates(terms, clockInstant(env))
  return { normalized: offer, impact: { offer: { terms, creates: created ? { product: created.code, name: created.name, features: created.features ?? [], ...(offer.new_price ? { priceVersion: created.version } : {}) } : null, mode: modeOf(terms),
      ...(terms.kind === 'one_time' && !terms.invoice ? { existingCustomer: `This link always creates a new customer. Do not send it to a customer you already bill. ${BILL_EXISTING_HOW}` } : {}),
      approval: `${modeOf(terms) === 'live' ? 'This offer is live: buyers pay with real cards. It can be approved only while the owner has live payment links turned on at /app/payment-links/live.' : 'This offer is in test mode: it takes no real money, and it does not become live when the Stripe key changes.'} The owner approves on this proposal page with a fresh second factor. ${terms.invoice ? 'The page then takes one payment for this invoice and closes when the invoice is paid or changes. Send its address to that customer.' : 'A subscription offer also waits for any other owner or finance approver.'} ${standingApproval(terms) ?? ''}${terms.debitAuthority ? ' ' : ''}Nothing is created, published or charged before that.` } },
    basis: { offer: await fingerprint({ offer, terms }) } }
}

export async function offerStatements(env: Bindings, actor: Actor, payload: Row, terms: LinkTerms, confirmSingle: boolean) {
  requireOwner(actor)
  const created = (payload.new_product ?? payload.new_price) as Row | undefined, catalog: D1PreparedStatement[] = [], audits: Audit[] = []
  if (created) {
    const draft = { product: created.product, version: created.version ?? 1, currency: 'USD', kind: created.kind, amount: created.unit_amount, meterId: null, taxable: created.taxable,
      nickname: created.nickname, pricing: null, dimensions: {}, billing: { unit: 'month', count: intervalMonths(created), timing: created.billing_timing } }
    const features = (created.features ?? []) as string[]
    if (payload.new_product) {
      catalog.push(productStatement(env, { id: created.product, code: created.code, name: created.name, description: created.description }))
      audits.push({ actor: actorLabel(actor), action: 'product.create', subject: created.product, detail: { code: created.code, name: created.name } })
    }
    catalog.push(...priceStatements(env, actor, draft, created.price), ...features.map(feature => featureStatement(env, actor, created.product, feature)))
    audits.push({ actor: actorLabel(actor), action: 'price.create', subject: created.price, detail: draft },
      ...features.map(feature => ({ actor: actorLabel(actor), action: 'feature.grant', subject: created.product, detail: { feature } })))
  }
  const link = await paymentLinkAuthorization(env, actor, { name: payload.name, terms, maxUses: payload.max_uses, confirmSingle }, catalog)
  return { statements: link.statements, audits: [...audits, link.audit],
    result: { link: link.id, path: link.path, linkStatus: link.approved ? 'active' : 'pending_second_approval', ...(created ? { product: created.product, price: created.price } : {}) } }
}

/** Whether a buyer can use the link this minute, by the same checks the buyer meets. */
export async function linkStatus(env: Bindings, row: Row) {
  if (row.approval_status !== 'approved') return row.approval_status === 'pending' ? 'pending_second_approval' : 'rejected'
  try { await currentLinkTerms(env, row) } catch (error) {
    const terms = linkTerms(row)
    if (error instanceof NectarError && error.code === 'payment_link_terms_changed' && terms.invoice) return closedInvoiceLink(env, terms)
    if (error instanceof NectarError && error.status < 500) return ({ payment_link_unavailable: 'inactive', payment_link_test_mode_required: 'live_off', payment_link_mode_changed: 'other_mode' } as Record<string, string>)[error.code] ?? 'terms_changed'
    throw error
  }
  return paymentLinkHasCapacity(row) ? 'active' : 'full'
}

/** What the approved link is doing now, for the agent that prepared it. */
export async function offerState(env: Bindings, link: string) {
  const row = await one(env, 'SELECT * FROM nc_payment_links WHERE id=?', link)
  if (!row) return null
  // A payment of an issued invoice names its customer in the attribution only. The public page never says whose
  // address was typed there; the agent that prepared the link reads here when it already belongs to a customer.
  const signups = await all(env, `SELECT a.id,a.status,a.proof_json,c.id AS customer_id,a.subscription_id,a.invoice_id,a.payment_id,a.completed_at,c.external_id,
    (SELECT o.id FROM nc_customers o WHERE a.billing_email<>'' AND o.billing_email=a.billing_email COLLATE NOCASE AND o.id IS NOT c.id AND o.erased_at IS NULL
      AND (c.id IS NULL OR o.created_at<c.created_at OR o.created_at=c.created_at AND o.rowid<c.rowid) ORDER BY o.created_at,o.rowid LIMIT 1) AS existing_id
    FROM nc_payment_link_attempts a
    LEFT JOIN nc_payment_link_attributions n ON n.id=a.id LEFT JOIN nc_customers c ON c.id=COALESCE(a.customer_id,n.customer_id)
    WHERE a.link_id=? AND c.erased_at IS NULL AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (a.id,c.id))
    ORDER BY a.created_at DESC,a.id LIMIT 20`, link)
  return { id: row.id, mode: modeOf(parseJson(row.terms_json, null)), status: await linkStatus(env, row),
    path: `/pay-links/${row.id}`, url: `${env.AUTH_ORIGIN}/pay-links/${row.id}`, totalCents: parseJson<Row>(row.terms_json, {}).totalCents, currency: 'USD',
    uses: row.used_count, reserved: row.reserved_count, maxUses: row.max_uses,
    signups: signups.map(signup => ({ id: signup.id, status: signup.status, customer: signup.customer_id, externalId: signup.external_id, subscription: signup.subscription_id,
      invoice: signup.invoice_id, payment: signup.payment_id, completedAt: signup.completed_at,
      ...(signup.existing_id && ['complete', 'expired'].includes(signup.status) ? { refused: releaseReason(signup), existingCustomer: signup.existing_id,
        next: `This address already belongs to customer ${signup.existing_id}. ${signup.status === 'complete' ? 'The link created a second customer record; tell the owner. ' : ''}${BILL_EXISTING_HOW}` } : {}) })) }
}
