// INV-006: the customer credit balance. Cash overpayments (a payment's
// unallocated amount), goodwill grants and carried correction credits sit on a
// balance that applies to invoices (goodwill first, then the oldest cash) and
// whose cash part can be returned. Grants and returns follow the owner's GOV-002
// limit: above it a different authorized person executes the saved request.
// Nectar sends no money: a return records the outbound transfer the business made.
import type { Bindings } from '../auth.server'
import { actorLabel, requireMember, requireRead, type Actor } from './actor'
import { BALANCE_SQL } from './balance-sql'
import { cadenceSourceGuard, cadenceSourceSequence } from './cadence-policy'
import { heldMoney } from './held-credit'
import { keptApart, keptApartFrom } from './kept-apart'
import { chargeAnswered } from './invoice-voids'
import { requireBusiness } from './business'
import { clockInstant } from './clock'
import { all, commit, fingerprint, guard, insist, NectarError, newId, one, stmt, type Row } from './core'
import { aboveTwoPersonLimit, creditPolicy, dayAbove } from './credit-policy'
import { cents } from './decimal'
import { requireDate, today } from './dates'
import { Input } from './input'
import { requireFreshFactor } from './mfa'
import { countsAt, RETURNED_ON_BILL, startOf, statedDay } from './money-back'
import { UNALLOCATED_SQL, issuedInvoice } from './receivables'
import { carriedUsageCredits } from './usage-correction-records'
import { CREDIT_KIND } from './assurance-credits'
import { PAID_KIND } from './assurance-paid-access'
import { assuranceExecution } from './assurance'

export const GRANT_REMAINING_SQL = `g.amount_cents - COALESCE((SELECT SUM(a.amount_cents) FROM nc_balance_entries a WHERE a.grant_id=g.id),0)`

export async function balanceSources(env: Bindings, customerId: string, currency?: string) {
  const payments = (await all(env, `SELECT p.id,p.reference,p.received_on,p.amount_cents,(SELECT r.id FROM nc_remittances r WHERE r.payment_id=p.id) AS remittance_id,${UNALLOCATED_SQL} AS unallocated FROM nc_payments p WHERE p.customer_id=? AND (?2 IS NULL OR p.currency=?2) ORDER BY p.received_on,p.id`, customerId, currency ?? null)).filter(row => row.unallocated > 0)
  const grants = (await all(env, `SELECT g.*,${GRANT_REMAINING_SQL} AS remaining FROM nc_balance_entries g WHERE g.kind='goodwill' AND g.customer_id=? AND (?2 IS NULL OR g.currency=?2) ORDER BY g.created_at,g.id`, customerId, currency ?? null)).filter(row => row.remaining > 0)
  const carried = await carriedUsageCredits(env, customerId)
  const cashCents = payments.reduce((n, row) => n + row.unallocated, 0), goodwillCents = grants.reduce((n, row) => n + row.remaining, 0), carriedCents = carried.reduce((n, row) => n + row.availableCents, 0)
  const queuedCashCents = payments.filter(row => row.remittance_id).reduce((sum,row) => sum + row.unallocated,0)
  return { payments, grants, carried, cashCents, queuedCashCents, goodwillCents, carriedCents, totalCents: cashCents + goodwillCents + carriedCents }
}

/** Goodwill applies first, then the oldest cash, never more than the invoice owes. */
export function applicationPlan(sources: Awaited<ReturnType<typeof balanceSources>>, owedCents: number) {
  let left = Math.max(0, owedCents)
  const take = (rows: Row[], field: string) => rows.flatMap(row => { const amount = Math.min(left, row[field]); left -= amount; return amount ? [{ id: row.id as string, amount }] : [] })
  return { grants: take(sources.grants, 'remaining'), payments: take(sources.payments.filter(row => !row.remittance_id), 'unallocated') }
}

export function applicationStatements(env: Bindings, plan: ReturnType<typeof applicationPlan>, invoice: { id: string; customer_id: string; currency: string }, by: string, at: number) {
  return [
    ...plan.grants.map(grant => stmt(env, "INSERT INTO nc_balance_entries(id,customer_id,kind,amount_cents,grant_id,invoice_id,mode,created_by,created_at,currency) VALUES(?,?,'application',?,?,?,'goodwill',?,?,?)", newId(), invoice.customer_id, grant.amount, grant.id, invoice.id, by, at, invoice.currency)),
    ...plan.payments.flatMap(payment => { const allocation = newId(); return [
      guard(env, 'exceeds_payment', `(SELECT ${UNALLOCATED_SQL} FROM nc_payments p WHERE p.id=?)>=?`, payment.id, payment.amount),
      stmt(env, 'INSERT INTO nc_allocations(id,payment_id,invoice_id,amount_cents,allocated_by,allocated_at) VALUES(?,?,?,?,?,?)', allocation, payment.id, invoice.id, payment.amount, by, at),
      stmt(env, "INSERT INTO nc_balance_entries(id,customer_id,kind,amount_cents,payment_id,invoice_id,mode,created_by,created_at,currency) VALUES(?,?,'application',?,?,?,'cash',?,?,?)", newId(), invoice.customer_id, payment.amount, payment.id, invoice.id, by, at, invoice.currency)] }),
  ]
}

const automatic = async (env: Bindings) => (await creditPolicy(env)).balance_application === 'automatic'
/** Applied automatically when an invoice issues, if the owner's policy is automatic. `automaticCredit` shows the same plan first. */
async function automaticPlan(env: Bindings, invoice: Row, paidFirstCents: number) {
  const sources = await balanceSources(env, invoice.customer_id, invoice.currency)
  return { sources, plan: applicationPlan(sources, invoice.total_cents - paidFirstCents) }
}
export async function issueApplicationStatements(env: Bindings, invoice: Row, carriedCents: number) {
  if (!await automatic(env)) return []
  const { plan } = await automaticPlan(env, invoice, carriedCents)
  return applicationStatements(env, plan, invoice as { id: string; customer_id: string; currency: string }, 'balance:automatic', clockInstant(env))
}

/** A division whose head office is billed never issues its own draft, so nothing of its own is used on one. */
const CONSOLIDATED_SQL = "EXISTS(SELECT 1 FROM nc_customer_hierarchies WHERE customer_id=i.customer_id AND billing_mode='consolidated')"

/** What the automatic policy will take off this unissued bill, deposits included. Null when it takes nothing. */
export async function automaticCredit(env: Bindings, invoice: Row, paidFirstCents: number) {
  if (!await automatic(env) || await one(env, `SELECT 1 FROM nc_invoices i WHERE i.id=? AND ${CONSOLIDATED_SQL}`, invoice.id)) return null
  const { sources, plan } = await automaticPlan(env, invoice, paidFirstCents), apart = await keptApartFrom(env, [...sources.grants, ...sources.payments].map(source => source.id))
  const used = [...plan.grants, ...plan.payments], usedCents = used.reduce((sum, row) => sum + row.amount, 0)
  if (!usedCents) return null
  const row = (kind: 'goodwill' | 'payment', source: Row, heldCents: number) => ({ id: source.id as string, kind, reference: (source.reference ?? null) as string | null, receivedOn: (source.received_on ?? null) as string | null,
    heldCents, usedCents: used.find(taken => taken.id === source.id)?.amount ?? 0, keptApartFrom: apart.get(source.id) ?? [] })
  return { usedCents, leftDueCents: invoice.total_cents - paidFirstCents - usedCents,
    sources: [...sources.grants.map(grant => row('goodwill', grant, grant.remaining)), ...sources.payments.filter(payment => !payment.remittance_id).map(payment => row('payment', payment, payment.unallocated))] }
}

/** The customers of these unissued bills whose held money the automatic policy will use, for a person who issues many at once. */
export async function automaticCreditCustomers(env: Bindings, bills: { customer_id: string; currency: string }[]) {
  if (!bills.length || !await automatic(env)) return []
  // A run can hold thousands of customers, so what each payment has left is summed once and not bill by bill.
  return await all<{ customer: string; name: string; currency: string; heldCents: number }>(env, `WITH i AS (SELECT DISTINCT json_extract(value,'$[0]') AS customer_id,json_extract(value,'$[1]') AS currency FROM json_each(?)),
      used AS (SELECT payment_id,SUM(amount_cents) AS cents FROM nc_allocations GROUP BY payment_id),
      held AS (SELECT p.customer_id,p.currency,p.amount_cents-COALESCE(used.cents,0)-COALESCE((SELECT SUM(amount_cents) FROM nc_balance_entries WHERE kind='return' AND payment_id=p.id),0) AS cents
          FROM nc_payments p LEFT JOIN used ON used.payment_id=p.id WHERE p.customer_id IN (SELECT customer_id FROM i) AND NOT EXISTS(SELECT 1 FROM nc_remittances WHERE payment_id=p.id)
        UNION ALL SELECT g.customer_id,g.currency,${GRANT_REMAINING_SQL} FROM nc_balance_entries g WHERE g.kind='goodwill' AND g.customer_id IN (SELECT customer_id FROM i))
    SELECT c.id AS customer,c.name,i.currency,SUM(held.cents) AS heldCents FROM i JOIN nc_customers c ON c.id=i.customer_id JOIN held ON held.customer_id=i.customer_id AND held.currency=i.currency AND held.cents>0
    WHERE NOT ${CONSOLIDATED_SQL} GROUP BY c.id,i.currency ORDER BY c.name,c.id,i.currency`, JSON.stringify(bills.map(bill => [bill.customer_id, bill.currency])))
}

/** The manual door: apply the available balance to one issued invoice. A caller that sends no reviewed `held` has read no
 * decision, so it never reaches money a person kept apart from this bill, also when a part of it has been returned since. */
export async function applyBalance(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  const seq = await cadenceSourceSequence(env)
  const invoice = await issuedInvoice(env, input.text('invoice', { max: 100 }))
  insist(invoice.balance_cents > 0, 'invoice_already_settled', 409)
  const answered = await chargeAnswered(env, invoice.id), held = await heldMoney(env, invoice), reviewed = input.has('held')
  if (reviewed) insist(input.text('held', { max: 100 }) === held?.basis, 'held_money_changed', 409)
  const sources = await balanceSources(env, invoice.customer_id, invoice.currency)
  const apart = reviewed ? new Set(held?.undecided ? held.sources.filter(row => row.kept_apart_by).map(row => row.id) : []) : await keptApart(env, invoice.id)
  const free = (rows: Row[]) => rows.filter(row => !apart.has(row.id)), some = (of: ReturnType<typeof applicationPlan>) => of.grants.length + of.payments.length > 0
  const plan = applicationPlan({ ...sources, grants: free(sources.grants), payments: free(sources.payments) }, invoice.balance_cents)
  insist(some(plan), !reviewed && some(applicationPlan(sources, invoice.balance_cents)) ? 'held_money_kept_apart' : 'no_balance_available', 409)
  const applied = [...plan.grants, ...plan.payments].reduce((n, row) => n + row.amount, 0)
  const linked = await assuranceExecution(env, actor, input, CREDIT_KIND, proof => proof.customer === invoice.customer_id && proof.invoices.some((i: Row) => i.invoice === invoice.id))
  await commit(env, [
    cadenceSourceGuard(env, seq), answered,
    guard(env, 'invoice_changed', `(SELECT ${BALANCE_SQL} FROM nc_invoices i WHERE i.id=?)=?`, invoice.id, invoice.balance_cents),
    ...(linked?.guards ?? []),
    ...applicationStatements(env, plan, invoice as { id: string; customer_id: string; currency: string }, actorLabel(actor), clockInstant(env)),
  ], { actor: actorLabel(actor), action: 'balance.apply', subject: invoice.id, detail: { invoice: invoice.number, applied, goodwill: plan.grants.length, cash: plan.payments.length, ...(linked ? { assuranceCase: linked.case } : {}) } })
  return { id: invoice.id, ...(invoice.currency === 'USD' ? {} : { currency: invoice.currency as string }), appliedCents: applied }
}

// ---- governed grants and returns -------------------------------------------------
type Kind = 'goodwill' | 'return'
const RETURN_RECORDED = `EXISTS(SELECT 1 FROM nc_balance_requests WHERE kind='return' AND status='executed' AND payment_id=? AND reference=?)`
const recordedReturn = (payment: Row, amount: number, reference: string) => [payment.id, reference, payment.customer_id, amount, reference]
/** The bank reference names one transfer. Only a recorded return counts, never the pending request being approved. */
const requireNewReturn = async (env: Bindings, payment: Row, amount: number, reference: string) =>
  insist(!await one(env, `SELECT 1 WHERE ${RETURN_RECORDED} OR ${RETURNED_ON_BILL}`, ...recordedReturn(payment, amount, reference)), 'return_reference_exists', 409)
/** The day the money left the bank, as a person states it. */
async function returnDay(env: Bindings, input: Input, payment: Row) {
  const day = requireDate(input.text('returned_on', { max: 10 }), 'returned_on')
  insist(day >= payment.received_on && day <= today((await requireBusiness(env)).timezone, clockInstant(env)), 'invalid_returned_on')
  return day
}

async function source(env: Bindings, actor: Actor, input: Input, kind: Kind) {
  requireMember(actor, 'approve')
  await requireFreshFactor(env, actor)
  const customer = await one(env, 'SELECT * FROM nc_customers WHERE id=?', input.text('customer', { max: 100 }))
  insist(customer && !customer.erased_at, 'customer_not_found', 404)
  const amount = cents(input.text('amount', { max: 20 }))
  insist(amount > 0, 'invalid_amount')
  const reason = input.text('reason', { max: 500 })
  let payment: Row | null = null, reference: string | null = null, available = 0, returnedOn: string | null = null
  insist(kind === 'return' || !input.has('returned_on'), 'invalid_returned_on')
  if (kind === 'return') {
    payment = await one(env, `SELECT p.*,${UNALLOCATED_SQL} AS unallocated FROM nc_payments p WHERE p.id=? AND p.customer_id=?`, input.text('payment', { max: 100 }), customer.id)
    insist(payment, 'payment_not_found', 404)
    reference = input.text('reference', { max: 120 })
    await requireNewReturn(env, payment, amount, reference)
    insist(amount <= payment.unallocated, 'exceeds_balance', 409)
    available = payment.unallocated
    if (input.has('returned_on')) returnedOn = await returnDay(env, input, payment)
  }
  const policy = await creditPolicy(env)
  const hash = await fingerprint({ kind, customer: customer.id, amount, reason, payment: payment?.id ?? null, reference, available, policyRevision: policy.revision, threshold: policy.two_person_above_cents, ...(customer.currency === 'USD' ? {} : { currency: customer.currency }), ...(returnedOn ? { returnedOn } : {}) })
  // Goodwill counts with what the same person gave this customer in 24 hours. A return hands back the customer's own money, so it is measured alone.
  const day = kind === 'goodwill' ? await dayAbove(env, actor, policy, customer.id, amount, customer.currency) : { above: aboveTwoPersonLimit(policy, amount, customer.currency), detail: undefined, alone: [] }
  // The day stands behind the hash, so whoever approves later records the day the first person gave.
  return { kind, customer, amount, reason, payment, reference, available, policy, returnedOn, basis: returnedOn ? `${hash} ${returnedOn}` : hash, day }
}
/** `statedDay` in SQL reads the same place. */
const savedDay = (request: Row): string | undefined => request.basis.split(' ')[1]
type Source = Awaited<ReturnType<typeof source>>
const activeMember = (env: Bindings, id: string) => guard(env, 'forbidden', "EXISTS(SELECT 1 FROM nc_members WHERE id=? AND status='active')", id)
const policyGuard = (env: Bindings, policy: Row) => guard(env, 'credit_policy_changed', 'COALESCE((SELECT revision FROM nc_credit_policy WHERE singleton=1),0)=?', policy.revision)
const cashGuard = (env: Bindings, s: Source) => s.payment ? [
  guard(env, 'return_reference_exists', `NOT (${RETURN_RECORDED} OR ${RETURNED_ON_BILL})`, ...recordedReturn(s.payment, s.amount, s.reference!)),
  guard(env, 'balance_stale', `(SELECT ${UNALLOCATED_SQL} FROM nc_payments p WHERE p.id=?)=?`, s.payment.id, s.available)] : []

/** The day this balance entry counts on. A return without a day left today. */
async function entryDay(env: Bindings, returnedOn: string | null, at: number) {
  if (!returnedOn) return { entryAt: at, guards: [] }
  const { timezone } = await requireBusiness(env), counts = await countsAt(env, startOf(returnedOn, at, timezone), at, timezone)
  return { entryAt: counts.at, guards: [counts.open] }
}

/** Two people can record the same transfer at one moment. The batch then takes one and refuses the other
 * without saying why, so look again and give the same answer as a moment later. */
async function commitReturn(env: Bindings, s: Source, work: () => Promise<unknown>, request?: string) {
  try { await work() } catch (error) {
    if (!(error instanceof NectarError) || error.code !== 'precondition_failed') throw error
    if (request) insist((await one(env, 'SELECT status FROM nc_balance_requests WHERE id=?', request))?.status === 'pending', 'balance_request_already_executed', 409)
    if (s.payment) await requireNewReturn(env, s.payment, s.amount, s.reference!)
    throw error
  }
}

function entryStatement(env: Bindings, s: Source, requestId: string, by: string, at: number) {
  return s.kind === 'goodwill'
    ? stmt(env, "INSERT INTO nc_balance_entries(id,customer_id,kind,amount_cents,request_id,created_by,created_at,currency) VALUES(?,?,'goodwill',?,?,?,?,?)", newId(), s.customer.id, s.amount, requestId, by, at, s.customer.currency)
    : stmt(env, "INSERT INTO nc_balance_entries(id,customer_id,kind,amount_cents,payment_id,request_id,created_by,created_at,currency) VALUES(?,?,'return',?,?,?,?,?,?)", newId(), s.customer.id, s.amount, s.payment!.id, requestId, by, at, s.customer.currency)
}
const audit = (actor: Actor, id: string, s: Source, mode: string, preparedBy: string, returnedOn = s.returnedOn) => ({ actor: actorLabel(actor), action: `balance.${s.kind}`, subject: id,
  detail: { customer: s.customer.id, amount: s.amount, currency: s.customer.currency, reason: s.reason, payment: s.payment?.reference ?? null, reference: s.reference, ...(returnedOn ? { returnedOn } : {}), approval: mode, preparedBy, approvedBy: actorLabel(actor) } })

async function direct(env: Bindings, actor: Actor, input: Input, kind: Kind) {
  requireMember(actor, 'approve')
  const s = await source(env, actor, input, kind)
  insist(!s.day.above, 'second_approver_required', 409, s.day.detail)
  // Only a single-person goodwill grant can name an assurance case: paid service that ended is credited back to the balance.
  insist(kind === 'goodwill' || !input.has('assurance_case'), 'assurance_fix_kind_unsupported', 409)
  const linked = kind === 'goodwill' ? await assuranceExecution(env, actor, input, PAID_KIND, proof => proof.customer === s.customer.id && s.amount <= proof.remainingCents) : null
  const id = newId(), at = clockInstant(env), by = actorLabel(actor), { entryAt, guards } = await entryDay(env, s.returnedOn, at)
  await commitReturn(env, s, () => commit(env, [policyGuard(env, s.policy), activeMember(env, actor.id), ...cashGuard(env, s), ...s.day.alone, ...guards, ...(linked?.guards ?? []),
    stmt(env, "INSERT INTO nc_balance_requests(id,kind,customer_id,amount_cents,reason,payment_id,reference,basis,policy_revision,available_cents,prepared_by_id,prepared_name,prepared_at,status,approved_by_id,approved_name,approved_at,approval_mode,currency) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'executed',?,?,?,'single-person',?)",
      id, kind, s.customer.id, s.amount, s.reason, s.payment?.id ?? null, s.reference, s.basis, s.policy.revision, s.available, actor.id, by, at, actor.id, by, at, s.customer.currency),
    entryStatement(env, s, id, by, entryAt)], linked ? { ...audit(actor, id, s, 'single-person', by), detail: { ...audit(actor, id, s, 'single-person', by).detail, assuranceCase: linked.case } } : audit(actor, id, s, 'single-person', by)))
  return { id: s.customer.id, request: id, currency: s.customer.currency, amountCents: s.amount }
}
export const grantGoodwill = (env: Bindings, actor: Actor, input: Input) => direct(env, actor, input, 'goodwill')
export const returnBalance = (env: Bindings, actor: Actor, input: Input) => direct(env, actor, input, 'return')

export async function prepareBalanceRequest(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  insist(!input.has('assurance_case'), 'assurance_fix_kind_unsupported', 409)
  const kind = input.text('kind', { max: 10 })
  insist(kind === 'goodwill' || kind === 'return', 'invalid_balance_kind')
  const s = await source(env, actor, input, kind)
  const id = newId()
  await commitReturn(env, s, () => commit(env, [policyGuard(env, s.policy), activeMember(env, actor.id), ...cashGuard(env, s),
    stmt(env, "INSERT INTO nc_balance_requests(id,kind,customer_id,amount_cents,reason,payment_id,reference,basis,policy_revision,available_cents,prepared_by_id,prepared_name,prepared_at,status,currency) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',?)",
      id, kind, s.customer.id, s.amount, s.reason, s.payment?.id ?? null, s.reference, s.basis, s.policy.revision, s.available, actor.id, actorLabel(actor), clockInstant(env), s.customer.currency)],
  { actor: actorLabel(actor), action: 'balance.prepare', subject: id, detail: { kind, customer: s.customer.id, amount: s.amount, currency: s.customer.currency, payment: s.payment?.reference ?? null, reference: s.reference, ...(s.returnedOn ? { returnedOn: s.returnedOn } : {}), basis: s.basis } }))
  return { id: s.customer.id, request: id, currency: s.customer.currency, amountCents: s.amount }
}

export async function approveBalanceRequest(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  const request = await one(env, 'SELECT * FROM nc_balance_requests WHERE id=?', input.text('request', { max: 100 }))
  insist(request, 'balance_request_not_found', 404)
  insist(request.status === 'pending', 'balance_request_already_executed', 409)
  const s = await sourceFromRequest(env, actor, request)
  insist(s.basis === request.basis, 'balance_request_stale', 409)
  const different = request.prepared_by_id !== actor.id
  insist(different || !s.day.above, 'second_approver_required', 409, s.day.detail)
  // The first person's day stands. Only a request saved without one takes it from whoever approves.
  const stated = s.kind === 'return' && input.has('returned_on') ? await returnDay(env, input, s.payment!) : null, returnedOn = s.returnedOn ?? stated
  insist(!stated || stated === returnedOn, 'returned_on_already_given', 409, { returnedOn })
  const mode = different ? 'two-person' : 'single-person', at = clockInstant(env), by = actorLabel(actor), { entryAt, guards } = await entryDay(env, returnedOn, at)
  await commitReturn(env, s, () => commit(env, [policyGuard(env, s.policy), activeMember(env, actor.id), ...cashGuard(env, s), ...guards,
    guard(env, 'balance_request_already_executed', "EXISTS(SELECT 1 FROM nc_balance_requests WHERE id=? AND status='pending')", request.id),
    ...(mode === 'two-person' ? [guard(env, 'second_approver_required', 'EXISTS(SELECT 1 FROM nc_balance_requests WHERE id=? AND prepared_by_id<>?)', request.id, actor.id)] : s.day.alone),
    stmt(env, "UPDATE nc_balance_requests SET status='executed',approved_by_id=?,approved_name=?,approved_at=?,approval_mode=? WHERE id=? AND status='pending'", actor.id, by, at, mode, request.id),
    entryStatement(env, s, request.id, by, entryAt)], audit(actor, request.id, s, mode, request.prepared_name, returnedOn)), request.id)
  return { id: request.customer_id, request: request.id }
}

async function sourceFromRequest(env: Bindings, actor: Actor, request: Row): Promise<Source> {
  const returnedOn = savedDay(request)
  return source(env, actor, Input.of({ customer: request.customer_id, amount: (request.amount_cents / 100).toFixed(2), reason: request.reason, ...(request.payment_id ? { payment: request.payment_id, reference: request.reference } : {}), ...(returnedOn ? { returned_on: returnedOn } : {}) }), request.kind)
}

/** The customer's balance with its own ledger, for the customer record and the JSON door. */
export async function balanceView(env: Bindings, actor: Actor, customerId: string) {
  requireRead(actor, 'invoices')
  requireRead(actor, 'payments')
  const sources = await balanceSources(env, customerId), currency = (await one(env, 'SELECT currency FROM nc_customers WHERE id=?', customerId))?.currency ?? 'USD'
  const requests = await all(env, 'SELECT * FROM nc_balance_requests WHERE customer_id=? ORDER BY prepared_at,id', customerId)
  const entries = await all(env, `SELECT e.*,i.number AS invoice_number,p.reference AS payment_reference,${statedDay('q')} AS returned_on FROM nc_balance_entries e LEFT JOIN nc_invoices i ON i.id=e.invoice_id LEFT JOIN nc_payments p ON p.id=e.payment_id LEFT JOIN nc_balance_requests q ON q.id=e.request_id WHERE e.customer_id=? ORDER BY e.created_at,e.id`, customerId)
  const receipts = await all(env, `SELECT p.id,p.reference,p.received_on,p.amount_cents,${UNALLOCATED_SQL} AS unallocated FROM nc_payments p WHERE p.customer_id=? AND (?2 IS NULL OR p.currency=?2) ORDER BY p.received_on,p.id`, customerId, currency ?? null)
  const allocations = await all(env, 'SELECT a.*,i.number AS invoice_number,p.reference FROM nc_allocations a JOIN nc_invoices i ON i.id=a.invoice_id JOIN nc_payments p ON p.id=a.payment_id WHERE p.customer_id=? ORDER BY a.allocated_at,a.id', customerId)
  const ledger = [
    ...receipts.map(p => ({ at: p.received_on, kind: 'receipt', amountCents: p.amount_cents, reference: p.reference, id: p.id })),
    ...allocations.map(a => ({ at: a.allocated_at, kind: 'allocation', amountCents: a.amount_cents, invoice: a.invoice_number, reference: a.reference, id: a.id })),
    ...entries.filter(e => !(e.kind === 'application' && e.mode === 'cash')).map(e => ({ at: e.created_at, kind: e.kind, amountCents: e.amount_cents, mode: e.mode, invoice: e.invoice_number, reference: e.payment_reference, ...(e.returned_on ? { returnedOn: e.returned_on as string } : {}), id: e.id })),
  ]
  const { payments: _p, grants: _g, carried: _c, ...totals } = sources
  return { customer: customerId, currency: currency as string, ...totals, payments: sources.payments.map(p => ({ id: p.id, reference: p.reference, unallocatedCents: p.unallocated })), grants: sources.grants.map(g => ({ id: g.id, remainingCents: g.remaining })), carriedCredits: sources.carried.map(c => ({ id: c.id, number: c.number, availableCents: c.availableCents })),
    requests: requests.map(r => ({ id: r.id, kind: r.kind, amountCents: r.amount_cents, reason: r.reason, status: r.status, preparedBy: r.prepared_name, approvedBy: r.approved_name, approval: r.approval_mode, payment: r.payment_id, reference: r.reference, ...(r.kind === 'return' ? { returnedOn: savedDay(r) ?? null } : {}), availableCents: r.available_cents })),
    entries: entries.map(e => ({ id: e.id, kind: e.kind, amountCents: e.amount_cents, mode: e.mode, invoice: e.invoice_id, payment: e.payment_id, grant: e.grant_id, request: e.request_id, createdBy: e.created_by })), ledger }
}
