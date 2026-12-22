// Sending to the books leaves this installation, so its authority is read again
// immediately before each group of entries goes out. The history row is written
// only while the bearer, sponsor, agent, consent and policy all still stand.
import type { Bindings } from '../../auth.server'
import { prepareBearerWrite, ToolRefusal, type ToolContext } from '../../modules/agent-door/index.ts'
import { now, one } from '../core'
import { sponsorCapabilities } from './billing-access'

const ended = () => new ToolRefusal('books_authority_ended', 'The permission for this send ended before its next entries went out. Nothing more was sent.',
  { next: 'Ask the owner whether agents are paused, the company stopped, or this agent or its access withdrawn. When it is restored, send again: nothing is recorded twice.' })

export async function requireBooksAccess(env: Bindings, ctx: ToolContext, scope: string, sending: boolean) {
  const held = await sponsorCapabilities(env, ctx.person)
  if (!ctx.scopes.includes(scope) || !held?.has('read') || sending && !held.has('approve')) {
    throw new ToolRefusal('forbidden', sending ? 'Only a person who may approve in Nectar can have an agent send to the books.' : 'The person behind this agent cannot read all billing records.',
      { next: 'Ask the owner to connect the agent through a person with that permission.' })
  }
}

const standing = `EXISTS(SELECT 1 FROM agent_door_agents a JOIN agent_door_state s ON s.id=1 AND s.local_paused=0
  WHERE a.id=? AND a.sponsor=? AND a.revoked=0 AND json_extract(s.envelope,'$.seq')=?
  AND json_extract(s.envelope,'$.paused')=0 AND json_extract(s.envelope,'$.exp')>unixepoch()
  AND NOT EXISTS(SELECT 1 FROM json_each(s.envelope,'$.revoked.consents') WHERE value=?)
  AND NOT EXISTS(SELECT 1 FROM json_each(s.envelope,'$.revoked.agents') WHERE value=a.id))
  AND EXISTS(SELECT 1 FROM bs_settings WHERE singleton=1 AND stopped=0)`

/** Returns the check to run before each group. It pins the policy in force now. */
export async function booksAuthority(env: Bindings, ctx: ToolContext, scope: string) {
  const policy = await one<{ seq: number | null }>(env, "SELECT json_extract(envelope,'$.seq') AS seq FROM agent_door_state WHERE id=1")
  return async (detail: { at: number; entries: number }) => {
    await requireBooksAccess(env, ctx, scope, true)
    const written = await prepareBearerWrite(ctx, `INSERT INTO nc_audit(at,actor,action,subject,detail) SELECT ?,?,'pantry.send','installation-business',? WHERE ${standing} AND`,
      now(), `agent:${ctx.agent.name}`, JSON.stringify({ ...detail, operation: ctx.operationId, sponsor: ctx.person.id }),
      ctx.agent.id, ctx.person.id, policy?.seq ?? null, ctx.consent ?? '').run()
    // The history row can also set off its own triggers, so count at least one change.
    if (written.meta.changes < 1) throw ended()
  }
}
