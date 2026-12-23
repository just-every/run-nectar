// NEC-14: a plan, seat or cancellation request an agent prepares and a person
// approves. The figures and the writes are the ones the member doors use.
import type { Bindings } from '../auth.server'
import { actorLabel, type Actor } from './actor'
import { all, guard, insist, newId, now, stmt, type Audit, type Row } from './core'
import { addDays } from './dates'
import { Input } from './input'
import { cancelApproved, cancellationTerms } from './lifecycle-cancel'
import { changePlan, itemChangeReach, requireSubscription, subscriptionItemChangeStatements } from './subscriptions'

const itemName = (row: Row) => `${row.product_name}${row.nickname ? ` ${row.nickname}` : ''} (v${row.version})`

/** The subscription's items in service on a day, named as its invoices name them. */
async function itemsOn(env: Bindings, subscription: string, day: string) {
  return (await all(env, `SELECT i.id,i.quantity,p.kind,p.unit_amount,p.version,p.nickname,pr.name AS product_name FROM nc_items i
    JOIN nc_prices p ON p.id=i.price_id JOIN nc_products pr ON pr.id=p.product_id
    WHERE i.subscription_id=? AND i.effective_from<? AND (i.effective_to IS NULL OR i.effective_to>=?) ORDER BY i.effective_from,i.id`, subscription, day, day))
    .map(row => ({ item: row.id, name: itemName(row), kind: row.kind, quantity: row.quantity, unitAmount: row.unit_amount }))
}

export async function subscriptionChangePlan(env: Bindings, payload: Row) {
  const { sub, item, price, quantity, date, preview } = await changePlan(env, Input.of(payload))
  const p = preview as Row
  return {
    normalized: { subscription_change: true, subscription: sub.id, item: item.id, price: price.id, quantity, effective_date: date,
      price_switch: price.id !== item.price_id },
    impact: { customer: { id: sub.customer_id, name: sub.customer_name, currency: sub.currency }, change: p },
    basis: { subscription: [sub.id, sub.revision], cents: [p.before.cents, p.after.cents, p.nextPeriod.cents] },
  }
}

export async function applySubscriptionChange(env: Bindings, actor: Actor, row: Row, payload: Row) {
  const { sub, item, price, quantity, date, preview } = await changePlan(env, Input.of(payload)), id = newId(), at = now(), by = actorLabel(actor)
  const reach = itemChangeReach(env, sub, item, date)
  const audit: Audit = { actor: by, action: 'change.approve', subject: id, detail: { subscription: sub.id, effective: date, proposal: row.id, preview } }
  return { result: { change: id, subscription: sub.id }, audit, statements: [
    ...reach.guards,
    guard(env, 'already_billed', "NOT EXISTS(SELECT 1 FROM nc_invoices WHERE subscription_id = ? AND status = 'issued' AND period_end > ?)", sub.id, date),
    stmt(env, "INSERT INTO nc_changes (id, subscription_id, item_id, new_price_id, new_quantity, effective_date, subscription_revision, preview_json, status, created_by, created_at, decided_by, decided_at, prepared_by_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?, ?, ?, ?)",
      id, sub.id, item.id, price.id, quantity, date, sub.revision, JSON.stringify(preview), row.created_by, row.created_at, by, at, row.prepared_by_id),
    ...subscriptionItemChangeStatements(env, { id, subscription: sub.id, item: item.id, price: price.id, quantity, from: date, to: reach.to, at }),
  ] }
}

export async function subscriptionCancelPlan(env: Bindings, payload: Row) {
  const input = Input.of(payload), sub = await requireSubscription(env, input.text('subscription', { max: 100 }))
  const { term, transition, plan } = await cancellationTerms(env, sub, input)
  // Credits on service already invoiced carry their own approval, which starts on the member's cancel form.
  insist(!plan.credits.length, 'cancellation_credit_needs_person', 409)
  // The approver reads what already went back, and approval refuses if that changed.
  const returned = plan.returned ? { returned: plan.returned } : {}
  const neverBegins = transition.date === sub.start_date, items = await itemsOn(env, sub.id, neverBegins ? addDays(sub.start_date, 1) : transition.date)
  return {
    normalized: { subscription_cancel: true, subscription: sub.id, mode: transition.mode, effective_date: transition.requested,
      end_date: transition.date, reason: transition.reason },
    impact: { customer: { id: sub.customer_id, name: sub.customer_name, currency: sub.currency }, cancellation: { endDate: transition.date, ...(neverBegins ? { neverBegins } : {}), items, ...returned } },
    basis: { subscription: [sub.id, sub.revision], term: term ? [term.id, term.revision] : null, endDate: transition.date, policy: transition.policy.revision, ...returned },
  }
}

/** `revision` is the one the proposal was checked against; closing the proposal lands with the cancellation or not at all. */
export async function applySubscriptionCancel(env: Bindings, actor: Actor, payload: Row, revision: string, approval: { statements: D1PreparedStatement[]; audit: Audit }) {
  const { id: subscription, ...result } = await cancelApproved(env, actor, Input.of({ subscription: payload.subscription, revision,
    mode: payload.mode, effective_date: payload.effective_date, reason: payload.reason }), approval)
  return { subscription, ...result }
}
