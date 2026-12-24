// Money that may already pay an open bill: what the customer, or whoever pays its
// bills, has with the company, and transfers that are not recorded as received yet.
// Nothing here spends it: a person puts it on the bill, or says that it is not
// for this bill. Until then Nectar asks nobody to pay the bill.
import type { Bindings } from '../auth.server'
import { actorLabel, canRead, requireMember, type Actor } from './actor'
import { BALANCE_SQL, billMoneySql, HELD_CREDIT_SQL, keptApartId, MONEY_HELD_SQL, PENDING_KINDS } from './balance-sql'
import { requireBusiness } from './business'
import { cadenceSourceGuard, cadenceSourceSequence } from './cadence-policy'
import { clockInstant } from './clock'
import { all, commit, fingerprint, guard, insist, one, stmt, type Row } from './core'
import { creditPolicy } from './credit-policy'
import { today } from './dates'
import { namedMoney } from './decimal'
import type { Input } from './input'
import { MOVABLE_SQL } from './payment-moves'
import { issuedInvoice } from './receivables'
import { standingOpen, standingSignups } from './standing-authority'

export const heldCreditCents = async (env: Bindings, customer: string, currency: string): Promise<number> =>
  (await one(env, `SELECT ${HELD_CREDIT_SQL} AS cents FROM (SELECT ? AS customer_id,? AS currency) i`, customer, currency))!.cents

/** Whether money is held that a person has not decided about for this open bill. */
export const moneyHeld = async (env: Bindings, invoice: string) => !!await one(env, `SELECT 1 FROM nc_invoices i WHERE i.id=? AND ${MONEY_HELD_SQL}`, invoice)
/** In the batch of a charge that has not been asked for yet: money that arrives first stops it. */
export const moneyHeldGuard = (env: Bindings, invoice: string) =>
  guard(env, 'invoice_money_held', `NOT EXISTS(SELECT 1 FROM nc_invoices i WHERE i.id=? AND ${MONEY_HELD_SQL})`, invoice)

/** Issued bills that nothing asks for until a person decides about the money that waits. Bills that no such money can reach are left out first. */
export const billsWaitingOnMoney = (env: Bindings) => all<{ id: string; number: string }>(env, `WITH holders(id) AS (
    SELECT p.customer_id FROM nc_payments p LEFT JOIN (SELECT payment_id,SUM(amount_cents) AS used FROM nc_allocations GROUP BY payment_id) a ON a.payment_id=p.id WHERE p.amount_cents>COALESCE(a.used,0)
    UNION SELECT customer_id FROM nc_balance_entries WHERE kind='goodwill'
    UNION SELECT customer_id FROM nc_remittances WHERE payment_id IS NULL AND status='staged' AND customer_id IS NOT NULL
    UNION SELECT customer_id FROM nc_processor_cash_unmatched WHERE amount_cents>0),
  reached(id) AS (SELECT id FROM nc_invoices WHERE customer_id IN (SELECT id FROM holders)
    UNION SELECT invoice_id FROM nc_invoice_payers WHERE payer_id IN (SELECT id FROM holders)
    UNION SELECT invoice_id FROM nc_hierarchy_sources WHERE customer_id IN (SELECT id FROM holders)
    UNION SELECT invoice_id FROM nc_processor_cash_applications WHERE status='uncertain'
    UNION SELECT n.id FROM nc_remittances r,json_each(r.source_json,'$.lines') l JOIN nc_invoices n ON n.number=json_extract(l.value,'$.invoiceReference') WHERE r.payment_id IS NULL AND r.status='staged' AND r.customer_id IS NULL)
  SELECT i.id,i.number FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id AND c.erased_at IS NULL
  WHERE i.status='issued' AND i.id IN (SELECT id FROM reached) AND ${MONEY_HELD_SQL} ORDER BY i.issue_date,i.number`)

/** Each source of money that may pay this bill, whose it is, and who kept it apart from the bill. `basis` names exactly what was
 * read. Only `usableCents` can be used on the bill as it stands; `pendingCents` is not recorded as received. */
export async function heldMoney(env: Bindings, invoice: Row) {
  const sources = await all(env, `SELECT s.*,c.name AS customer_name,d.done_by AS kept_apart_by,d.done_at AS kept_apart_at,
      CASE WHEN s.customer_id=?2 THEN 'customer' WHEN s.customer_id IS NULL THEN 'unknown' WHEN EXISTS(SELECT 1 FROM nc_hierarchy_sources WHERE invoice_id=?1 AND customer_id=s.customer_id) THEN 'branch' ELSE 'payer' END AS whose,
      s.kind='payment' AND EXISTS(SELECT 1 FROM nc_payments p WHERE p.id=s.id AND ${MOVABLE_SQL}) AND NOT EXISTS(SELECT 1 FROM nc_allocations WHERE payment_id=s.id) AS movable
    FROM (${billMoneySql('?1', '?2', '?3', '(SELECT number FROM nc_invoices WHERE id=?1)')}) s LEFT JOIN nc_customers c ON c.id=s.customer_id
    LEFT JOIN nc_tasks d ON d.id=${keptApartId('?1', 's.id', 's.cents')} WHERE s.cents>0 ORDER BY s.received_on,s.id`, invoice.id, invoice.customer_id, invoice.currency)
  if (!sources.length) return null
  const undecided = sources.some(row => !row.kept_apart_by), sum = (rows: Row[]) => rows.reduce((total, row) => total + row.cents, 0)
  // A second deposit must not cause a previously separated one to be used first.
  // When all are separate, the approver can explicitly change that decision.
  const usableCents = sum(sources.filter(row => row.whose === 'customer' && ['payment', 'goodwill'].includes(row.kind) && !(undecided && row.kept_apart_by)))
  return { undecided, usableCents, pendingCents: sum(sources.filter(row => PENDING_KINDS.includes(row.kind))), cents: sum(sources),
    basis: await fingerprint([invoice.id, invoice.balance_cents, sources.map(row => [row.id, row.kind, row.cents, row.kept_apart_by])]),
    sources: sources.map((row): Row => ({ ...row, movable: !!row.movable })) }
}

/** The same for a page or an API read. Someone who may not read customers sees that others' money waits, and not whose it is. */
export async function readHeldMoney(env: Bindings, actor: Actor, invoice: Row) {
  const held = canRead(actor, 'payments') ? await heldMoney(env, invoice) : null
  if (!held || canRead(actor, 'customers')) return held
  return { ...held, sources: held.sources.map((row): Row => row.whose === 'customer' ? row : { ...row, customer_id: null, customer_name: null, reference: null }) }
}

/** A person with approval says that the held money is not for this bill, so the bill is asked for in full. Nothing is moved. */
export async function keepMoneyApart(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  input.only(['invoice', 'held', 'returnTo'])
  const seq = await cadenceSourceSequence(env), invoice = await issuedInvoice(env, input.text('invoice', { max: 100 }))
  insist(invoice.balance_cents > 0, 'invoice_already_settled', 409)
  const held = await heldMoney(env, invoice)
  insist(held, 'no_balance_available', 409)
  const basis = input.text('held', { max: 100 })
  const open = held.sources.filter(row => !row.kept_apart_by), by = actorLabel(actor), at = clockInstant(env)
  const result = { id: invoice.id as string, currency: invoice.currency as string, keptApartCents: held.cents }
  if (!open.length) return result
  insist(basis === held.basis, 'held_money_changed', 409)
  const day = today((await requireBusiness(env)).timezone, at)
  await commit(env, [cadenceSourceGuard(env, seq), ...open.map(row => stmt(env, `INSERT INTO nc_tasks(id,customer_id,invoice_id,title,due_date,status,created_by,created_at,done_by,done_at,outcome)
    VALUES(${keptApartId('?1', '?2', '?3')},?4,?1,?5,?6,'done',?7,?8,?7,?8,'Not for this bill. The bill is asked for in full.')`,
    invoice.id, row.id, row.cents, invoice.customer_id, `${namedMoney(row.cents, invoice.currency)} ${PENDING_KINDS.includes(row.kind) ? 'waiting, not recorded as received' : 'held'}: is it for ${invoice.number}?`, day, by, at))],
  { actor: by, action: 'balance.keep_apart', subject: invoice.id, detail: { invoice: invoice.number, sources: open.map(row => ({ [row.kind]: row.id, amount: row.cents })) } })
  return result
}

/** What an agent or an approver should know before asking for a bill: credit of the customer's own, then other money that may already
 * pay it. A bill still to go out has no `invoice`, or a draft; an automatic policy pays it from the customer's own credit at issue. */
export async function heldCreditNote(env: Bindings, customer: string, currency: string, invoice?: string): Promise<string | null> {
  const bill = invoice ? await one(env, `SELECT i.id,i.customer_id,i.currency,i.status,${BALANCE_SQL} AS balance_cents FROM nc_invoices i WHERE i.id=?`, invoice) : null, issued = bill?.status === 'issued'
  const cents = await heldCreditCents(env, customer, currency), money = await heldMoney(env, bill ?? { id: null, customer_id: customer, currency, balance_cents: 0 })
  const others = (money?.sources ?? []).filter(row => row.whose !== 'customer' || !['payment', 'goodwill'].includes(row.kind))
  if (!(cents > 0) && !others.length) return null
  const say: string[] = [], pending = others.filter(row => row.whose === 'customer' && PENDING_KINDS.includes(row.kind))
  if (cents > 0) say.push(`The company holds ${namedMoney(cents, currency)} of credit for this customer, from money received and not used on a bill or from goodwill.`)
  if (pending.length) say.push(`A transfer of ${namedMoney(pending.reduce((sum, row) => sum + row.cents, 0), currency)} may be for it too, but it is not recorded as received. Do not call it paid.`)
  if (others.length > pending.length) say.push(`${say.length ? 'Other money' : 'Money'} may already be there for this bill: from the customer that pays it, from a branch it covers, or in a remittance to review.`)
  // The policy at issue reaches the customer's own credit alone.
  const automatic = !issued && cents > 0 && (await creditPolicy(env)).balance_application === 'automatic'
  if (automatic) say.push('The owner’s policy uses the credit on this bill when it is issued, a deposit included. Tell the company before a yes. To keep a deposit unused, the owner first lets a person apply each credit, under Credit balance on the customer. Once the bill is issued, a person with approval presses “Ask for this bill in full” on it.')
  if (automatic && !others.length) return say.join(' ')
  if (cents > 0 && await one(env, `SELECT 1 FROM ${standingSignups} WHERE n.customer_id=? AND ${standingOpen}`, customer)) say.push('The automatic card charges this customer authorized wait while the credit is unused.')
  if (issued && !money?.undecided) return [...say, 'A person kept it apart from this bill, which is asked for in full.'].join(' ')
  say.push(`Nectar does not use ${automatic ? 'the rest' : 'it'} on this bill by itself, and ${issued ? 'asks for no payment of the bill' : 'once the bill is issued it asks for no payment'} until a person decides: no bill email, reminder, pay page or charge.`)
  if (cents > 0 && !automatic) say.push(`A person with approval uses it with “Use this credit” on the ${issued ? '' : 'issued '}bill, or balance.apply with the invoice’s ID and heldMoney.basis as held.`)
  if (others.length) say.push(`The company finds each amount under “Credit held” on the ${issued ? '' : 'issued '}bill.`)
  say.push('If it is not for this bill, a person with approval presses “Ask for this bill in full”, or sends balance.keep_apart. Ask the company which; an agent does not decide that.')
  return say.join(' ')
}
