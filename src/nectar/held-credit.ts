// Money a customer already has with the company while a bill of theirs is open.
// Nothing here spends it: a person uses it on the bill, or says that it is not
// for this bill. Until then Nectar does not ask the customer to pay the bill.
import type { Bindings } from '../auth.server'
import { actorLabel, requireMember, type Actor } from './actor'
import { GOODWILL_LEFT_SQL, HELD_CREDIT_SQL, keptApartId, MONEY_HELD_SQL, PAYMENT_LEFT_SQL } from './balance-sql'
import { requireBusiness } from './business'
import { cadenceSourceGuard, cadenceSourceSequence } from './cadence-policy'
import { clockInstant } from './clock'
import { all, commit, fingerprint, guard, insist, one, stmt, type Row } from './core'
import { creditPolicy } from './credit-policy'
import { today } from './dates'
import { namedMoney } from './decimal'
import type { Input } from './input'
import { issuedInvoice } from './receivables'
import { standingOpen, standingSignups } from './standing-authority'

export const heldCreditCents = async (env: Bindings, customer: string, currency: string): Promise<number> =>
  (await one(env, `SELECT ${HELD_CREDIT_SQL} AS cents FROM (SELECT ? AS customer_id,? AS currency) i`, customer, currency))!.cents

/** Whether money is held that a person has not decided about for this open bill. */
export const moneyHeld = async (env: Bindings, invoice: string) => !!await one(env, `SELECT 1 FROM nc_invoices i WHERE i.id=? AND ${MONEY_HELD_SQL}`, invoice)
/** In the batch of a charge that has not been asked for yet: money that arrives first stops it. */
export const moneyHeldGuard = (env: Bindings, invoice: string) =>
  guard(env, 'invoice_money_held', `NOT EXISTS(SELECT 1 FROM nc_invoices i WHERE i.id=? AND ${MONEY_HELD_SQL})`, invoice)

/** Issued bills that nothing asks for until a person decides about the money held. Customers with none are left out first. */
export const billsWaitingOnMoney = (env: Bindings) => all<{ id: string; number: string }>(env, `SELECT i.id,i.number FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id AND c.erased_at IS NULL
  WHERE i.status='issued' AND i.customer_id IN (SELECT p.customer_id FROM nc_payments p LEFT JOIN (SELECT payment_id,SUM(amount_cents) AS used FROM nc_allocations GROUP BY payment_id) a ON a.payment_id=p.id WHERE p.amount_cents>COALESCE(a.used,0)
    UNION SELECT customer_id FROM nc_balance_entries WHERE kind='goodwill') AND ${MONEY_HELD_SQL} ORDER BY i.issue_date,i.number`)

/** Each held payment and goodwill credit, and who kept it apart from this bill. `basis` names exactly what was read. */
export async function heldMoney(env: Bindings, invoice: Row) {
  const sources = await all(env, `SELECT s.*,d.done_by AS kept_apart_by,d.done_at AS kept_apart_at FROM (
      SELECT p.id,CASE WHEN EXISTS(SELECT 1 FROM nc_remittances r WHERE r.payment_id=p.id) THEN 'remittance' ELSE 'payment' END AS kind,p.received_on,p.reference,${PAYMENT_LEFT_SQL} AS cents FROM nc_payments p WHERE p.customer_id=?1 AND p.currency=?2
      UNION ALL SELECT g.id,'goodwill',NULL,NULL,${GOODWILL_LEFT_SQL} FROM nc_balance_entries g WHERE g.kind='goodwill' AND g.customer_id=?1 AND g.currency=?2) s
    LEFT JOIN nc_tasks d ON d.id=${keptApartId('?3', 's.id', 's.cents')} WHERE s.cents>0 ORDER BY s.received_on,s.id`, invoice.customer_id, invoice.currency, invoice.id)
  if (!sources.length) return null
  const undecided = sources.some(row => !row.kept_apart_by)
  // A second deposit must not cause a previously separated one to be used first.
  // When all are separate, the approver can explicitly change that decision.
  const usableCents = sources.reduce((sum, row) => sum + (row.kind === 'remittance' || undecided && row.kept_apart_by ? 0 : row.cents), 0)
  return { undecided, usableCents, cents: sources.reduce((sum, row) => sum + row.cents, 0),
    basis: await fingerprint([invoice.id, invoice.balance_cents, sources.map(row => [row.id, row.kind, row.cents, row.kept_apart_by])]), sources }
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
    invoice.id, row.id, row.cents, invoice.customer_id, `${namedMoney(row.cents, invoice.currency)} held: is it for ${invoice.number}?`, day, by, at))],
  { actor: by, action: 'balance.keep_apart', subject: invoice.id, detail: { invoice: invoice.number, sources: open.map(row => ({ [row.kind]: row.id, amount: row.cents })) } })
  return result
}

/** `issued` is false for a bill still to go out, which an automatic policy pays from the credit at issue. */
export async function heldCreditNote(env: Bindings, customer: string, currency: string, invoice?: string): Promise<string | null> {
  const cents = await heldCreditCents(env, customer, currency)
  if (!(cents > 0)) return null
  const held = `The company holds ${namedMoney(cents, currency)} of credit for this customer, from money received and not used on a bill or from goodwill.`
  if (!invoice && (await creditPolicy(env)).balance_application === 'automatic') return `${held} The owner’s policy uses it on this bill when it is issued.`
  const waits = await one(env, `SELECT 1 FROM ${standingSignups} WHERE n.customer_id=? AND ${standingOpen}`, customer) ? ' The automatic card charges this customer authorized wait while the credit is unused.' : ''
  if (invoice && !await moneyHeld(env, invoice)) return `${held}${waits} A person kept it apart from this bill, which is asked for in full.`
  return `${held}${waits} Nectar does not use it on this bill by itself, and ${invoice ? 'asks for no payment of the bill' : 'once the bill is issued it asks for no payment'} until a person decides: no bill email, reminder, pay page or charge. A person with approval uses it with “Use this credit” on the ${invoice ? '' : 'issued '}bill, or balance.apply with the invoice’s ID. If it is not for this bill, they press “Ask for this bill in full”, or send balance.keep_apart. Ask the company which; an agent does not decide that.`
}
