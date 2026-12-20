import type { Bindings } from '../../auth.server'
import { ToolRefusal, type Person, type ToolContext } from '../../modules/agent-door/index.ts'
import { memberCapabilities, type Capability, type RecordFamily, type Role } from '../actor'
import { one } from '../core'
import { mfaCovers, mfaPolicy } from '../mfa'

// The grant names one projection. Its value never supplies native capabilities.
const families = {
  'read.invoice_preview': ['subscriptions', 'invoices'],
  'read.reminder_plan': ['customers', 'invoices', 'payments'],
  'read.refund_status': ['invoices', 'payments'],
  'read.collection_detail': ['reports', 'payments', 'invoices'],
  'read.revenue_month': ['reports'],
  'read.reports': ['reports', 'payments', 'invoices'],
} satisfies Record<string, RecordFamily[]>
export type BillingScope = keyof typeof families

// operatorAuthPeople resolves the signed subject to an installation operator.
// As in currentActor, only that operator's current address selects a Nectar
// member. A Business role, a token email or a roster entry alone cannot do so.
export async function sponsorCapabilities(env: Bindings, person: Person, subject?: string) {
  if (!person.active) return null
  if (person.role === 'owner') {
    const owner = await one(env, `SELECT 1 FROM oa_operators o
      WHERE o.id=? AND o.status='active' AND o.role='owner' AND o.email=?
      AND NOT EXISTS(SELECT 1 FROM nc_scim_users WHERE operator_id=o.id)
      AND (?3 IS NULL OR EXISTS(SELECT 1 FROM bs_settings WHERE singleton=1 AND owner_id=?3))`,
      person.id, person.email, subject ?? null)
    return owner ? memberCapabilities('owner', null) : null
  }

  // Nectar doesn't provision the team or update its ledger on roster removal.
  // Require one retained active binding and the current signed roster. During
  // policy adoption a named subject can resolve before the first policy exists.
  // Scope narrowing and execution also require the same Business on both.
  const member = await one<{ role: Role; custom: string | null }>(env, `SELECT m.role,r.capabilities AS custom
    FROM oa_operators o JOIN bs_team t ON t.operator_id=o.id
    JOIN bs_settings s ON s.singleton=1
    JOIN nc_members m ON m.email=lower(o.email)
    LEFT JOIN nc_roles r ON r.id=m.custom_role_id
    WHERE o.id=? AND o.email=? AND o.status='active' AND o.role IN ('member','admin')
      AND t.state='active' AND t.business_id IS NOT NULL AND t.business_id IS NOT s.owner_id
      AND (?3 IS NULL OR t.business_id=?3)
      AND NOT EXISTS(SELECT 1 FROM bs_team other WHERE other.operator_id=o.id AND other.email<>t.email)
      AND (?3 IS NOT NULL OR EXISTS(SELECT 1 FROM agent_door_state WHERE id=1
        AND json_extract(envelope,'$.business')=json_extract(s.document,'$.business')))
      AND EXISTS(SELECT 1 FROM json_each(s.document,'$.team') WHERE json_extract(value,'$.id')=t.business_id)
      AND m.status='active' AND m.role<>'owner'
      AND NOT EXISTS(SELECT 1 FROM nc_scim_users WHERE operator_id=o.id OR member_id=m.id)`,
    person.id, person.email, subject ?? null)
  if (!member) return null
  const capabilities = memberCapabilities(member.role, member.custom)
  // A signed grant provides neither a provider session nor a native MFA check.
  if (mfaCovers(await mfaPolicy(env), { role: member.role, capabilities })) return null
  return capabilities
}

export function permitsBillingRead(held: Set<Capability>, scope: string) {
  return Object.hasOwn(families, scope) && (held.has('read') ||
    families[scope as BillingScope].every(family => held.has(`read.${family}`)))
}

export async function requireBillingRead(env: Bindings, ctx: ToolContext, scope: BillingScope) {
  const held = await sponsorCapabilities(env, ctx.person)
  if (!ctx.scopes.includes(scope) || !held || !permitsBillingRead(held, scope)) throw new ToolRefusal('forbidden')
  return new Set(families[scope].map(family => `read.${family}` as const))
}
