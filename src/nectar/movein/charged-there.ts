// After the start here: Stripe Billing took money for days in which a moved-in plan also runs here. That alone is no
// double payment, so one follow-up task asks a person to compare both sides, and nothing is ended, charged or refunded.
// What Stripe did is kept with the task; `both-sides.ts` reads what Nectar billed and received each time it is shown.
import type { Bindings } from '../../auth.server'
import { requireBusiness } from '../business'
import { clockInstant } from '../clock'
import { canonical, commit, fingerprint, guard, NectarError, one, parseJson, stmt, type Row } from '../core'
import { daysBetween, localDate, periodsText, today, type Days } from '../dates'
import { namedMoney } from '../decimal'
import { providerReference, type StripeClient } from '../payments/stripe'
import { completeList, integer, ref } from '../processor-source'
import { importedBySource } from './sources'

export const CHARGED_THERE = 'movein.charged_there'
/** What Stripe said of one invoice. `shared` are the days this plan was to run here too, without the gaps between them;
 * `sharedCents` is what Stripe's lines for them come to before tax and discounts, out of `linesCents`. `whole` is false when
 * the invoice holds anything else. `dispute` is `open` until the customer's bank decides, and `lostCents` is what it took back. */
export interface ChargedThere {
  customer: string; subscription: string; invoice: string; number: string; currency: string
  paidCents: number; refundedCents: number; dispute: 'open' | 'lost' | 'closed' | null; lostCents: number
  shared: Days[]; theirs: Days[]; sharedCents: number; linesCents: number; whole: boolean
}

/** The days of a Stripe line in which the plan runs here. Stripe renews at an hour and Nectar on a date, so one day at
 * the edge of a period that lies on the other side is the same renewal, not a second charge. */
function sharedDays(line: Days, start: string, end: string | null): Days | null {
  const from = line.from > start ? line.from : start, to = end && end < line.to ? end : line.to
  if (from >= to) return null
  return daysBetween(from, to) === 1 && (line.from < from || to < line.to) ? null : { from, to }
}
/** One entry for days that touch. A gap stays a gap: an invoice can hold two periods around one that Stripe never billed. */
function joined(days: Days[]): Days[] {
  const out: Days[] = []
  for (const row of [...days].sort((a, b) => a.from < b.from ? -1 : a.from > b.from ? 1 : 0)) {
    const last = out.at(-1)
    if (last && row.from <= last.to) { if (row.to > last.to) last.to = row.to } else out.push({ ...row })
  }
  return out
}

/** What Stripe still holds of its payment. */
export const keptThere = (facts: ChargedThere) => Math.max(0, facts.paidCents - facts.refundedCents - facts.lostCents)
/** Stripe says for good that a charge was disputed, also after the bank has decided, so the disputes themselves are read. */
const ENDED = ['won', 'warning_closed', 'prevented']
async function bankOf(stripe: StripeClient, charge: Row): Promise<Pick<ChargedThere, 'dispute' | 'lostCents'>> {
  if (charge.disputed !== true) return { dispute: null, lostCents: 0 }
  const disputes = await completeList(stripe, '/disputes', { charge: providerReference(charge.id) }), lost = disputes.filter(row => row.status === 'lost')
  const open = !disputes.length || disputes.some(row => row.status !== 'lost' && !ENDED.includes(row.status))
  return { dispute: open ? 'open' : lost.length ? 'lost' : 'closed', lostCents: lost.reduce((sum, row) => sum + integer(row.amount), 0) }
}

export function readFacts(detail: string | undefined): ChargedThere | null {
  const facts = parseJson<ChargedThere | null>(detail, null)
  return Array.isArray(facts?.shared) ? facts : null
}
export const latestChargedThere = async (env: Bindings, task: string) =>
  readFacts((await one(env, 'SELECT detail FROM nc_audit WHERE action = ? AND subject = ? ORDER BY seq DESC LIMIT 1', CHARGED_THERE, task))?.detail)

/** Stripe told of a payment, refund or dispute on a bill of its own. */
export async function noteChargedThere(env: Bindings, stripe: StripeClient, { subscription, invoice, charge }: { subscription: string; invoice: Row; charge: string }) {
  const sub = await one(env, `SELECT s.customer_id, s.cutover_start, s.end_date FROM nc_subscriptions s JOIN nc_customers c ON c.id = s.customer_id
    WHERE s.provider_ref = ? AND s.origin = 'import' AND s.created_by = ? AND s.billing_mode = 'live' AND s.cutover_start IS NOT NULL AND c.erased_at IS NULL`, subscription, importedBySource('stripe'))
  if (!sub || !charge) return
  const id = await fingerprint({ chargedThere: invoice.id }), known = await latestChargedThere(env, id), { timezone } = await requireBusiness(env)
  // The days are read once, as the plan stood then: a plan that ends here later must not hide a refund or a dispute.
  const what = known ?? await sharedLines(stripe, invoice, sub, timezone)
  if (!what) return
  // A message can be older than the payment is now.
  const paid = await stripe(`/charges/${encodeURIComponent(providerReference(charge))}`)
  // A dispute nobody could read is still undecided for whoever reads the task. Stripe then sends its message again.
  let unread: unknown = null
  const bank = await bankOf(stripe, paid).catch((error: unknown) => { unread = error; return { dispute: 'open' as const, lostCents: known?.lostCents ?? 0 } })
  const facts: ChargedThere = { ...what, customer: sub.customer_id, subscription, invoice: invoice.id, number: String(invoice.number || invoice.id), currency: String(invoice.currency).toUpperCase(),
    paidCents: integer(invoice.amount_paid), refundedCents: integer(paid.amount_refunded ?? 0), ...bank }
  const at = clockInstant(env), here = guard(env, 'stale', 'EXISTS(SELECT 1 FROM nc_customers WHERE id = ? AND erased_at IS NULL)', sub.customer_id)
  const audit = { actor: 'system:processor', action: CHARGED_THERE, subject: id, detail: facts }
  if (known) {
    if (canonical(known) !== canonical(facts)) await commit(env, [here], audit)
    if (unread) throw unread
    return
  }
  // Given back before anybody was told: nobody paid twice.
  if (!keptThere(facts)) return
  try {
    await commit(env, [here, stmt(env, `INSERT INTO nc_tasks (id, customer_id, title, due_date, status, created_by, created_at) VALUES (?, ?, ?, ?, 'open', 'system:processor', ?)`,
      id, sub.customer_id, `Possible double charge: Stripe Billing took ${namedMoney(facts.paidCents, facts.currency)} on invoice ${facts.number} of ${subscription}, for days the plan was due to run here too (${periodsText(facts.shared)}). Compare both sides before you end, charge or refund anything`, today(timezone, at), at)], audit)
  } catch (error) {
    // Stripe sends several messages about one payment at once, and another of them told of it first.
    if (!(error instanceof NectarError && error.code === 'already_exists')) throw error
  }
  if (unread) throw unread
}

/** Stripe's lines for days in which the plan runs here too, or null when it took nothing for such days. */
async function sharedLines(stripe: StripeClient, invoice: Row, sub: Row, timezone: string): Promise<Pick<ChargedThere, 'shared' | 'theirs' | 'sharedCents' | 'linesCents' | 'whole'> | null> {
  const day = (seconds: number) => localDate(seconds * 1000, timezone)
  // The invoice itself carries only its first lines.
  const every: Row[] = invoice.lines?.has_more ? await completeList(stripe, `/invoices/${encodeURIComponent(providerReference(invoice.id))}/lines`) : invoice.lines?.data ?? []
  const lines = every.filter(line => line.amount).map(line => {
    const theirs = line.period?.start && line.period?.end ? { from: day(line.period.start), to: day(line.period.end) } : null
    return { cents: integer(line.amount), theirs, shared: theirs && sharedDays(theirs, sub.cutover_start, sub.end_date) }
  })
  const both = lines.filter(line => line.shared), sharedCents = both.reduce((sum, line) => sum + line.cents, 0)
  const total = (days: Days) => both.reduce((sum, line) => sum + (line.theirs!.from === days.from && line.theirs!.to === days.to ? line.cents : 0), 0)
  // A charge and its credit for the same days leave nothing taken for them.
  const taken = both.filter(line => total(line.theirs!) > 0)
  if (sharedCents <= 0 || !taken.length) return null
  return { shared: joined(taken.map(line => line.shared!)), theirs: joined(taken.map(line => line.theirs!)), sharedCents, linesCents: lines.reduce((sum, line) => sum + line.cents, 0),
    whole: lines.every(line => line.shared && line.shared.from === line.theirs!.from && line.shared.to === line.theirs!.to) }
}
