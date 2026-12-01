import type { Bindings } from '../auth.server'
import { can, requireCapability, requireMember, type Actor } from './actor'
import { all, fingerprint, guard, insist, one, stmt } from './core'
import { Input } from './input'
import { proposeDraft } from './proposals'
import { fields, object } from './setup-source'

/** The signing integration authenticates to this business with a prepare credential. */
export async function receiveInkwellOrder(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'read')
  requireCapability(actor, 'propose')
  if (actor.kind === 'member') requireMember(actor, 'records')
  input.only(['type', 'envelope_id', 'document', 'terms'])
  insist(input.text('type') === 'envelope.completed', 'inkwell_completed_envelope_required')
  const envelope = input.text('envelope_id', { max: 160 })
  const document = object(input.json('document'), 'document')
  fields(document, ['name', 'text', 'original'])
  const terms = object(input.json('terms'), 'terms')
  fields(terms, ['customer', 'subscription', 'catalog', 'items', 'commitments', 'included', 'exceptions',
    'usage_assumptions', 'usage_scenario_label', 'ambiguities', 'ramps', 'invoice', 'entity'])
  const match = object(terms.customer, 'customer')
  fields(match, ['external_id', 'quote'])
  const externalId = Input.of(match).text('external_id', { max: 80 })
  const customer = await one(env, "SELECT id FROM nc_customers WHERE external_id=? AND status='active' AND erased_at IS NULL", externalId)
  insist(customer, 'customer_not_found', 404)
  const customerId = customer.id
  const hash = await fingerprint({ document, terms })

  async function replay() {
    const order = await one(env, 'SELECT customer_id,proposal_id,event_hash FROM nc_inkwell_orders WHERE envelope_ref=?', envelope)
    if (!order) return null
    insist(order.customer_id === customerId && order.event_hash === hash, 'inkwell_envelope_changed', 409)
    return { id: order.proposal_id, customer: order.customer_id, replayed: true }
  }
  const existing = await replay()
  if (existing) return existing

  const payload = { ...terms, setup: true, customer: { id: customerId, quote: match.quote },
    source: { ...document, execution_reference: `Inkwell envelope ${envelope}` } }
  const draft = Input.of({ kind: 'amendment', title: `Signed Inkwell order ${envelope}`, payload })
  try {
    const proposal = await proposeDraft(env, actor, draft, id => [
      guard(env, 'inkwell_customer_changed', "EXISTS(SELECT 1 FROM nc_customers WHERE id=? AND external_id=? AND status='active' AND erased_at IS NULL)", customerId, externalId),
      stmt(env, 'INSERT INTO nc_inkwell_orders(proposal_id,customer_id,envelope_ref,event_hash) VALUES(?,?,?,?)', id, customerId, envelope, hash),
    ])
    return { id: proposal.id, customer: customerId, replayed: false }
  } catch (error) {
    const winner = await replay()
    if (winner) return winner
    throw error
  }
}

export async function customerInkwellOrders(env: Bindings, actor: Actor, customer: string) {
  if (!can(actor, 'read')) return []
  return await all(env, `SELECT o.envelope_ref AS envelope, p.id AS proposal, p.status,
    json_extract(p.payload_json,'$.source.name') AS name, json_extract(p.result_json,'$.subscription') AS subscription
    FROM nc_inkwell_orders o JOIN nc_proposals p ON p.id=COALESCE(o.review_id,o.proposal_id)
    WHERE o.customer_id=? ORDER BY p.created_at DESC, p.id`, customer)
}
