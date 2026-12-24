// What a person had before them when they closed a comparison with Stripe, and what came in since. A close settles the money it
// saw. A later payment, credit from a paid bill, a refund that fails or a dispute that ends is money nobody decided on yet.
import type { Bindings } from '../../auth.server'
import { all, parseJson, type Row } from '../core'
import { namedMoney } from '../decimal'
import { cameInThere, type ToldThere } from './charged-there'

export interface Held { currency: string; cents: number }
/** What each side held for the shared days. Credit from a bill that is compared here too is counted on that bill only. */
export interface HeldThen { stripe: Held; nectar: Held[] }
/** Everything that ever came in, by where it came from. An amount only grows when money arrives or comes back. */
export type CameIn = Record<string, number>
/** Kept in the audit with the outcome. */
export interface Seen { state: string; held: HeldThen; cameIn: CameIn }
/** One time a person closed the task. `held` is null for a close from before Nectar kept what each side held. */
export interface Close { at: number; by: string; outcome: string; held: HeldThen | null }
export interface CloseRecord extends Close { seq: number; cameIn: CameIn | null }

export async function closesOf(env: Bindings, tasks: string[]): Promise<Map<string, CloseRecord[]>> {
  const closes = new Map<string, CloseRecord[]>()
  if (tasks.length) for (const row of await all(env, "SELECT seq, at, actor, subject, detail FROM nc_audit WHERE action = 'task.complete' AND subject IN (SELECT value FROM json_each(?)) ORDER BY seq", JSON.stringify(tasks))) {
    const { outcome, seen } = parseJson<{ outcome?: string; seen?: Seen }>(row.detail, {})
    closes.set(row.subject, [...closes.get(row.subject) ?? [], { seq: row.seq, at: row.at, by: row.actor, outcome: outcome ?? '', held: seen?.held ?? null, cameIn: seen?.cameIn ?? null }])
  }
  return closes
}

/** What had come in when a task was closed. An earlier close did not keep it, so the record's own order tells: money it does
 * not prove to be older than the close counts as new, and the task then opens one time too many rather than never. */
export async function cameInThen(env: Bindings, close: CloseRecord | undefined, there: ToldThere[], bills: string[]): Promise<CameIn> {
  if (!close) return {}
  if (close.cameIn) return close.cameIn
  const paid = await all(env, `SELECT a.payment_id, SUM(a.amount_cents) AS cents FROM nc_allocations a WHERE a.invoice_id IN (SELECT value FROM json_each(?))
    AND EXISTS(SELECT 1 FROM nc_audit x WHERE x.seq < ? AND x.action = 'payment.allocate' AND x.subject = a.id) GROUP BY a.payment_id`, JSON.stringify(bills), close.seq)
  return { stripe: cameInThere(there.filter(row => row.seq < close.seq)), ...Object.fromEntries(paid.map((row: Row) => [`payment:${row.payment_id}`, row.cents])) }
}

/** What came in after `then`, in words, or an empty text when nothing did. */
export function cameSince(then: CameIn, now: CameIn, stripe: string, here: string) {
  const more = (kind: string) => Object.entries(now).reduce((sum, [key, cents]) => key.split(':')[0] === kind ? sum + Math.max(0, cents - (then[key] ?? 0)) : sum, 0)
  const said: [string, string, (amount: string) => string][] = [
    ['stripe', stripe, amount => `Stripe holds ${amount} again, because a refund failed or a dispute ended.`],
    ['payment', here, amount => `${amount} was paid here.`],
    ['credit', here, amount => `${amount} came here as credit from a bill the customer had paid.`],
    ['back', here, amount => `${amount} stayed here, because a refund failed or a dispute ended.`],
  ]
  return said.map(([kind, currency, text]) => ({ cents: more(kind), currency, text })).filter(row => row.cents > 0).map(row => row.text(namedMoney(row.cents, row.currency))).join(' ')
}
