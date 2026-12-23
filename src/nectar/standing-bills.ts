// Approved later bills of an agreement keep going out by themselves when another
// bill for it is prepared or approved. Whoever prepares or approves that one is
// told which still stand, with day and amount, as things are now.
import type { Bindings } from '../auth.server'
import { all, type Row } from './core'

export const STILL_PLANNED = 'These bills of the same agreement, or of the one it changes, are already approved. Each still goes out by itself on its issue_on, and a held one as soon as its cause is gone, whatever happens to this bill. If this bill takes the place of one, a person cancels or moves that one first, on this proposal’s page or at /app/planned-bills.'
/** States shown among the bills still going out, or over for good. Neither is a bill already made. */
export const NOT_BILLED = ['planned', 'held', 'cancelled']

/** A bill's impact with the approved bills of its agreement that still stand. Bills of its own plan are not among them. */
export async function withStillPlanned(env: Bindings, payload: Row, impact: Row): Promise<Row> {
  const { source } = payload.signed ?? {}, { signed } = impact.invoice
  if (!source || !signed) return impact
  const rows = await all(env, `SELECT b.proposal_id AS proposal,b.plan_id AS plan,b.status,b.issue_on,b.due_on,p.title,json_extract(p.payload_json,'$.reference') AS reference,json_extract(p.payload_json,'$.signed.source.agreement') AS agreement,
      json_extract(p.payload_json,'$.signed.source.revision') AS revision,json_extract(p.impact_json,'$.invoice.totalCents') AS total_cents,json_extract(p.impact_json,'$.invoice.currency') AS currency
    FROM nc_planned_bills b JOIN nc_proposals p ON p.id=b.proposal_id JOIN nc_customers c ON c.id=b.customer_id AND c.erased_at IS NULL
    WHERE json_extract(p.payload_json,'$.signed.source.agreement') IN (?,?) ORDER BY b.issue_on,p.rowid`, source.agreement, source.changes ?? null)
  // The lists saved when this bill was prepared, with what became of a later bill since.
  const now = (list: Row[] = []) => list.map(row => { const bill = rows.find(other => other.proposal === row.proposal); return bill ? { ...row, planned: bill.status, issue_on: bill.issue_on } : row })
  const standing = rows.filter(row => ['planned', 'held'].includes(row.status) && row.plan !== payload.bill_plan)
  return { ...impact, invoice: { ...impact.invoice, signed: { ...signed, otherRevision: now(signed.otherRevision), original: now(signed.original) },
    ...(standing.length ? { stillPlanned: standing, stillPlannedNote: STILL_PLANNED } : {}) } }
}
