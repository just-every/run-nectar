import type { Bindings } from '../auth.server'
import { actorLabel, requireOwner, requireRead, type Actor } from './actor'
import { US_STATES } from './business'
import { requireBillingEntity } from './billing-entities'
import { commit, guard, insist, newId, one, stmt } from './core'
import { requireDate } from './dates'
import { cents } from './decimal'
import type { Input } from './input'
import { requireFreshFactor } from './mfa'

export interface NexusRule {
  id: string
  state: string
  billing_entity_id: string | null
  starts_on: string
  ends_on: string
  sales_threshold_cents: number | null
  transaction_threshold: number | null
  registered: number
  revision: string
  sales_cents: number
  transactions: number
  non_usd_transactions: number
}

export interface NexusAlert {
  rule_id: string
  milestone: 80 | 100
  sales_cents: number
  transactions: number
  sales_threshold_cents: number | null
  transaction_threshold: number | null
  recorded_at: number
  delivery_status: 'pending' | 'sending' | 'accepted' | 'suppressed' | 'failed' | 'rejected' | 'uncertain'
}

const reached = (rule: NexusRule, milestone: number) =>
  (rule.sales_threshold_cents !== null && rule.sales_cents >= Math.ceil(rule.sales_threshold_cents * milestone / 100)) ||
  (rule.transaction_threshold !== null && rule.transactions >= Math.ceil(rule.transaction_threshold * milestone / 100))

function nexusStatus(rule: NexusRule): 'registered' | 'registration_due' | 'approaching' | 'below_threshold' {
  if (rule.registered) return 'registered'
  if (reached(rule, 100)) return 'registration_due'
  return reached(rule, 80) ? 'approaching' : 'below_threshold'
}

export async function taxNexusReport(env: Bindings, actor: Actor) {
  requireRead(actor, 'reports')
  type Entity = { id: string; legal_name: string }
  const [rules, alerts, entities] = await env.DB.batch<NexusRule | NexusAlert | Entity>([
    stmt(env, 'SELECT * FROM nc_tax_nexus_totals ORDER BY state, starts_on DESC, billing_entity_id'),
    stmt(env, 'SELECT * FROM nc_tax_nexus_alerts ORDER BY recorded_at, milestone, rule_id'),
    stmt(env, 'SELECT id, legal_name FROM nc_billing_entities ORDER BY legal_name, id'),
  ])
  return {
    rules: (rules.results as NexusRule[]).map(rule => ({
      ...rule, registered: !!rule.registered, status: nexusStatus(rule),
    })),
    alerts: alerts.results as NexusAlert[],
    entities: entities.results as Entity[],
  }
}

export async function configureTaxNexus(env: Bindings, actor: Actor, input: Input) {
  requireOwner(actor)
  await requireFreshFactor(env, actor)
  input.only(['entity', 'state', 'starts_on', 'ends_on', 'sales_threshold', 'transaction_threshold', 'registered', 'revision', 'returnTo'])
  const state = input.text('state', { max: 2 }).toUpperCase()
  insist(US_STATES.includes(state), 'invalid_tax_destination_state')
  const entity = input.text('entity', { max: 100, optional: true }) || null
  if (entity) await requireBillingEntity(env, entity)
  const start = requireDate(input.text('starts_on', { max: 10 }), 'starts_on')
  const end = requireDate(input.text('ends_on', { max: 10 }), 'ends_on')
  insist(start <= end, 'invalid_measurement_period')
  const dollars = input.text('sales_threshold', { max: 20, optional: true })
  const sales = dollars ? cents(dollars, 'sales_threshold') : null
  const transactions = input.integer('transaction_threshold', { min: 1, max: 1_000_000_000, optional: true })
  insist(sales === null || sales > 0, 'invalid_sales_threshold')
  insist(sales !== null || transactions !== null, 'threshold_required')
  const registered = input.flag('registered')
  const revision = input.text('revision', { max: 100, optional: true })
  const existing = await one<{ id: string }>(env, 'SELECT id FROM nc_tax_nexus_rules WHERE billing_entity_id IS ? AND state=? AND starts_on=? AND ends_on=?', entity, state, start, end)
  const id = existing?.id ?? newId()
  await commit(env, [
    guard(env, 'stale', `COALESCE((SELECT revision FROM nc_tax_nexus_rules WHERE billing_entity_id IS ? AND state=? AND starts_on=? AND ends_on=?),'')=?`, entity, state, start, end, revision),
    guard(env, 'tax_nexus_period_overlap', 'NOT EXISTS(SELECT 1 FROM nc_tax_nexus_rules WHERE billing_entity_id IS ? AND state=? AND starts_on<=? AND ends_on>=? AND id<>?)', entity, state, end, start, id),
    stmt(env, `INSERT INTO nc_tax_nexus_rules(id,state,starts_on,ends_on,sales_threshold_cents,transaction_threshold,registered,revision,billing_entity_id)
      VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET sales_threshold_cents=excluded.sales_threshold_cents,
      transaction_threshold=excluded.transaction_threshold,registered=excluded.registered,revision=excluded.revision`,
    id, state, start, end, sales, transactions, Number(registered), newId(), entity),
  ], { actor: actorLabel(actor), action: 'tax.nexus.configure', subject: id, detail: { state, entity, start, end, sales, transactions, registered } })
  return { id }
}
