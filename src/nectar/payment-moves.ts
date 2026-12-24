// NEC-11: a payment on the wrong bill goes to the right one. The old place is
// kept in nc_payment_moves before its allocation leaves, in the same transaction.
import type { Bindings } from '../auth.server'
import { actorLabel, can, requireCapability, type Actor } from './actor'
import type { Pay } from './bank-matching'
import { BALANCE_SQL } from './balance-sql'
import { clockInstant } from './clock'
import { all, commit, guard, insist, newId, one, stmt, type Audit, type Row } from './core'
import type { Input } from './input'
import { keptApart, notKeptApart } from './kept-apart'
import { chargeAnswered } from './invoice-voids'
import { cents } from './decimal'
import { paymentSent } from './ledger/books-sent'
import { allocationFactStatements, UNALLOCATED_SQL } from './receivables'

export interface MoveInput { payment: string; from?: string; to?: { number: string; amount?: number }[]; customer?: string; reason: string }
export interface MovePlan {
  payment: Row; reference: string; currency: string; from: { allocation: string; bill: string; number: string; amount: number; at: number }[]
  to: Pay[]; owner: { id: string; name: string }; newOwner: { id: string; name: string }; left: number; apart: boolean; already: boolean
}

/** In place of a bill number: the money on no bill, which is the customer's credit. */
const CREDIT = 'credit'

// Money with a processor, a bank file, a return or another ledger behind it is
// corrected where that record lives, so those records keep agreeing.
const ELSEWHERE: [string, string][] = [
  ['SELECT 1 FROM nc_remittances WHERE payment_id=?1', 'payment_from_remittance'],
  ["SELECT 1 FROM nc_balance_entries WHERE payment_id=?1 UNION ALL SELECT 1 FROM nc_invoice_refunds WHERE payment_id=?1", 'payment_partly_returned'],
  ['SELECT 1 FROM nc_write_off_recoveries WHERE payment_id=?1', 'payment_recovers_write_off'],
  [`SELECT 1 WHERE ${paymentSent(1)}`, 'payment_in_company_books'],
  [`SELECT 1 FROM nc_processor_reversals WHERE allocation_id IN (SELECT id FROM nc_allocations WHERE payment_id=?1) UNION ALL SELECT 1 FROM nc_processor_cash_applications WHERE payment_id=?1
    UNION ALL SELECT 1 FROM nc_automatic_collections WHERE payment_id=?1 UNION ALL SELECT 1 FROM nc_native_collections WHERE payment_id=?1`, 'payment_from_processor'],
  [`SELECT 1 FROM nc_ach_payment_evidence WHERE payment_id=?1 UNION ALL SELECT 1 FROM nc_invoice_partial_payments WHERE payment_id=?1 UNION ALL SELECT 1 FROM nc_payment_link_attributions WHERE payment_id=?1`, 'payment_from_processor'],
]

/** Whether a payment, `p`, can be moved at all. The same rules as `planMove` reads one by one, for a list. */
export const MOVABLE_SQL = `(p.recorded_by<>'' AND p.method IN ('bank_transfer','check','other')${ELSEWHERE.map(([sql]) => ` AND NOT EXISTS(${sql.replaceAll('?1', 'p.id')})`).join('')})`

export async function planMove(env: Bindings, actor: Actor, input: MoveInput): Promise<MovePlan> {
  requireCapability(actor, 'receivables')
  const payment = await one(env, `SELECT p.*,c.name AS customer_name,${UNALLOCATED_SQL} AS unallocated FROM nc_payments p JOIN nc_customers c ON c.id=p.customer_id WHERE p.id=? AND c.erased_at IS NULL`, input.payment)
  insist(payment, 'payment_not_found', 404)
  insist(payment.recorded_by && ['bank_transfer', 'check', 'other'].includes(payment.method), 'payment_from_processor', 409)
  for (const [sql, code] of ELSEWHERE) insist(!await one(env, sql, payment.id), code, 409)
  const places = await all(env, 'SELECT a.id,a.invoice_id,a.amount_cents,a.allocated_at,i.number FROM nc_allocations a JOIN nc_invoices i ON i.id=a.invoice_id WHERE a.payment_id=? ORDER BY a.allocated_at,a.id', payment.id)
  const bill = async (number: string) => {
    const row = await one(env, `SELECT i.id,i.number,i.customer_id,i.currency,c.name,c.erased_at,${BALANCE_SQL} AS balance FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id WHERE i.status='issued' AND (i.number=? OR i.id=?)`, number, number)
    insist(row && !row.erased_at, 'invoice_not_found', 404)
    insist(row.currency === payment.currency, 'currency_mismatch', 409)
    return row
  }
  const targets: Row[] = []
  for (const row of input.to ?? []) {
    const target = await bill(row.number)
    insist(!targets.some(other => other.id === target.id), 'invoice_repeated')
    targets.push({ ...target, asked: row.amount })
  }
  const wanted = input.customer ?? targets[0]?.customer_id ?? payment.customer_id
  insist(targets.every(target => target.customer_id === wanted), 'different_customer', 409)
  const newOwner = await one(env, 'SELECT id,name,currency FROM nc_customers WHERE id=? AND erased_at IS NULL', wanted)
  insist(newOwner, 'customer_not_found', 404)
  insist(newOwner.currency === payment.currency, 'currency_mismatch', 409)
  // What the payment holds on no bill can go on one alone, and the bills it already pays stay paid.
  insist(input.from !== CREDIT || payment.unallocated > 0, 'payment_holds_nothing', 409)
  const source = input.from === CREDIT ? [] : input.from ? places.filter(place => place.number === input.from || place.invoice_id === input.from) : places
  insist(!input.from || input.from === CREDIT || source.length, 'payment_not_on_invoice', 409)
  // A payment has one customer, so it goes to another customer whole.
  insist(newOwner.id === payment.customer_id || source.length === places.length, 'move_whole_payment', 409)
  // Held money that a person kept apart from one of these bills stays held. What comes off another bill can still move, up to
  // the part of the payment that was never kept apart: only a person with approval brings the rest by way of another bill.
  const decided = new Map(await Promise.all(targets.map(async target => [target.id as string, (await keptApart(env, target.id)).get(payment.id) ?? 0] as const)))
  const apart = [...decided.values()].some(cents => cents > 0), stays = apart ? payment.unallocated : 0
  const approver = actor.kind === 'member' && can(actor, 'approve')
  const on = (rows: Row[], id: string) => rows.filter(place => place.invoice_id === id).reduce((sum, place) => sum + place.amount_cents, 0)
  insist(!stays || source.length, 'held_money_kept_apart', 409)
  let left = payment.unallocated - stays + source.reduce((sum, place) => sum + place.amount_cents, 0)
  const to = targets.map((target): Pay => {
    // The old place gives its money back first, so a bill can be both.
    const balance = target.balance + on(source, target.id), kept = decided.get(target.id)!, now = on(places, target.id)
    const amount = target.asked ?? Math.min(left, balance)
    insist(amount > 0 && amount <= balance, balance > 0 ? 'exceeds_balance' : 'invoice_already_paid', 409)
    insist(amount <= left, stays ? 'held_money_kept_apart' : 'exceeds_payment', 409)
    insist(!kept || approver || now - on(source, target.id) + amount <= Math.max(now, payment.amount_cents - kept), 'held_money_kept_apart', 409)
    left -= amount
    return { bill: target.id, number: target.number, customer: target.customer_id, customerName: target.name, amount, stillOwed: balance - amount }
  })
  const same = (rows: [string, number][]) => JSON.stringify(rows.sort())
  const already = newOwner.id === payment.customer_id && same(source.map(place => [place.invoice_id, place.amount_cents])) === same(to.map(pay => [pay.bill, pay.amount]))
  return { payment, reference: payment.reference, currency: payment.currency, from: source.map(place => ({ allocation: place.id, bill: place.invoice_id, number: place.number, amount: place.amount_cents, at: place.allocated_at })),
    to, owner: { id: payment.customer_id, name: payment.customer_name }, newOwner: { id: newOwner.id, name: newOwner.name }, left: left + stays, apart, already }
}

export async function movePayment(env: Bindings, actor: Actor, plan: MovePlan, reason: string, requestedFor: string) {
  requireCapability(actor, 'receivables')
  // The same move asked for again, after a lost answer, changes nothing.
  if (plan.already) return
  const { payment, from, to, owner, newOwner } = plan, by = actorLabel(actor), at = clockInstant(env), transfer = owner.id !== newOwner.id
  const move = (allocation: string | null, bill: string | null, amount: number, since: number | null) => stmt(env, 'INSERT INTO nc_payment_moves(id,payment_id,allocation_id,invoice_id,customer_id,new_customer_id,amount_cents,allocated_at,moved_by,moved_at) VALUES(?,?,?,?,?,?,?,?,?,?)', newId(), payment.id, allocation, bill, owner.id, newOwner.id, amount, since, by, at)
  const statements = [
    guard(env, 'payment_changed', '(SELECT customer_id FROM nc_payments WHERE id=?)=?', payment.id, owner.id),
    // A send noted since the move was checked may already carry this payment.
    guard(env, 'payment_in_company_books', `NOT ${paymentSent(2)}`, payment.id),
    ...from.flatMap(place => [
      guard(env, 'payment_changed', 'EXISTS(SELECT 1 FROM nc_allocations WHERE id=? AND payment_id=?)', place.allocation, payment.id),
      move(place.allocation, place.bill, place.amount, place.at), stmt(env, 'DELETE FROM nc_allocations WHERE id=?', place.allocation),
    ]),
    ...(transfer && !from.length ? [move(null, null, payment.amount_cents, null)] : []),
    ...(transfer ? [guard(env, 'payment_changed', 'NOT EXISTS(SELECT 1 FROM nc_payments WHERE customer_id=? AND reference=?)', newOwner.id, payment.reference), stmt(env, 'UPDATE nc_payments SET customer_id=? WHERE id=?', newOwner.id, payment.id)] : []),
  ]
  const detail = { payment: payment.id, reference: payment.reference, fromCustomer: owner.id, toCustomer: newOwner.id, to: to.map(pay => ({ invoice: pay.number, amount: pay.amount })), reason, requestedFor }
  const audits: Audit[] = from.length ? from.map(place => ({ actor: by, action: 'payment.move', subject: payment.id, detail: { ...detail, invoice: place.number, amount: place.amount } })) : [{ actor: by, action: 'payment.move', subject: payment.id, detail }]
  statements.unshift(...await Promise.all(to.map(pay => chargeAnswered(env, pay.bill))))
  if (!plan.apart) statements.unshift(...to.map(pay => notKeptApart(env, pay.bill, payment.id)))
  for (const pay of to) {
    const id = newId()
    statements.push(...allocationFactStatements(env, actor, payment.id, { id: pay.bill }, pay.amount, id))
    audits.push({ actor: by, action: 'payment.allocate', subject: id, detail: { payment: payment.reference, invoice: pay.number, amount: pay.amount } })
  }
  await commit(env, statements, audits)
}

/** Every place a payment has left, newest last. */
export const paymentMoves = (env: Bindings, where: 'payment_id' | 'invoice_id' | 'customer_id', id: string) => all(env, `SELECT m.payment_id AS payment,p.reference,m.amount_cents,m.moved_at,m.moved_by,i.number AS from_invoice,
    old.name AS from_customer,new.name AS to_customer,m.customer_id<>m.new_customer_id AS changed_customer,
    (SELECT group_concat(n.number,', ') FROM nc_allocations a JOIN nc_invoices n ON n.id=a.invoice_id WHERE a.payment_id=m.payment_id) AS now_on
  FROM nc_payment_moves m JOIN nc_payments p ON p.id=m.payment_id JOIN nc_customers old ON old.id=m.customer_id JOIN nc_customers new ON new.id=m.new_customer_id
  LEFT JOIN nc_invoices i ON i.id=m.invoice_id WHERE ${where === 'customer_id' ? '?1 IN (m.customer_id,m.new_customer_id)' : `m.${where}=?1`} ORDER BY m.moved_at,m.id`, id)

/** The native door: one payment to one bill. */
export async function movePaymentCommand(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'receivables')
  const amount = input.text('amount', { max: 20, optional: true }), reason = input.text('reason', { max: 200 })
  const plan = await planMove(env, actor, { payment: input.text('payment', { max: 100 }), from: input.text('from', { max: 100, optional: true }) || undefined, to: [{ number: input.text('invoice', { max: 100 }), ...(amount ? { amount: cents(amount) } : {}) }], reason })
  await movePayment(env, actor, plan, reason, actor.id)
  return { id: plan.to[0].bill, payment: plan.payment.id, moved: !plan.already }
}
