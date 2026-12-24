// A follow-up task about money Stripe Billing took says what each side did, as the records stand when it is read: a bill
// here can be issued, paid or credited after the task was opened. Dates of a plan never count as a charge here.
import type { Bindings } from '../../auth.server'
import { canRead, type Actor } from '../actor'
import { BALANCE_SQL, PROCESSOR_REVERSED_SQL } from '../balance-sql'
import { all, one, type Row } from '../core'
import { daysBetween, formatDate, formatPeriod } from '../dates'
import { namedMoney } from '../decimal'
import { chargeUnresolvedSql } from '../invoice-voids'
import { UNALLOCATED_SQL } from '../receivables'
import { cashReturnedCents } from '../refund-credits'
import { CHARGED_THERE, latestChargedThere, type ChargedThere } from './charged-there'

/** `both_paid`: both hold money for the shared days. `unpaid_here`: a bill here asks for them too. `closed_here`: a bill here was
 * closed without money. `draft_here` and `not_billed_here`: Nectar asked the customer for nothing yet. `returned_there`: Stripe gave its money back. */
export type BothSidesState = 'both_paid' | 'unpaid_here' | 'closed_here' | 'draft_here' | 'not_billed_here' | 'returned_there'
export interface BillHere { invoice: string; number: string | null; currency: string; totalCents: number; receivedCents: number; owedCents: number; chargeUnresolved: boolean }
export interface BothSides { state: BothSidesState; stripe: Omit<ChargedThere, 'customer'>; here: BillHere[]; onNoBill: { currency: string; cents: number }[]; finding: string; next: string }

const overlap = (row: Row, { from, to }: ChargedThere['shared']) => daysBetween(row.period_start > from ? row.period_start : from, row.period_end < to ? row.period_end : to)

/** Bills of this plan whose own lines cover the shared days, also one its parent pays. One day at the edge belongs to the bill beside it. */
async function billsHere(env: Bindings, facts: ChargedThere) {
  const lines = await all(env, `SELECT i.id, i.number, i.status, i.currency, i.total_cents, l.period_start, l.period_end, ${BALANCE_SQL} AS owed, ${chargeUnresolvedSql('i.id')} AS unresolved,
      COALESCE((SELECT SUM(amount_cents) FROM nc_allocations WHERE invoice_id = i.id), 0) - ${PROCESSOR_REVERSED_SQL} AS received
    FROM nc_invoices i JOIN nc_invoice_lines l ON l.invoice_id = i.id
    WHERE i.status IN ('draft', 'approved', 'issued') AND l.amount_cents <> 0 AND l.period_start < ? AND l.period_end > ?
      AND EXISTS(SELECT 1 FROM nc_subscriptions s WHERE s.provider_ref = ? AND s.customer_id = ? AND (s.id = i.subscription_id OR EXISTS(SELECT 1 FROM nc_hierarchy_sources h WHERE h.invoice_id = i.id AND h.subscription_id = s.id)))
    ORDER BY i.issue_date, i.id`, facts.shared.to, facts.shared.from, facts.subscription, facts.customer)
  const least = Math.min(2, daysBetween(facts.shared.from, facts.shared.to)), bills = new Map(lines.filter(row => overlap(row, facts.shared) >= least).map(row => [row.id as string, row]))
  return Promise.all([...bills.values()].map(async row => ({ issued: row.status === 'issued', bill: { invoice: row.id, number: row.number, currency: row.currency, totalCents: row.total_cents,
    receivedCents: row.received - (row.received > 0 ? await cashReturnedCents(env, row.id) : 0), owedCents: row.status === 'issued' ? row.owed : 0, chargeUnresolved: !!row.unresolved } as BillHere })))
}

/** What Stripe's invoice holds beside the shared days, so that a match on some lines or days is not read as the whole of it. */
function restOf(facts: ChargedThere, stripe: (cents: number) => string) {
  if (facts.whole) return ''
  const outside = facts.theirs.from < facts.shared.from || facts.theirs.to > facts.shared.to, others = facts.sharedCents !== facts.linesCents
  return ` Not all of Stripe’s invoice is for these days.${others ? ` Only ${stripe(facts.sharedCents)} of its ${stripe(facts.linesCents)}, before tax and discounts, is on lines that reach into them.` : ''}${outside ? ` ${others ? 'Those' : 'Its'} lines run ${formatPeriod(facts.theirs.from, facts.theirs.to)}, so only a part of their amount is for the shared days.` : ''}`
}

function said(facts: ChargedThere, state: BothSidesState, bills: BillHere[], ends: string | null) {
  const names = bills.map(row => row.number).filter(Boolean).join(' and '), kept = facts.paidCents - facts.refundedCents, stripe = (cents: number) => namedMoney(cents, facts.currency), days = formatPeriod(facts.shared.from, facts.shared.to)
  const part = restOf(facts, stripe)
  const onward = `Nectar cannot see whether the plan still runs in Stripe, so look there first. ${ends ? `Here it ends on ${formatDate(ends)}: if you end it in Stripe as well, nobody bills the customer after that.` : 'Then let one side go on billing: end the plan on the other, never on both, or you lose the subscription.'}`
  const returned = facts.refundedCents ? ` Stripe gave ${stripe(facts.refundedCents)} back${kept > 0 ? ` and kept ${stripe(kept)}` : ''}.` : ''
  const bank = facts.disputed ? ' The customer’s bank disputes the payment in Stripe: settle that there, and do not refund it as well.' : ''
  const waits = bills.some(row => row.chargeUnresolved) ? ' A card charge for it has no answer yet: check that payment first.' : ''
  const sums = (of: 'receivedCents' | 'owedCents') => bills.filter(row => row[of] > 0).map(row => `${namedMoney(row[of], row.currency)}${bills.length > 1 || of === 'receivedCents' ? ` on ${row.number}` : ''}`).join(' and ')
  const other = bills.some(row => row.currency !== facts.currency) ? ' The two are in different currencies, so compare them with what was agreed.' : ''
  const text: Record<BothSidesState, [string, string]> = {
    both_paid: [`Both sides hold money for ${days}: Stripe ${stripe(kept)}, and Nectar ${sums('receivedCents')}.${other}`,
      `Compare the lines of both bills. If they are for the same service, give the shared part back once, on one side only. ${onward}`],
    unpaid_here: [`Nectar’s ${bills.length > 1 ? 'bills' : 'bill'} ${names} ${bills.length > 1 ? 'cover' : 'covers'} ${days} too. ${sums('owedCents')} of it is still owed and nothing was received here.${waits}${other}`,
      `Compare the lines before you collect it. If they are for the same service, keep one of the two bills. ${onward}`],
    closed_here: [`Nectar’s bill ${names} for ${days} was closed without a payment, so only Stripe holds money for these days.`, `Nothing is paid twice. ${onward}`],
    draft_here: [`Nectar has a draft for ${days}, not issued. Nothing was asked for here yet, so nothing is paid twice.`, `Decide which side bills these days before you issue the draft. ${onward}`],
    not_billed_here: [`Nectar has issued no bill for ${days}, so nothing is paid twice yet. The next bill run can still bill these days.`, `Decide which side bills them before that run, and keep this task open until then. ${onward}`],
    returned_there: [`Stripe gave the whole ${stripe(facts.paidCents)} back, so it holds no money for ${days}.`, `Give nothing back here for it. If the plan still runs in Stripe, its next renewal charges again. ${onward}`],
  }
  const [finding, next] = text[state]
  return { finding: `${finding}${state === 'returned_there' ? '' : returned}${part}${bank}`, next }
}

async function bothSides(env: Bindings, facts: ChargedThere): Promise<BothSides> {
  const found = await billsHere(env, facts), plan = await one(env, 'SELECT end_date FROM nc_subscriptions WHERE provider_ref = ? AND customer_id = ?', facts.subscription, facts.customer)
  const issued = found.filter(row => row.issued).map(row => row.bill), paid = issued.filter(row => row.receivedCents > 0), owed = issued.filter(row => row.owedCents > 0)
  const state: BothSidesState = facts.refundedCents >= facts.paidCents ? 'returned_there' : paid.length ? 'both_paid' : owed.length ? 'unpaid_here' : issued.length ? 'closed_here' : found.length ? 'draft_here' : 'not_billed_here'
  const here = issued.length ? issued : found.map(row => row.bill), { finding, next } = said(facts, state, state === 'both_paid' ? paid : state === 'unpaid_here' ? owed : here, plan?.end_date ?? null)
  const onNoBill = await all<{ currency: string; cents: number }>(env, `SELECT p.currency, SUM(${UNALLOCATED_SQL}) AS cents FROM nc_payments p WHERE p.customer_id = ? GROUP BY p.currency HAVING cents > 0 ORDER BY p.currency`, facts.customer)
  const { customer: _customer, ...stripe } = facts
  return { state, stripe, here, onNoBill, next,
    finding: `${finding}${onNoBill.length ? ` You also hold ${onNoBill.map(row => namedMoney(row.cents, row.currency)).join(' and ')} from this customer on no bill, which can be a second payment.` : ''}` }
}

/** Adds both sides to each open task that needs them, for a reader who may see bills and payments. */
export async function withBothSides(env: Bindings, actor: Actor, tasks: Row[]): Promise<Row[]> {
  const asks = (row: Row) => row.status === 'open' && row.created_by === 'system:processor'
  if (!canRead(actor, 'invoices') || !canRead(actor, 'payments') || !tasks.some(asks)
    || !await one(env, 'SELECT 1 FROM nc_audit WHERE action = ? LIMIT 1', CHARGED_THERE)) return tasks
  return Promise.all(tasks.map(async row => {
    const facts = asks(row) ? await latestChargedThere(env, row.id) : null
    return facts?.shared ? { ...row, bothSides: await bothSides(env, facts) } : row
  }))
}
