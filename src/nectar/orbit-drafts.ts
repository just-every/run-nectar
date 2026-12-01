import type { Bindings } from '../auth.server'
import { actorLabel, requireCapability, requireMember, requireOwner, type Actor } from './actor'
import { requireBusiness } from './business'
import { all, commit, fingerprint, guard, insist, newId, now, one, parseJson, sha256Hex, stmt } from './core'
import { assertSameCurrency } from './currency'
import { addMonthsClamped, requireDate } from './dates'
import { Input } from './input'
import { requireFreshFactor } from './mfa'
import { subscriptionCreation } from './subscriptions'

const PRICE_SOURCE = `FROM nc_prices p JOIN nc_products product ON product.id=p.product_id
  LEFT JOIN nc_price_intervals interval ON interval.price_id=p.id`
const ELIGIBLE_PRICE = `p.status='active' AND product.status='active' AND p.pricing_model='simple'
  AND p.kind IN ('seat','flat') AND COALESCE(interval.interval_unit,'month')='month'
  AND COALESCE(interval.interval_count,1)=1 AND COALESCE(interval.billing_timing,'arrears')='arrears'`

export interface OrbitPriceLabel {
  product_name: string
  version: number
  nickname: string | null
}
type QuoteTerms = { quantity: number; term_months: number; start_date: string }
type ReceivedDeal = { id: string; won_stage: string; payload_hash: string; erased_at: number | null }
interface DraftRow extends QuoteTerms, OrbitPriceLabel {
  id: string
  deal_ref: string
  won_stage: string
  customer_id: string
  customer_name: string
  price_id: string
  kind: 'flat' | 'seat'
  unit_amount: string
  currency: string
  created_at: number
  subscription_id: string | null
  approved_terms_json: string | null
  approved_by: string | null
  approved_at: number | null
}

export const orbitPrices = async (env: Bindings, actor: Actor) => {
  requireOwner(actor)
  return await all<OrbitPriceLabel & { id: string }>(env, `SELECT p.id, p.nickname, p.version, product.name AS product_name
    ${PRICE_SOURCE} WHERE ${ELIGIBLE_PRICE} ORDER BY product.name,p.version`)
}

async function orbitPrice(env: Bindings, id: string) {
  const price = await one(env, `SELECT p.* ${PRICE_SOURCE} WHERE p.id=? AND ${ELIGIBLE_PRICE}`, id)
  insist(price, 'orbit_price_unavailable', 409)
  return price
}

const priceGuard = (env: Bindings, id: string) =>
  guard(env, 'orbit_price_unavailable', `EXISTS(SELECT 1 ${PRICE_SOURCE} WHERE p.id=? AND ${ELIGIBLE_PRICE})`, id)

export async function orbitMappings(env: Bindings, actor: Actor) {
  requireOwner(actor)
  return await all(env, 'SELECT * FROM nc_orbit_price_mappings ORDER BY product_code')
}

export async function saveOrbitMapping(env: Bindings, actor: Actor, input: Input) {
  requireOwner(actor)
  await requireFreshFactor(env, actor)
  await requireBusiness(env)
  const product = input.text('product_code', { max: 100 })
  const stage = input.text('won_stage', { max: 100 })
  const price = input.text('price', { max: 100 })
  await orbitPrice(env, price)
  await commit(env, [
    priceGuard(env, price),
    stmt(env, `INSERT INTO nc_orbit_price_mappings(product_code,won_stage,price_id) VALUES (?,?,?)
      ON CONFLICT(product_code) DO UPDATE SET won_stage=excluded.won_stage,price_id=excluded.price_id`, product, stage, price),
  ], { actor: actorLabel(actor), action: 'orbit.mapping.save', subject: product, detail: { stage, price } })
  return { product_code: product, won_stage: stage, price }
}

function quoteTerms(input: Input): QuoteTerms {
  const quantity = input.integer('quantity', { min: 1, max: 1_000_000 })!
  const termMonths = input.integer('term_months', { min: 1, max: 36 })!
  insist([1, 12, 24, 36].includes(termMonths), 'invalid_contract_term')
  const startDate = requireDate(input.text('start_date', { max: 10 }), 'start_date')
  addMonthsClamped(startDate, termMonths)
  return { quantity, term_months: termMonths, start_date: startDate }
}

async function existingDraft(env: Bindings, key: string) {
  return await one<ReceivedDeal>(env, `SELECT d.id,d.won_stage,d.payload_hash,c.erased_at
    FROM nc_orbit_drafts d JOIN nc_customers c ON c.id=d.customer_id WHERE d.deal_key=?`, key)
}

export async function receiveOrbitDeal(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'orbit.intake')
  await requireBusiness(env)
  input.only(['deal_id', 'stage', 'product_code', 'customer_external_id', 'quantity', 'term_months', 'start_date'])
  const deal = input.text('deal_id', { max: 100 })
  const stage = input.text('stage', { max: 100 })
  const product = input.text('product_code', { max: 100 })
  const key = await sha256Hex(deal)
  const existing = await existingDraft(env, key)
  insist(!existing?.erased_at, 'customer_erased', 410)
  const mapping = await one(env, 'SELECT won_stage,price_id FROM nc_orbit_price_mappings WHERE product_code=?', product)
  if (existing?.won_stage !== stage) {
    if (mapping && mapping.won_stage !== stage) return { ignored: true }
    if (!mapping && !await one(env, 'SELECT 1 FROM nc_orbit_price_mappings WHERE won_stage=? LIMIT 1', stage)) return { ignored: true }
    insist(mapping, 'orbit_product_unmapped', 409)
  }

  const terms = quoteTerms(input)
  const external = input.text('customer_external_id', { max: 100 })
  const hash = await fingerprint({ stage, product, external, terms })
  const replay = (draft: ReceivedDeal) => {
    insist(!draft.erased_at, 'customer_erased', 410)
    insist(draft.payload_hash === hash, 'orbit_deal_changed', 409)
    return { id: draft.id, replayed: true }
  }
  if (existing) return replay(existing)

  const customer = await one(env, "SELECT id,currency FROM nc_customers WHERE external_id=? AND status='active' AND erased_at IS NULL", external)
  insist(customer, 'customer_not_found', 404)
  const price = await orbitPrice(env, mapping!.price_id)
  assertSameCurrency(customer.currency, price.currency)
  insist(price.kind === 'seat' || terms.quantity === 1, 'orbit_flat_quantity')
  const id = newId()
  try {
    await commit(env, [
      guard(env, 'orbit_credential_revoked', "EXISTS(SELECT 1 FROM nc_agent_keys WHERE id=? AND scopes='orbit' AND revoked_at IS NULL)", actor.id),
      guard(env, 'orbit_mapping_changed', 'EXISTS(SELECT 1 FROM nc_orbit_price_mappings WHERE product_code=? AND won_stage=? AND price_id=?)', product, stage, price.id),
      guard(env, 'orbit_customer_changed', "EXISTS(SELECT 1 FROM nc_customers WHERE id=? AND external_id=? AND status='active' AND erased_at IS NULL AND currency=?)", customer.id, external, price.currency),
      priceGuard(env, price.id),
      stmt(env, `INSERT INTO nc_orbit_drafts(id,deal_key,deal_ref,won_stage,payload_hash,customer_id,price_id,quantity,term_months,start_date,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`, id, key, deal, stage, hash, customer.id, price.id, terms.quantity, terms.term_months, terms.start_date, now()),
    ], { actor: actorLabel(actor), action: 'orbit.draft.receive', subject: id, detail: { deal, stage, product, price: price.id, ...terms } })
  } catch (error) {
    const winner = await existingDraft(env, key)
    if (winner) return replay(winner)
    throw error
  }
  return { id, replayed: false }
}

const DRAFTS = `SELECT d.id,d.deal_ref,d.won_stage,d.customer_id,c.name AS customer_name,d.price_id,p.nickname,p.kind,p.version,p.unit_amount,p.currency,
    product.name AS product_name,d.quantity,d.term_months,d.start_date,d.created_at,d.subscription_id,d.approved_terms_json,d.approved_by,d.approved_at
    FROM nc_orbit_drafts d JOIN nc_customers c ON c.id=d.customer_id
    JOIN nc_prices p ON p.id=d.price_id JOIN nc_products product ON product.id=p.product_id`

function draftView({ approved_terms_json, ...record }: DraftRow) {
  return { ...record, approved_terms: parseJson<QuoteTerms | null>(approved_terms_json, null) }
}

export async function orbitDrafts(env: Bindings, actor: Actor) {
  requireMember(actor, 'read')
  const drafts = await all<DraftRow>(env, `${DRAFTS} WHERE c.erased_at IS NULL ORDER BY d.subscription_id IS NULL DESC,d.created_at DESC,d.id LIMIT 200`)
  return drafts.map(draftView)
}

export async function orbitDraft(env: Bindings, actor: Actor, id: string) {
  requireMember(actor, 'read')
  const draft = await one<DraftRow>(env, `${DRAFTS} WHERE d.id=? AND c.erased_at IS NULL`, id)
  insist(draft, 'orbit_draft_not_found', 404)
  return draftView(draft)
}

export async function approveOrbitDraft(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  input.only(['draft', 'quantity', 'term_months', 'start_date', 'returnTo'])
  const draft = await orbitDraft(env, actor, input.text('draft', { max: 100 }))
  insist(!draft.subscription_id, 'orbit_draft_already_approved', 409)
  const terms = quoteTerms(input)
  const price = await orbitPrice(env, draft.price_id)
  insist(price.kind === 'seat' || terms.quantity === 1, 'orbit_flat_quantity')
  const subscription = await subscriptionCreation(env, actor, Input.of({
    customer: draft.customer_id, price: [draft.price_id], quantity: [String(terms.quantity)],
    start_date: terms.start_date, term_months: terms.term_months,
    ...(Number(terms.start_date.slice(8)) > 28 ? { billing_anchor_date: terms.start_date } : {}),
  }))
  const by = actorLabel(actor)
  await commit(env, [
    guard(env, 'orbit_draft_already_approved', 'EXISTS(SELECT 1 FROM nc_orbit_drafts WHERE id=? AND subscription_id IS NULL)', draft.id),
    guard(env, 'orbit_customer_changed', "EXISTS(SELECT 1 FROM nc_customers WHERE id=? AND status='active' AND erased_at IS NULL)", draft.customer_id),
    priceGuard(env, draft.price_id),
    ...subscription.statements,
    stmt(env, 'UPDATE nc_orbit_drafts SET subscription_id=?,approved_terms_json=?,approved_by=?,approved_at=? WHERE id=?',
      subscription.id, JSON.stringify(terms), by, now(), draft.id),
  ], [subscription.audit, { actor: by, action: 'orbit.draft.approve', subject: draft.id, detail: { subscription: subscription.id, ...terms } }])
  return { id: draft.id, subscription: subscription.id }
}
