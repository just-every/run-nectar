import type { Bindings } from '../../auth.server'
import { ToolRefusal, type AgentDoorOptions, type Person, type ToolContext, type ToolDefinition } from '../../modules/agent-door/index.ts'
import { usage, usageToday } from '../../modules/agent-door/audit.ts'
import { decide } from '../../modules/agent-door/policy/decide.ts'
import { policyRefusal, policyState } from '../../modules/agent-door/policy-store.ts'
import { currentActor } from '../actor'
import { one } from '../core'
import { mfaHold } from '../mfa'
import { permitsBillingRead, sponsorCapabilities, type Sponsor } from './billing-access'
import { changed } from './billing-evidence'
import { renewalScope } from './renewal-dispute'
import { trialScope } from './trial-outcomes'

const sponsorOnly = (refs: readonly string[]) => refs.length === 1 && refs[0] === 'sponsor'
const unavailable = (scope: string) => scope === renewalScope
  ? new ToolRefusal('renewal_approver_unavailable', 'Choose the Finance sponsor or the owner to approve this read.')
  : new ToolRefusal('trial_approver_unavailable',
  'The designated approver cannot decide this trial report. A staff sponsor must be the only approver and have native approval authority plus all five reads.',
  { next: 'Ask the policy owner to check the linked finance sponsor or explicitly choose role:owner in Business. Then request a fresh report without requestState.' })

// The shared person door also allows sponsors to *view* requests addressed to
// other people. Do not admit a staff session there until the saved assignment
// and the signed decision both match this particular native operator.
export async function billingApprovalSession(env: Bindings, request: Request, person: Person, trial: string, dispute: string) {
  const path = new URL(request.url).pathname
  const match = request.method === 'GET' ? /^\/agents\/(?:api\/)?approvals\/([a-f0-9-]+)$/.exec(path)
    : request.method === 'POST' ? /^\/agents\/api\/approvals\/([a-f0-9-]+)\/(?:approve|reject)$/.exec(path) : null
  if (!match || request.headers.has('authorization')) return null
  // The door drops the binding on rejection or native refusal. The page
  // reload may display that outcome, but there is no further decision.
  const link = await one<{ id: string; member_id: string; tool: string }>(env, `SELECT l.id,l.member_id,json_extract(h.saved,'$.tool') AS tool
    FROM agent_door_approvals h JOIN nc_billing_links l ON l.id=json_extract(h.saved,'$.principal.person.billingLink')
    JOIN agent_door_agents a ON a.id=json_extract(h.saved,'$.principal.agent.id')
    JOIN agent_door_state s ON s.id=1
    WHERE h.id=? AND l.operator_id=? AND a.sponsor=l.operator_id AND a.revoked=0
    AND json_extract(h.saved,'$.principal.person.id')=l.operator_id
    AND json_extract(h.saved,'$.door')='mcp'
    AND json_extract(h.saved,'$.principal.source')='business'
    AND json_extract(h.saved,'$.principal.consent')<>''
    AND EXISTS(SELECT 1 FROM json_each(h.saved,'$.principal.scopes')
      WHERE (json_extract(h.saved,'$.tool')=? AND value=?) OR (json_extract(h.saved,'$.tool')=? AND value=?))
    AND json_extract(h.saved,'$.approvers')='["sponsor"]'
    AND json_extract(h.saved,'$.tombstone') IS NULL AND json_extract(h.saved,'$.withdrawn') IS NULL
    AND ((h.state IN ('pending','executing','executed')
      AND json_extract(h.saved,'$.businessAuthority.subject')=l.person_id
      AND json_extract(h.saved,'$.businessAuthority.business')=l.business)
      OR (? AND (h.state='rejected' OR (h.state='refused' AND json_extract(h.result,'$.code')='approval_evidence_changed'))))
    AND json_extract(h.saved,'$.expires_at')>?
    AND json_extract(h.saved,'$.revision')=json_extract(s.envelope,'$.revision')
    AND s.local_paused=0 AND json_extract(s.envelope,'$.paused')=0 AND json_extract(s.envelope,'$.exp')*1000>?
    AND NOT EXISTS(SELECT 1 FROM json_each(s.envelope,'$.revoked.consents') WHERE value=json_extract(h.saved,'$.principal.consent'))
    AND NOT EXISTS(SELECT 1 FROM json_each(s.envelope,'$.revoked.agents') WHERE value=a.id)`,
    match[1], person.id, trial, trialScope, dispute, renewalScope, Number(request.method === 'GET'), new Date().toISOString(), Date.now())
  if (!link) return null
  const sponsor = { ...person, billingLink: link.id }
  const held = await sponsorCapabilities(env, sponsor)
  const scope = link.tool === trial ? trialScope : renewalScope
  if (!held?.has('approve') || !permitsBillingRead(held, scope, [scope])) return null
  const actor = await currentActor(env, request)
  return actor?.kind === 'member' && actor.id === link.member_id && actor.capabilities.has('approve')
    && !await mfaHold(env, actor) ? sponsor : null
}

// The door checks the agent, operator and arguments before classification,
// but a pending retry doesn't run the report's execution-time link checks.
async function originalHold(env: Bindings, ctx: ToolContext, state: string) {
  const person: Sponsor = ctx.person
  const same = await one<{ state: string; revision: number; expires: string; target: string }>(env, `SELECT state,
      json_extract(saved,'$.summary.nativeTarget.id') AS target,
      json_extract(saved,'$.revision') AS revision,json_extract(saved,'$.expires_at') AS expires
    FROM agent_door_approvals
    WHERE json_extract(saved,'$.result.requestState')=? AND json_extract(saved,'$.principal.person.billingLink') IS ?
      AND json_extract(saved,'$.principal.consent')=?`, state, person.billingLink ?? null, ctx.consent ?? null)
  if (!same) throw new ToolRefusal('sponsor_unavailable', 'The original assignment or consent no longer matches.',
    { next: 'Request a fresh decision without requestState.' })
  return same
}

export function withBillingPreflight(env: Bindings, options: AgentDoorOptions, report: ToolDefinition,
  signedCall?: () => { requestState?: unknown }): ToolDefinition {
  let params: { requestState?: unknown } | undefined
  return { ...report, async classify(args, ctx) {
    const classes = await report.classify(args, ctx)
    if ((ctx.person.role === 'owner' && report.scope === trialScope) || ctx.approvers.length) return classes
    // Use the door's signed policy evaluator and actual daily counters. Adding
    // a door-wide companyPolicy changes even unrelated retained summary hashes.
    const rt = { options, tools: options.tools, now: ctx.now }
    const state = await policyState(rt)
    const { document, revision } = state
    if (!document || policyRefusal(rt, state, report.classes)) return classes
    const principal = { person: ctx.person, agent: ctx.agent, scopes: [...ctx.scopes] }
    const sums = document.rules.some(rule => rule.max_per_day !== undefined) ? await usage(rt, document, principal) : {}
    const decision = decide({ document, revision, usageToday: usageToday(sums),
      call: { seed: ctx.seed, agent: ctx.agent.id, specialist: ctx.agent.specialist ?? null, classes } })
    if (decision.result === 'blocked' || decision.result === 'unset') return classes
    // Read only after the door has bounded and validated the call. Classification
    // may run again after waiting for another decision.
    if (!signedCall) throw unavailable(report.scope)
    params ??= signedCall()
    if (typeof params.requestState === 'string') {
      const previous = await originalHold(env, ctx, params.requestState)
      if (previous.state !== 'pending' || Date.parse(previous.expires) <= ctx.now()) return classes
      if (previous.revision !== revision) throw changed()
      // Polling a pending read does not run the native tool. Refuse an old
      // question as soon as the underlying review or assignment changes.
      if (report.scope === renewalScope && previous.target !== (await report.target!(args, ctx))?.id) throw changed()
    }
    if (ctx.person.role === 'owner' || decision.result !== 'approval') return classes
    const refs = decision.approvers
    if (!refs?.length) throw unavailable(report.scope)
    if (sponsorOnly(refs)) {
      if (!(await sponsorCapabilities(env, ctx.person))?.has('approve')) throw unavailable(report.scope)
    } else if (!refs.every(ref => ref === 'role:owner')) {
      const owner = await one<{ owner_id: string }>(env, 'SELECT owner_id FROM bs_settings WHERE singleton=1')
      if (!owner?.owner_id || !refs.every(ref => ref === 'role:owner' || ref === 'person:' + owner.owner_id)) throw unavailable(report.scope)
    }
    return classes
  } }
}
