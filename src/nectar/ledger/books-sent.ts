// Which payments have left for the books. Pantry is the record of what it holds,
// but a move must be refused without asking it, so each send notes the payments
// it carries in the history before they leave.
import type { Bindings } from '../../auth.server'
import { commit, NectarError, one } from '../core'
import type { SalesEntry } from './sales-shape'

/** True when the payment bound as `?n` may be in the books: the earlier
 * per-invoice link holds one of its allocations, or a send carried it and Pantry
 * did not refuse that send's copy. One send's refusal says nothing about another.
 * A send made before payments were noted counts for every payment recorded
 * before it. */
export const paymentSent = (n: number) => `(EXISTS(SELECT 1 FROM nc_pantry_postings WHERE id IN (SELECT 'nectar-payment-'||id FROM nc_allocations WHERE payment_id=?${n}))
  OR EXISTS(SELECT 1 FROM nc_audit s WHERE s.action='pantry.send' AND (
    json_type(s.detail,'$.payments') IS NULL AND json_extract(s.detail,'$.at')>=(SELECT recorded_at FROM nc_payments WHERE id=?${n})
    OR EXISTS(SELECT 1 FROM json_each(s.detail,'$.payments') WHERE value=?${n})
      AND NOT EXISTS(SELECT 1 FROM nc_audit r WHERE r.action='pantry.refused' AND r.seq>s.seq
        AND json_extract(r.detail,'$.send')=json_extract(s.detail,'$.send')
        AND EXISTS(SELECT 1 FROM json_each(r.detail,'$.payments') WHERE value=?${n})))))`

const paymentOf = (entry: SalesEntry) => {
  const id = entry.kind === 'payment' ? entry.id : entry.kind === 'application' ? entry.of : ''
  return id.startsWith('payment:') ? id.slice('payment:'.length) : null
}
/** The payments a group of entries tells the books about. */
export const paymentsIn = (entries: SalesEntry[]) => [...new Set(entries.flatMap(entry => paymentOf(entry) ?? []))]

/** Payments of which Pantry refused every entry in the group. */
export function paymentsRefused(entries: SalesEntry[], results: { status: string }[]) {
  const taken = new Set(paymentsIn(entries.filter((_, index) => results[index].status !== 'refused')))
  return paymentsIn(entries).filter(payment => !taken.has(payment))
}

/** A mark for `requireUnmoved`, taken before the entries are read. */
export const lastMove = async (env: Bindings) => (await one<{ seq: number }>(env, 'SELECT COALESCE(MAX(rowid),0) AS seq FROM nc_payment_moves'))!.seq

/** Run after the send is noted, so a later move is refused and an earlier one is seen here. */
export async function requireUnmoved(env: Bindings, payments: string[], mark: number) {
  if (await one(env, 'SELECT 1 FROM nc_payment_moves WHERE rowid>? AND payment_id IN (SELECT value FROM json_each(?))', mark, JSON.stringify(payments))) throw new NectarError('books_payment_moved', 409)
}

/** These payments did not reach the books in that send after all. */
export async function paymentsNotSent(env: Bindings, send: string, payments: string[]) {
  if (payments.length) await commit(env, [], { actor: 'system:books', action: 'pantry.refused', subject: 'installation-business', detail: { send, payments } })
}
