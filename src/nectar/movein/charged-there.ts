// After the start here: Stripe Billing took money for days in which a moved-in plan also runs here. That alone is no
// double payment, so one follow-up task asks a person to compare both sides, and nothing is ended, charged or refunded.
// What Stripe did is kept with the task; `both-sides.ts` reads what Nectar billed and received each time it is shown.
import type { Bindings } from '../../auth.server'
import { requireBusiness } from '../business'
import { clockInstant } from '../clock'
import { canonical, commit, fingerprint, guard, NectarError, one, parseJson, stmt, type Row } from '../core'
import { daysBetween, formatPeriod, localDate, today } from '../dates'
import { namedMoney } from '../decimal'
import { providerReference, type StripeClient } from '../payments/stripe'
import { completeList, integer, ref } from '../processor-source'
import { importedBySource } from './sources'

export const CHARGED_THERE = 'movein.charged_there'
export interface Days { from: string; to: string }
/** What Stripe said of one invoice. `shared` are the days this plan runs here too; `sharedCents` is what Stripe's lines
 * for them come to before tax and discounts, out of `linesCents`. `whole` is false when the invoice holds anything else. */
export interface ChargedThere {
  customer: string; subscription: string; invoice: string; number: string; currency: string
  paidCents: number; refundedCents: number; disputed: boolean
  shared: Days; theirs: Days; sharedCents: number; linesCents: number; whole: boolean
}

/** The days of a Stripe line in which the plan runs here. Stripe renews at an hour and Nectar on a date, so one day at
 * the edge of a period that lies on the other side is the same renewal, not a second charge. */
function sharedDays(line: Days, start: string, end: string | null): Days | null {
  const from = line.from > start ? line.from : start, to = end && end < line.to ? end : line.to
  if (from >= to) return null
  return daysBetween(from, to) === 1 && (line.from < from || to < line.to) ? null : { from, to }
}
const span = (days: Days[]): Days => ({ from: days.map(row => row.from).sort()[0]!, to: days.map(row => row.to).sort().at(-1)! })

export const latestChargedThere = async (env: Bindings, task: string) =>
  parseJson<ChargedThere | null>((await one(env, 'SELECT detail FROM nc_audit WHERE action = ? AND subject = ? ORDER BY seq DESC LIMIT 1', CHARGED_THERE, task))?.detail, null)

/** Stripe told of a payment, refund or dispute on a bill of its own. */
export async function noteChargedThere(env: Bindings, stripe: StripeClient, { subscription, invoice, charge }: { subscription: string; invoice: Row; charge: string }) {
  const sub = await one(env, `SELECT s.customer_id, s.cutover_start, s.end_date FROM nc_subscriptions s JOIN nc_customers c ON c.id = s.customer_id
    WHERE s.provider_ref = ? AND s.origin = 'import' AND s.created_by = ? AND s.billing_mode = 'live' AND s.cutover_start IS NOT NULL AND c.erased_at IS NULL`, subscription, importedBySource('stripe'))
  if (!sub || !charge) return
  const { timezone } = await requireBusiness(env), day = (seconds: number) => localDate(seconds * 1000, timezone)
  // The invoice itself carries only its first lines.
  const every: Row[] = invoice.lines?.has_more ? await completeList(stripe, `/invoices/${encodeURIComponent(providerReference(invoice.id))}/lines`) : invoice.lines?.data ?? []
  const lines = every.filter(line => line.amount).map(line => {
    const theirs = line.period?.start && line.period?.end ? { from: day(line.period.start), to: day(line.period.end) } : null
    return { cents: integer(line.amount), theirs, shared: theirs && sharedDays(theirs, sub.cutover_start, sub.end_date) }
  })
  const both = lines.filter(line => line.shared), sharedCents = both.reduce((sum, line) => sum + line.cents, 0)
  // A charge and its credit for the same days leave nothing taken for them.
  if (sharedCents <= 0) return
  // A message can be older than the payment is now.
  const paid = await stripe(`/charges/${encodeURIComponent(providerReference(charge))}`)
  const facts: ChargedThere = { customer: sub.customer_id, subscription, invoice: invoice.id, number: String(invoice.number || invoice.id), currency: String(invoice.currency).toUpperCase(),
    paidCents: integer(invoice.amount_paid), refundedCents: integer(paid.amount_refunded ?? 0), disputed: paid.disputed === true,
    shared: span(both.map(line => line.shared!)), theirs: span(both.map(line => line.theirs!)), sharedCents, linesCents: lines.reduce((sum, line) => sum + line.cents, 0),
    whole: lines.every(line => line.shared && line.shared.from === line.theirs!.from && line.shared.to === line.theirs!.to) }
  const id = await fingerprint({ chargedThere: invoice.id }), told = await one(env, 'SELECT status FROM nc_tasks WHERE id = ?', id)
  const at = clockInstant(env), here = guard(env, 'stale', 'EXISTS(SELECT 1 FROM nc_customers WHERE id = ? AND erased_at IS NULL)', sub.customer_id)
  const audit = { actor: 'system:processor', action: CHARGED_THERE, subject: id, detail: facts }
  if (told) {
    const known = await latestChargedThere(env, id)
    if (known && canonical(known) !== canonical(facts)) await commit(env, [here], audit)
    return
  }
  // Given back before anybody was told: nobody paid twice.
  if (facts.refundedCents >= facts.paidCents) return
  try {
    await commit(env, [here, stmt(env, `INSERT INTO nc_tasks (id, customer_id, title, due_date, status, created_by, created_at) VALUES (?, ?, ?, ?, 'open', 'system:processor', ?)`,
      id, sub.customer_id, `Possible double charge: Stripe Billing took ${namedMoney(facts.paidCents, facts.currency)} on invoice ${facts.number} of ${subscription}, and the plan also runs here ${formatPeriod(facts.shared.from, facts.shared.to)}. Compare both sides before you end, charge or refund anything`, today(timezone, at), at)], audit)
  } catch (error) {
    // Stripe sends several messages about one payment at once, and another of them told of it first.
    if (!(error instanceof NectarError && error.code === 'already_exists')) throw error
  }
}
