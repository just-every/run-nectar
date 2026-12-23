import type { Bindings } from '../../auth.server'
import { d1RequestContext, type D1ImportContext } from '../../modules/import-kit/src/d1/index'
import { actorLabel, type Actor } from '../actor'
import { RECURLY_ACCOUNTS } from './recurly-accounts-format'
import { MOVE_SOURCES } from './sources'
import { auditedNectarTargets } from './target'

export const billingDestination = 'billing'
export const importSources = {
  recurly: { ...RECURLY_ACCOUNTS, label: 'Recurly accounts' },
  chargebeeShadow: { namespace: 'chargebee', mappingVersion: MOVE_SOURCES.chargebee, label: 'Chargebee' },
  stripe: { namespace: 'stripe', mappingVersion: 'stripe-billing-1', label: 'Stripe Billing' },
  chargebee: { namespace: 'chargebee', mappingVersion: 'chargebee-customers-1', label: 'Chargebee' },
  paddle: { namespace: 'paddle', mappingVersion: MOVE_SOURCES.paddle, label: 'Paddle' },
} as const

export type ImportSource = typeof importSources[keyof typeof importSources]

export function knownImportSource(namespace: string, mappingVersion: string) {
  return Object.values(importSources).find(source => source.namespace === namespace && source.mappingVersion === mappingVersion)
}

/** Import authority is checked in SQL on every batch: an active session of the owner or a finance operator. */
export function importContext(env: Bindings, actor: Actor, { namespace, mappingVersion }: ImportSource): D1ImportContext {
  const predicate = () => ({ sql: `EXISTS(SELECT 1 FROM oa_sessions s JOIN oa_operators o ON o.id = s.operator_id WHERE s.id = ? AND s.revoked_at IS NULL AND s.expires_at > CAST(strftime('%s','now') AS INTEGER) * 1000 AND o.version = s.operator_version AND o.status = 'active'
    AND EXISTS(SELECT 1 FROM nc_members m WHERE m.id = ? AND lower(o.email) = m.email AND m.status = 'active' AND (o.role = 'owner' OR m.role = 'finance')))`, params: [actor.sessionId, actor.id] })
  // One query budget for everything a request asks of the kit: planning, creating the job and applying it.
  return d1RequestContext({ destination: billingDestination, namespace, mappingVersion, storage: { database: env.DB as never, targets: auditedNectarTargets(actorLabel(actor)) }, authorization: { principalId: actor.id, predicate }, batchSize: 250 })
}
