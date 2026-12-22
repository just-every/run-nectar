import type { Bindings } from '../../auth.server'
import { ToolRefusal, type ToolContext } from '../../modules/agent-door/index.ts'
import { fingerprint, one } from '../core'
import { requireBillingRead, type BillingScope } from './billing-access'

type BillingState = { generation: number; timezone: string | null; sequence: number }

// The native privacy generation advances with billing writes, including erasure.
// Bind changes even when all counts stay equal. Only an opaque target enters the audit.
export async function billingSnapshot(env: Bindings) {
  const row = await one<BillingState>(env, `SELECT g.value AS generation,b.timezone,
    json_extract(s.envelope,'$.seq') AS sequence
    FROM nc_privacy_generation g LEFT JOIN nc_business b ON b.singleton=1
    JOIN agent_door_state s ON s.id=1 WHERE g.id=1`)
  if (!row || !Number.isSafeInteger(row.generation)) throw new ToolRefusal('book_read_unavailable', 'Cannot verify billing history.')
  return row
}

export function billingTarget(env: Bindings, ctx: ToolContext, row: BillingState, inputs: Record<string, unknown>) {
  // The policy is not part of the evidence: the door decides it again at the yes and at collection.
  return fingerprint({ ...inputs, generation: row.generation, timezone: row.timezone,
    installation: env.RER_OWNER_CLAIM_INSTALLATION_ID, sponsor: ctx.person.id, agent: ctx.agent.id,
    client: ctx.clientId, consent: ctx.consent })
}

// A completed approval re-reads under its original operation on resume.
export async function checkBillingTarget(env: Bindings, ctx: ToolContext, id: string) {
  if (!await one(env, `SELECT 1 FROM agent_door_audit WHERE id=? AND json_extract(row,'$.resource.id')=?`,
    ctx.operationId, id)) throw changed()
}

// Confirm authority, signed policy and the billing generation again before release.
export async function confirmBillingRead(env: Bindings, ctx: ToolContext, scope: BillingScope, basis: BillingState) {
  await requireBillingRead(env, ctx, scope)
  const current = await one<{ generation: number }>(env, `SELECT g.value AS generation FROM agent_door_state s
    JOIN agent_door_agents a ON a.id=? JOIN nc_privacy_generation g ON g.id=1
    WHERE s.id=1 AND a.sponsor=? AND a.revoked=0 AND s.local_paused=0 AND json_extract(s.envelope,'$.paused')=0
    AND json_extract(s.envelope,'$.seq')=? AND json_extract(s.envelope,'$.exp')*1000>?
    AND NOT EXISTS(SELECT 1 FROM json_each(s.envelope,'$.revoked.consents') WHERE value=?)
    AND NOT EXISTS(SELECT 1 FROM json_each(s.envelope,'$.revoked.agents') WHERE value=a.id)`,
    ctx.agent.id, ctx.person.id, basis.sequence, ctx.now(), ctx.consent ?? null)
  if (!current) throw new ToolRefusal('forbidden', 'The authority for this billing read changed.')
  if (current.generation !== basis.generation) throw changed()
}

export function changed() {
  return new ToolRefusal('approval_evidence_changed', 'The billing evidence changed.', { next: 'Request a fresh decision without requestState.' })
}
