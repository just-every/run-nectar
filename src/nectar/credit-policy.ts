// A threshold is checked inside every credit issue, including direct API calls.
import type { Bindings } from '../auth.server'
import { actorLabel, can, requireAny, requireMember, requireOwner, requireRead, type Actor } from './actor'
import { all, commit, fingerprint, guard, insist, newId, now, one, stmt, type Row } from './core'
import { BALANCE_SQL } from './balance-sql'
import { givenDetail, givenGuard, givenLastDay } from './credit-given'
import { cents } from './decimal'
import { preparePolicyChange } from './policy-changes'
import type { Input } from './input'
import { requireFreshFactor } from './mfa'

export async function creditPolicy(env: Bindings) {
  return await one(env, 'SELECT * FROM nc_credit_policy WHERE singleton=1') ?? { two_person_above_cents: null, support_limit_cents: 0, balance_application: 'manual', revision: 0 }
}

/** GOV-001: the most a support credit may be, zero until the owner sets one. */
export const supportLimitCents = (policy: Row) => Number(policy.support_limit_cents ?? 0)

/** The owner writes these limits in US dollars. Other money is never measured
 * against them: where a limit is set, a second person decides instead. */
export const aboveTwoPersonLimit = (policy: Row, amountCents: number, currency: string) =>
  policy.two_person_above_cents !== null && amountCents > (currency === 'USD' ? policy.two_person_above_cents : 0)

/** The two-person limit holds for a whole day: this piece counts together with what the same person, or the agent that
 * prepared it, gave this customer in the last 24 hours. `alone` guards the same sum in the batch of a one-person decision. */
export async function dayAbove(env: Bindings, actor: Actor, policy: Row, customer: string, amountCents: number, currency: string, agent = '') {
  if (policy.two_person_above_cents === null) return { above: false, detail: undefined, alone: [] }
  const given = await givenLastDay(env, actor, customer, currency, agent), limit = policy.two_person_above_cents
  return { above: aboveTwoPersonLimit(policy, given + amountCents, currency), detail: givenDetail(currency, given, amountCents, limit),
    alone: [givenGuard(env, 'second_approver_required', actor, customer, currency, amountCents, currency === 'USD' ? limit : 0, agent)] }
}

export async function configureCreditPolicy(env: Bindings, actor: Actor, input: Input) {
  requireOwner(actor)
  const text = input.text('two_person_above', { max: 20, optional: true })
  const limit = text ? cents(text, 'two_person_above') : null
  const current = await creditPolicy(env)
  const supportText = input.text('support_limit', { max: 20, optional: true })
  const support = supportText ? cents(supportText, 'support_limit') : supportText === '' ? 0 : supportLimitCents(current)
  // GOV-007: changing the support role's credit limit asks for a fresh factor.
  if (support !== supportLimitCents(current)) await requireFreshFactor(env, actor)
  const application = input.text('balance_application', { max: 10, optional: true }) || current.balance_application
  insist(application === 'manual' || application === 'automatic', 'invalid_balance_application')
  return await preparePolicyChange(env, actor, 'credit', { twoPersonAboveCents: limit, supportLimitCents: support, balanceApplication: application })
}

export const creditBasis = (invoice: Row, policy: Row) => fingerprint({ invoice: invoice.id, balanceCents: invoice.balance_cents, totalCents: invoice.total_cents, policyRevision: policy.revision, threshold: policy.two_person_above_cents })

/** A request made for a cancellation, a plan change or a correction is decided with it. Once that is no longer
 *  pending, the request can never be issued. `q` is the request. */
const DECIDED_WITH_SQL = [['nc_interval_cancel_requests', 'cancellation_id', 'nc_interval_cancellations'], ['nc_plan_change_credit_requests', 'change_id', 'nc_plan_changes'], ['nc_credit_correction_requests', 'proposal_id', 'nc_proposals']]
  .map(([binding, of, decisions]) => `EXISTS(SELECT 1 FROM ${binding} b JOIN ${decisions} d ON d.id=b.${of} WHERE b.request_id=q.id AND d.status<>'pending')`).join(' OR ')
/** Credit still asked for on one invoice. A request that needs a new one, because the balance or the policy
 *  changed since, can no longer be issued and holds nothing up. */
export const WAITING_CREDIT_SQL = `SELECT 1 FROM nc_credit_requests q JOIN nc_invoices i ON i.id=q.invoice_id WHERE q.invoice_id=? AND q.status='pending'
  AND q.policy_revision=COALESCE((SELECT revision FROM nc_credit_policy WHERE singleton=1),0) AND q.balance_cents=${BALANCE_SQL} AND NOT (${DECIDED_WITH_SQL})`

export async function creditRequests(env: Bindings, actor: Actor, invoice: string) {
  requireRead(actor, 'invoices')
  // One whose cancellation, plan change or correction a person rejected was rejected with it.
  return await all(env, `SELECT q.*,CASE WHEN q.status='pending' AND (${DECIDED_WITH_SQL}) THEN 'rejected' ELSE q.status END AS status FROM nc_credit_requests q WHERE invoice_id=? ORDER BY prepared_at DESC,id`, invoice)
}

/** Build preparation and its guards so proposal binding can share the same commit. */
export async function creditRequestStatements(env: Bindings, actor: Actor, input: Input, invoice: Row, purpose: 'credit' | 'invoice-void' = 'credit') {
  requireMember(actor, 'approve')
  const policy = await creditPolicy(env)
  const amount = cents(input.text('amount', { max: 20 }))
  insist(invoice.status === 'issued', 'invoice_not_issued', 409)
  insist(amount > 0 && amount <= invoice.balance_cents, 'exceeds_balance', 409)
  const reason = input.text('reason', { max: 500 })
  const id = newId(), basis = await creditBasis(invoice, policy)
  return { request: id, result: { id: invoice.id, request: id }, statements: [
    guard(env, 'credit_policy_changed', 'COALESCE((SELECT revision FROM nc_credit_policy WHERE singleton=1),0)=?', policy.revision),
    guard(env, 'credit_request_stale', `(SELECT ${BALANCE_SQL} FROM nc_invoices i WHERE i.id=? AND status='issued')=?`, invoice.id, invoice.balance_cents),
    stmt(env, 'INSERT INTO nc_credit_requests (id,invoice_id,amount_cents,reason,prepared_by,prepared_name,prepared_at,basis,policy_revision,balance_cents,purpose) VALUES (?,?,?,?,?,?,?,?,?,?,?)', id, invoice.id, amount, reason, actor.id, actorLabel(actor), now(), basis, policy.revision, invoice.balance_cents, purpose),
  ], audits: [{ actor: actorLabel(actor), action: 'credit.prepare', subject: id, detail: { invoice: invoice.id, amount, reason, basis, policyRevision: policy.revision } }] }
}

export async function prepareCreditRequest(env: Bindings, actor: Actor, input: Input, invoice: Row) {
  const prepared = await creditRequestStatements(env, actor, input, invoice)
  await commit(env, prepared.statements, prepared.audits)
  return prepared.result
}

/** Returns in-transaction guards and the saved request to close on issue. */
export async function authorizeCredit(env: Bindings, actor: Actor, input: Input, invoice: Row, amount: number, reason: string, proposalId?: string,cancellationId?:string,planChangeId?:string,purpose: 'credit' | 'invoice-void' = 'credit') {
  const policy = await creditPolicy(env)
  // GOV-001: a member without approval issues only bounded support credits,
  // never above the owner-set limit and never through a saved request.
  const bounded = !can(actor, 'approve'), support = supportLimitCents(policy)
  if (bounded) {
    requireAny(actor, ['credits.limited'])
    insist(!input.has('request') && !proposalId, 'forbidden', 403)
    insist(invoice.currency === 'USD', 'support_credit_currency_unsupported', 403)
    const given = support ? await givenLastDay(env, actor, invoice.customer_id, invoice.currency) : 0
    insist(given + amount <= support, 'exceeds_support_limit', 403, givenDetail(invoice.currency, given, amount, support))
  }
  // GOV-007: credits above the support limit ask for a fresh factor.
  if (invoice.currency !== 'USD' || amount > support) await requireFreshFactor(env, actor)
  const agent = proposalId ? (await one(env, "SELECT created_by FROM nc_proposals WHERE id=? AND created_by_kind='agent'", proposalId))?.created_by : ''
  // A void asks for the same total again on its replacement. It gives nothing, so its own amount alone is measured.
  const { above, detail, alone } = purpose === 'invoice-void' ? { above: aboveTwoPersonLimit(policy, amount, invoice.currency), detail: undefined, alone: [] }
    : await dayAbove(env, actor, policy, invoice.customer_id, amount, invoice.currency, agent)
  const request = input.has('request') ? await one(env, 'SELECT * FROM nc_credit_requests WHERE id=?', input.text('request', { max: 100 })) : null
  insist(!input.has('request') || request, 'credit_request_not_found', 404)
  insist(!above || request, 'second_approver_required', 409, detail)
  if (request) {
    insist(request.purpose === purpose, 'credit_request_purpose_mismatch', 409)
    const binding = await one(env, 'SELECT proposal_id FROM nc_credit_correction_requests WHERE request_id=?', request.id)
    insist(!binding || binding.proposal_id === proposalId, 'credit_request_proposal_bound', 409)
    const planChange=await one(env,'SELECT change_id FROM nc_plan_change_credit_requests WHERE request_id=?',request.id)
    insist(!planChange||planChange.change_id===planChangeId,'credit_request_plan_change_bound',409)
    const cancellation=await one(env,'SELECT cancellation_id FROM nc_interval_cancel_requests WHERE request_id=?',request.id)
    insist(!cancellation||cancellation.cancellation_id===cancellationId,'credit_request_cancellation_bound',409)
    insist(request.status === 'pending', 'credit_request_already_issued', 409)
    insist(request.invoice_id === invoice.id && request.amount_cents === amount && request.reason === reason, 'credit_request_changed', 409)
    insist(request.basis === await creditBasis(invoice, policy), 'credit_request_stale', 409)
    insist(!above || request.prepared_by !== actor.id, 'second_approver_required', 409, detail)
  }
  return { request, guards: [
    guard(env, 'credit_policy_changed', 'COALESCE((SELECT revision FROM nc_credit_policy WHERE singleton=1),0)=?', policy.revision),
    ...(bounded ? [guard(env, 'forbidden', "EXISTS(SELECT 1 FROM nc_members WHERE id=? AND status='active')", actor.id),
      givenGuard(env, 'exceeds_support_limit', actor, invoice.customer_id, invoice.currency, amount, support)] : []),
    ...(request && request.prepared_by !== actor.id ? [] : alone),
    ...(request ? [guard(env, 'credit_request_already_issued', "EXISTS(SELECT 1 FROM nc_credit_requests WHERE id=? AND status='pending' AND purpose=?)", request.id, purpose),
      guard(env, 'credit_request_proposal_bound', 'NOT EXISTS(SELECT 1 FROM nc_credit_correction_requests WHERE request_id=? AND proposal_id<>?)', request.id, proposalId ?? ''),
      guard(env,'credit_request_plan_change_bound','NOT EXISTS(SELECT 1 FROM nc_plan_change_credit_requests WHERE request_id=? AND change_id<>?)',request.id,planChangeId??''),
      guard(env,'credit_request_cancellation_bound','NOT EXISTS(SELECT 1 FROM nc_interval_cancel_requests WHERE request_id=? AND cancellation_id<>?)',request.id,cancellationId??''),
      guard(env, 'credit_request_stale', `(SELECT ${BALANCE_SQL} FROM nc_invoices i WHERE i.id=?)=?`, invoice.id, request.balance_cents)] : []),
  ] }
}
