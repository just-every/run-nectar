// Whoever prepared a proposal can take it back while nobody has decided it, so
// work that is no longer wanted does not wait for an approver's yes. It closes
// as rejected and can never be approved afterwards.
import type { Bindings } from '../auth.server'
import { actorLabel, requireCapability, type Actor } from './actor'
import { all, commit, guard, insist, now, one, parseJson, stmt, type Row } from './core'
import type { Input } from './input'

/** A proposal taken back was refused by nobody, so whoever sends it again is not told to ask a person why. */
export const withdrawn = (note: unknown) => /^Withdrawn(:|$)/.test(String(note ?? ''))

export async function withdrawProposal(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'propose')
  const chosen = await one(env, 'SELECT * FROM nc_proposals WHERE id=?', input.text('proposal', { max: 100 }))
  insist(chosen, 'proposal_not_found', 404)
  insist(chosen.prepared_by_id === actor.id, 'proposal_prepared_by_other', 403)
  insist(chosen.status === 'pending', 'already_decided', 409)
  const note = input.text('note', { max: 480, optional: true }), by = actorLabel(actor), at = now()
  // The bills of one sale are one decision, so they go together.
  const plan = parseJson<Row>(chosen.payload_json, {}).bill_plan
  const rows = plan ? await all(env, "SELECT id FROM nc_proposals WHERE status='pending' AND prepared_by_id=? AND json_extract(payload_json,'$.bill_plan')=?", actor.id, plan) : [chosen]
  await commit(env, rows.flatMap(row => [
    guard(env, 'already_decided', "EXISTS(SELECT 1 FROM nc_proposals WHERE id=? AND status='pending')", row.id),
    stmt(env, "UPDATE nc_proposals SET status='rejected',decided_by=?,decided_at=?,decision_note=?,result_json='null' WHERE id=?", by, at, note ? `Withdrawn: ${note}` : 'Withdrawn', row.id),
  ]), rows.map(row => ({ actor: by, action: 'proposal.withdraw', subject: row.id, detail: { note, ...(plan ? { plan } : {}) } })))
  return { id: chosen.id, status: 'rejected', withdrawn: rows.length }
}
