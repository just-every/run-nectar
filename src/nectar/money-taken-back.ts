// A card dispute the company lost, or a refund somebody made in Stripe: the
// money is gone, the bill still counts as paid and the customer keeps access.
// Neither ends access by itself. Each puts one item before the people who
// approve, until one of them collects the bill again, ends the access or leaves
// it as it is. Opening the bill again charges nothing and mails nobody.
import type { Bindings } from '../auth.server'
import { actorLabel, requireMember, requireRead, type Actor } from './actor'
import { reopenedSql } from './balance-sql'
import { requireBusiness } from './business'
import { clockInstant } from './clock'
import { all, commit, fingerprint, guard, insist, newId, parseJson, stmt, type Row } from './core'
import { localDate } from './dates'
import type { Input } from './input'
import { requireFreshFactor } from './mfa'
import { refundActorGuard } from './prepaid-refund-records'
import { cashRefunds } from './processor-reports'
import { blocked, heldOf, refundRows } from './refund-credits'

export const TAKEN_BACK_KINDS = ['dispute_lost', 'refunded_in_stripe'] as const
export const TAKEN_BACK_CHOICES = ['collect_again', 'end_access', 'leave'] as const
type Choice = (typeof TAKEN_BACK_CHOICES)[number]
const LEAVE = 'money-back.leave', PAGE = 500

export interface TakenBack {
  kind: (typeof TAKEN_BACK_KINDS)[number]; reference: string; date: string
  invoice: string; number: string; customer: string; customerName: string
  amountCents: number; currency: string
  /** What the bill pays for, and the day its access ends where that is already settled. */
  subscription: string | null; accessEndsOn: string | null
  choices: Choice[]; next: string
}
interface Found extends TakenBack { at: number; accountRef: string; paymentId: string; state: 'open' | 'left' | 'access_ended'; revision: string | null }

/** Lost disputes with each bill the disputed payment still pays. The day it was lost is the day Stripe closed it. */
const lostDisputes = `SELECT d.*,i.id AS invoice_id,i.number,i.subscription_id,c.id AS customer_id,c.name AS customer_name,${heldOf('d.payment_id', 'i.id')} AS held
  FROM (SELECT o.account_ref,o.object_ref AS reference,o.amount_cents-COALESCE((SELECT SUM(z.amount_cents) FROM nc_processor_reversals z WHERE z.account_ref=o.account_ref AND z.source_ref=o.object_ref),0) AS amount,UPPER(o.currency) AS currency,
      COALESCE((SELECT MIN(e.occurred_at) FROM nc_processor_events e WHERE e.account_ref=o.account_ref AND e.object_ref=o.object_ref AND e.event_type='charge.dispute.closed' AND e.status='applied'),o.observed_at) AS at,
      COALESCE((SELECT MIN(t.payment_id) FROM nc_processor_transactions t WHERE t.account_ref=o.account_ref AND t.source_ref=o.object_ref),
        (SELECT MIN(a.payment_id) FROM nc_allocations a WHERE a.invoice_id=o.invoice_id HAVING COUNT(DISTINCT a.payment_id)=1)) AS payment_id
    FROM nc_processor_objects o WHERE o.kind='dispute' AND o.status='lost') d
  JOIN (SELECT payment_id,invoice_id,MIN(allocated_at) AS since FROM nc_allocations GROUP BY payment_id,invoice_id) a ON a.payment_id=d.payment_id
  JOIN nc_invoices i ON i.id=a.invoice_id JOIN nc_customers c ON c.id=i.customer_id
  WHERE d.amount>0 AND NOT EXISTS(SELECT 1 FROM nc_processor_reversals z WHERE z.account_ref=d.account_ref AND z.source_ref=d.reference AND z.invoice_id=i.id)
    AND i.status='issued' AND i.currency=d.currency AND c.erased_at IS NULL AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (i.id,c.id)) ORDER BY d.at,d.reference,a.since,i.id`
/** A refund with evidence of its money, no credit note and no bill opened for it. */
const openRefund = `r.native_id IS NULL AND r.consistent AND NOT ${reopenedSql('r.account_ref', 'r.refund_ref')}`

async function found(env: Bindings): Promise<Found[]> {
  const disputes = await all(env, lostDisputes), refunds = await all(env, `SELECT DISTINCT r.customer_id FROM (${cashRefunds}) r WHERE ${openRefund}`)
  if (!disputes.length && !refunds.length) return []
  const rows: Row[] = [], left = new Map<string, number>()
  for (const row of disputes) {
    // A payment can cover several bills, and each is asked for no more than the payment still holds there.
    const remains = left.get(`${row.account_ref} ${row.reference}`) ?? row.amount, amount = Math.min(remains, row.held)
    left.set(`${row.account_ref} ${row.reference}`, remains - Math.max(0, amount))
    if (amount > 0) rows.push({ ...row, amount, kind: 'dispute_lost' })
  }
  if (refunds.length) for (const row of await refundRows(env, { customer: refunds.length === 1 ? refunds[0]!.customer_id : null })) {
    if (row.failed || row.credit_id || row.reopened || !row.invoice_id || !row.payment_id) continue
    // Credit for prepaid value has its own steps, but its bill can be opened again like any other.
    const reason = blocked({ ...row, unsupported: 0 } as Row)
    if (reason && ['customer_erased', 'refund_invoice_unknown', 'invoice_refund_unresolved', 'refund_already_reversed', 'refund_payment_reversed'].includes(reason)) continue
    rows.push({ ...row, reference: row.refund_ref, kind: 'refunded_in_stripe', reason })
  }
  if (!rows.length) return []
  const { timezone } = await requireBusiness(env), today = localDate(clockInstant(env), timezone)
  const list = (key: string) => JSON.stringify([...new Set(rows.map(row => row[key]).filter(Boolean))])
  const [subscriptions, decided] = await Promise.all([
    all(env, `SELECT s.id,s.revision,s.end_date,l.effective_date,l.created_at,(SELECT MAX(p.prepared_at) FROM nc_interval_cancellations p WHERE p.subscription_id=s.id AND p.status='pending') AS waiting
      FROM nc_subscriptions s LEFT JOIN nc_subscription_lifecycle l ON l.subscription_id=s.id AND l.kind='cancel' AND NOT EXISTS(SELECT 1 FROM nc_subscription_lifecycle z WHERE z.related_id=l.id)
      WHERE s.id IN (SELECT value FROM json_each(?))`, list('subscription_id')),
    all(env, 'SELECT subject,detail FROM nc_audit WHERE action=? AND subject IN (SELECT value FROM json_each(?))', LEAVE, list('invoice_id')),
  ])
  const leaves = new Set(decided.map(row => { const detail = parseJson<Row>(row.detail, {}); return `${row.subject} ${detail.accountRef} ${detail.reference}` }))
  return rows.map(row => {
    const sub = subscriptions.find(candidate => candidate.id === row.subscription_id)
    // Access ended after the money left answers the item. Access that had ended before does not: nobody chose it for this.
    const answered = !!sub && Math.max(sub.effective_date ? sub.created_at : 0, sub.waiting ?? 0) >= row.at
    const accessEndsOn: string | null = sub?.effective_date ?? (sub?.end_date && sub.end_date <= today ? sub.end_date : null)
    const state = leaves.has(`${row.invoice_id} ${row.account_ref} ${row.reference}`) ? 'left' as const : answered ? 'access_ended' as const : 'open' as const
    const choices: Choice[] = [...(row.reason ? [] : ['collect_again' as const]), ...(sub && !accessEndsOn && !sub.waiting ? ['end_access' as const] : []), 'leave']
    return { kind: row.kind, reference: row.reference, date: row.refunded_on ?? localDate(row.at, timezone), invoice: row.invoice_id, number: row.number, customer: row.customer_id, customerName: row.customer_name,
      amountCents: row.amount, currency: row.currency, subscription: row.subscription_id ?? null, accessEndsOn, choices,
      next: `A person with approval decides at /app/invoices/${row.invoice_id}#money-back. Until then the bill counts as paid${accessEndsOn ? '' : ' and access goes on'}. Nothing is charged by itself.`,
      at: row.at, accountRef: row.account_ref, paymentId: row.payment_id, state, revision: sub?.revision ?? null }
  })
}

/** Every item that waits for a decision, oldest first. */
export const openTakenBack = async (env: Bindings) => (await found(env)).filter(row => row.state === 'open')
/** One bill's items for its page, with the ones already answered another way than by opening the bill. */
export const takenBackOf = async (env: Bindings, invoice: string) => (await found(env)).filter(row => row.invoice === invoice)

/** Whether Stripe can tell Nectar of a refund or dispute at all. Without its webhook an empty list proves nothing. */
export const stripeReports = (env: Bindings) => !!env.STRIPE_WEBHOOK_SECRET?.trim()

export async function moneyTakenBack(env: Bindings, actor: Actor) {
  for (const family of ['customers', 'invoices', 'payments'] as const) requireRead(actor, family)
  const open = await openTakenBack(env)
  return { asOf: localDate(clockInstant(env), (await requireBusiness(env)).timezone), stripeReports: stripeReports(env), more: open.length > PAGE,
    items: open.slice(0, PAGE).map(({ at: _at, accountRef: _account, paymentId: _payment, state: _state, revision: _revision, ...item }): TakenBack => item) }
}

/** `collect_again` makes the bill owed again by what went back. `leave` closes the item and changes nothing else.
 * Ending access is the ordinary cancellation. */
export async function decideTakenBack(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  await requireFreshFactor(env, actor)
  input.only(['invoice', 'reference', 'decision', 'confirm', 'returnTo'])
  const invoice = input.text('invoice', { max: 100 }), reference = input.text('reference', { max: 255 }), decision = input.text('decision', { max: 20 })
  insist(decision === 'collect_again' || decision === 'leave', 'invalid_decision')
  insist(input.flag('confirm'), 'confirmation_required')
  const [done] = await all(env, 'SELECT COALESCE(SUM(amount_cents),0) AS cents FROM nc_processor_reversals WHERE invoice_id=? AND source_ref=?', invoice, reference)
  if (decision === 'collect_again' && done.cents) return { id: invoice, reference, decision, amountCents: done.cents as number, replayed: true }
  const item = (await takenBackOf(env, invoice)).find(row => row.reference === reference)
  insist(item, 'money_back_not_open', 404)
  if (decision === 'leave' && item.state === 'left') return { id: invoice, reference, decision, replayed: true }
  insist(item.choices.includes(decision), 'money_back_needs_check', 409)
  const at = clockInstant(env), source = [item.accountRef, reference] as const
  const audit = (action: string) => ({ actor: actorLabel(actor), action, subject: invoice, detail: { kind: item.kind, accountRef: item.accountRef, reference, amount: item.amountCents, currency: item.currency, invoice: item.number } })
  const fresh = guard(env, 'money_back_changed', item.kind === 'dispute_lost'
    ? "EXISTS(SELECT 1 FROM nc_processor_objects WHERE account_ref=? AND object_ref=? AND kind='dispute' AND status='lost')"
    : `EXISTS(SELECT 1 FROM (${cashRefunds}) r WHERE r.account_ref=? AND r.refund_ref=? AND ${openRefund})`, ...source)
  if (decision === 'leave') {
    await commit(env, [refundActorGuard(env, actor), fresh], audit(LEAVE))
    return { id: invoice, reference, decision }
  }
  // Newest use of the payment first, so a bill paid in parts gives back the last part.
  const places = await all(env, `SELECT a.id,a.amount_cents-COALESCE((SELECT SUM(amount_cents) FROM nc_processor_reversals WHERE allocation_id=a.id),0) AS held
    FROM nc_allocations a WHERE a.payment_id=? AND a.invoice_id=? ORDER BY a.allocated_at DESC,a.rowid DESC`, item.paymentId, invoice)
  const reversals: D1PreparedStatement[] = []
  let left = item.amountCents
  for (const place of places) {
    const amount = Math.min(left, place.held)
    if (amount <= 0) continue
    left -= amount
    reversals.push(stmt(env, 'INSERT INTO nc_processor_reversals(id,account_ref,source_ref,allocation_id,invoice_id,customer_id,amount_cents,occurred_at) VALUES(?,?,?,?,?,?,?,?)',
      await fingerprint({ account: item.accountRef, object: reference, allocation: place.id }), ...source, place.id, invoice, item.customer, amount, at))
  }
  insist(!left, 'money_back_changed', 409)
  await commit(env, [refundActorGuard(env, actor), fresh,
    guard(env, 'money_back_changed', 'NOT EXISTS(SELECT 1 FROM nc_processor_reversals WHERE account_ref=? AND source_ref=? AND invoice_id=?)', ...source, invoice),
    guard(env, 'money_back_changed', `${heldOf('?', '?')}>=?`, ...[1, 2, 3].flatMap(() => [item.paymentId, invoice]), item.amountCents),
    ...reversals,
    // An automatic charge or retry left over from before this bill was paid must not take the card for it now.
    stmt(env, "UPDATE nc_automatic_collections SET status='revoked',revision=? WHERE invoice_id=? AND status='active'", newId(), invoice),
    stmt(env, "UPDATE nc_retry_series SET status='blocked',next_at=NULL,revision=? WHERE invoice_id=? AND status='scheduled'", newId(), invoice),
  ], audit('money-back.collect'))
  return { id: invoice, reference, decision, amountCents: item.amountCents }
}
