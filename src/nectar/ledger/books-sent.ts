// Which payments have left for the books. Pantry is the record of what it holds,
// but a move must be refused without asking it, so each send notes the payments
// it carries in the history before they leave.
import type { Bindings } from '../../auth.server'
import { all, commit, NectarError, one, parseJson, type Row } from '../core'
import type { InBooks, SalesEntry } from './sales-shape'

/** What the history keeps of one group of entries before it leaves, so that every later copy of them is the same. */
export interface SendNote {
  at: number; entries: number; send: string; payments: string[]
  /** The months closed in the books then. */
  closed: string[]
  /** What each entry in another currency was sent at. */
  inBooks?: Record<string, InBooks>
  /** The account for exchange gains and losses. */
  exchange?: string
}
/** `payments` is null for a send made before payments were noted, and `closed` before the closed months were. */
export interface BooksSend { at: number; payments: Set<string> | null; closed: string[] | null; inBooks: Map<string, InBooks>; exchange: string | null }

/** Every send so far, without what Pantry refused of it. */
export async function booksSends(env: Bindings): Promise<BooksSend[]> {
  const sends: BooksSend[] = [], byId = new Map<string, BooksSend>()
  for (const row of await all(env, "SELECT action,detail FROM nc_audit WHERE action IN ('pantry.send','pantry.refused') ORDER BY seq")) {
    const note = parseJson<Partial<SendNote>>(row.detail, {})
    if (row.action === 'pantry.refused') {
      const { payments = [], refused = [] } = note as { payments?: string[]; refused?: string[] }, send = byId.get(note.send!)
      payments.forEach(id => send?.payments?.delete(id))
      refused.forEach(id => send?.inBooks.delete(id))
      continue
    }
    const send = { at: Number(note.at), payments: note.payments ? new Set(note.payments) : null, closed: note.closed ?? null, inBooks: new Map(Object.entries(note.inBooks ?? {})), exchange: note.exchange ?? null }
    sends.push(send)
    if (note.send) byId.set(note.send, send)
  }
  return sends
}
/** The same rule as `paymentSent`, for one send. */
export const carries = (send: BooksSend, payment: Row) => send.payments ? send.payments.has(payment.id) : send.at >= payment.recorded_at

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

/** These payments, and these entries in another currency, did not reach the books in that send after all. */
export async function notSent(env: Bindings, send: string, payments: string[], abroad: SalesEntry[]) {
  const refused = abroad.filter(entry => entry.books).map(entry => entry.id)
  if (payments.length || refused.length) await commit(env, [], { actor: 'system:books', action: 'pantry.refused', subject: 'installation-business', detail: { send, payments, ...(refused.length ? { refused } : {}) } })
}
