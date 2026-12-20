import type { Bindings } from '../../auth.server'
import { ToolRefusal, type ToolContext } from '../../modules/agent-door/index.ts'
import type { Capability } from '../actor'
import { fingerprint, guard, one } from '../core'
import { mfaCovers, mfaPolicy } from '../mfa'
import { permitsBillingRead, requireBillingRead } from './billing-access'
import { installation, roster, runningBusiness, signedSettings, staff } from './billing-links'
import type { billingSnapshot } from './billing-evidence'

export const previewScope = 'read.reminder_preview'
export const sendScopes = ['send.reminder', previewScope] as const
const assignment = (ctx: ToolContext) => (ctx.person as { billingLink?: string }).billingLink ?? null

export async function reminderAccess(env: Bindings, owner: boolean, capabilities: Set<Capability>, scopes: string[]) {
  if (!capabilities.has('receivables') || !scopes.includes(previewScope)
    || !permitsBillingRead(capabilities, previewScope, scopes)) return false
  // A signed bearer is never a native second factor. Linked members were
  // already checked against their actual role in sponsorCapabilities.
  return !owner || !mfaCovers(await mfaPolicy(env), { role: 'owner', capabilities })
}

export async function requireReminderAccess(env: Bindings, ctx: ToolContext, send: boolean) {
  if (ctx.door !== 'mcp' || !ctx.consent || send && !ctx.scopes.includes(sendScopes[0])) throw forbidden()
  const capabilities = await requireBillingRead(env, ctx, previewScope)
  if (ctx.person.role === 'owner' && mfaCovers(await mfaPolicy(env), { role: 'owner', capabilities })) throw forbidden()
}

function forbidden() {
  return new ToolRefusal('forbidden', 'The current delegation does not authorize this reminder.')
}

export async function signingBusiness(env: Bindings) {
  const row = await one<{ business: string; owner: string }>(env, `SELECT json_extract(s.document,'$.business') AS business,
    s.owner_id AS owner FROM bs_settings s WHERE ${signedSettings} AND ${runningBusiness}`, ...installation(env))
  if (!row) throw forbidden()
  return row
}

type Business = Awaited<ReturnType<typeof signingBusiness>>

// Unlike the live wording, this identity survives consumption of the stage.
// A replacement consent, sponsor assignment or client cannot inherit a receipt.
export function reminderIdentity(env: Bindings, args: Record<string, unknown>, ctx: ToolContext, business: Business) {
  return fingerprint({ args, business, installation: installation(env), sponsor: ctx.person.id, specialist: ctx.agent.specialist,
    link: assignment(ctx), agent: ctx.agent.id, client: ctx.clientId, consent: ctx.consent })
}

export async function checkReminderReplay(env: Bindings, ctx: ToolContext, id: string) {
  const original = await one(env, `SELECT c.state,json_extract(a.row,'$.resource.id') AS target
    FROM agent_door_calls c JOIN agent_door_audit a ON a.id=c.decision_id
    WHERE c.agent=? AND c.key=?`, ctx.agent.id, ctx.idempotencyKey)
  if (original && original.target !== id) throw forbidden()
  return original?.state
}

type State = Awaited<ReturnType<typeof billingSnapshot>>

// Recheck at the durable boundary too. Nectar's source sequence guards
// role, custom capability, MFA, invoice, policy and hold changes. Operator,
// Business and door changes can occur without a Nectar audit entry.
export function reminderGuards(env: Bindings, ctx: ToolContext, state: State, business: Business) {
  const link = assignment(ctx)
  const sponsor = link
    ? guard(env, 'forbidden', `EXISTS(SELECT 1 FROM nc_billing_links l
        JOIN (${roster}) p ON p.person=l.person_id AND p.business=l.business AND p.invite=l.invite
        JOIN (${staff}) n ON n.operator=l.operator_id AND n.version=l.operator_version AND n.member=l.member_id AND n.email=p.email
        WHERE p.running AND l.id=? AND n.operator=? AND n.email=?)`, ...installation(env), link, ctx.person.id, ctx.person.email)
    : guard(env, 'forbidden', `EXISTS(SELECT 1 FROM oa_operators o JOIN nc_members m ON m.email=lower(o.email)
        JOIN bs_settings s ON s.singleton=1 WHERE ${signedSettings} AND ${runningBusiness}
        AND o.id=? AND o.email=? AND o.role='owner' AND o.status='active' AND m.status='active' AND m.role='owner'
        AND NOT EXISTS(SELECT 1 FROM nc_scim_users WHERE operator_id=o.id OR member_id=m.id))`,
      ...installation(env), ctx.person.id, ctx.person.email)
  return [sponsor, guard(env, 'forbidden', `EXISTS(SELECT 1 FROM agent_door_state s
    JOIN agent_door_agents a ON a.id=? JOIN nc_privacy_generation g ON g.id=1
    JOIN agent_door_audit d ON d.id=? WHERE s.id=1 AND a.sponsor=? AND a.revoked=0 AND s.local_paused=0
    AND EXISTS(SELECT 1 FROM bs_settings WHERE singleton=1 AND stopped=0 AND owner_id=? AND json_extract(document,'$.business')=?)
    AND g.value=? AND json_extract(s.envelope,'$.seq')=? AND json_extract(s.envelope,'$.paused')=0
    AND json_extract(s.envelope,'$.revision')=json_extract(d.row,'$.revision')
    AND json_extract(s.envelope,'$.exp')*1000>?
    AND NOT EXISTS(SELECT 1 FROM json_each(s.envelope,'$.revoked.consents') WHERE value=?)
    AND NOT EXISTS(SELECT 1 FROM json_each(s.envelope,'$.revoked.agents') WHERE value=a.id))`,
    ctx.agent.id, ctx.operationId, ctx.person.id, business.owner, business.business, state.generation, state.sequence, ctx.now(), ctx.consent)]
}
