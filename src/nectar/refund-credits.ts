// Money a processor already sent back, and the numbered credit that reverses
// its revenue and tax. Nectar's own refunds and recorded returns carry their
// credit. A refund made in the processor arrives as cash evidence only, so a
// person issues its credit here, once, and the evidence and credit then share
// one record. Nothing in this file sends money.
import type { Bindings } from '../auth.server'
import { actorLabel, can, requireMember, type Actor } from './actor'
import { reopenedSql } from './balance-sql'
import { requireBusiness } from './business'
import { clockInstant } from './clock'
import { all, canonical, commit, fingerprint, guard, insist, newId, one, parseJson, stmt, type Row } from './core'
import { aboveTwoPersonLimit, creditPolicy } from './credit-policy'
import { localDate } from './dates'
import { cents, plainMoney } from './decimal'
import type { Input } from './input'
import { documentNumberAllocation } from './invoice-numbering'
import { countsAt, landing } from './money-back'
import { paymentMode } from './payment-mode'
import { requireFreshFactor } from './mfa'
import { reversingTax } from './payment-matching'
import { contributionKey, type ClosedPeriods } from './period-close-keys'
import { refundActorGuard } from './prepaid-refund-records'
import { cashRefunds, observedRefunds } from './processor-reports'
import { REFUND_CREDIT_BLOCKS } from './refund-credit-blocks'
import { revenueCreditStatements } from './revenue-records'

export const REFUNDS_DEFINITION = 'Cash refunds that belong to these months, by refund date or by the month their credit counts in. Revenue changes only when a refund has its numbered credit. A refund with credited false has not reduced revenue yet, so revenue in its revenuePeriod is not final. Amounts are negative; beforeTaxCents is the revenue part and taxCents the tax. Until a credit is issued both are what it would reverse today. Pending, uncertain and failed refunds are not listed, nor a refund whose invoice a person opened again, because that invoice is owed once more.'

export interface RefundCredit {
  reference: string; date: string
  invoiceId: string | null; number: string | null; customerId: string; customerName: string
  amountCents: number; beforeTaxCents: number | null; taxCents: number | null
  /** Whether a real or a test card paid, or null where Nectar verified no card. */
  mode: 'live' | 'test' | null
  credited: boolean; creditId: string | null; creditNumber: string | null
  /** The month this refund's credit counts in, or would count in if issued now. */
  revenuePeriod: string
  blocked?: string; next?: string
}
export interface RefundsNotCredited { count: number; amountCents: number; beforeTaxCents: number | null; taxCents: number | null }

/** What a payment still holds on an invoice after bank reversals, refunds and returns. */
export const heldOf = (payment: string, invoice: string) => `(COALESCE((SELECT SUM(amount_cents) FROM nc_allocations WHERE payment_id=${payment} AND invoice_id=${invoice}),0)
  -COALESCE((SELECT SUM(r.amount_cents) FROM nc_processor_reversals r JOIN nc_allocations a ON a.id=r.allocation_id WHERE a.payment_id=${payment} AND r.invoice_id=${invoice}),0)
  -COALESCE((SELECT SUM(amount_cents) FROM nc_invoice_refunds WHERE payment_id=${payment} AND invoice_id=${invoice} AND destination='original' AND status IN ('claimed','uncertain','completed')),0))`

const UNSUPPORTED = "('prepaid_purchase','prepaid_drawdown','prepaid_credit','usage_correction','plan_change')"

/** Every confirmed cash refund once, with its credit when it has one. Returns
 * of money that never paid an invoice have no revenue and are left out. A
 * credited refund that later failed keeps its credit and says so. */
export async function refundRows(env: Bindings, filter: { invoice?: string; customer?: string | null } = {}) {
  return replaceFailed(await all(env, `SELECT q.*,${paymentMode('q.payment_id')} AS mode,${heldOf('q.payment_id', 'q.invoice_id')} AS held FROM (WITH refunds AS (
      SELECT r.*,COALESCE(r.invoice_id,(SELECT MIN(invoice_id) FROM nc_allocations WHERE payment_id=r.payment_id HAVING COUNT(DISTINCT invoice_id)=1)) AS applied_invoice
      FROM (${cashRefunds}) r WHERE NOT EXISTS(SELECT 1 FROM nc_processor_cash_returns x WHERE x.id=r.native_id)), listed AS (SELECT account_ref,refund_ref,native_id,amount,currency,at,refunded_on,consistent,customer_id,payment_id,applied_invoice,0 AS failed FROM refunds
      UNION ALL SELECT o.account_ref,o.refund_ref,o.native_id,o.amount,o.currency,o.at,o.refunded_on,1,o.customer_id,o.payment_id,o.invoice_id,1 FROM nc_original_method_refunds o
        WHERE o.native_id IN (${observedRefunds}) AND NOT EXISTS(SELECT 1 FROM refunds WHERE native_id=o.native_id))
    SELECT r.account_ref,r.refund_ref,r.native_id,r.amount,r.currency,r.at,r.refunded_on,r.consistent,r.failed,r.customer_id,c.name AS customer_name,c.erased_at,
      ${reopenedSql('r.account_ref', 'r.refund_ref')} AS reopened,i.subscription_id,i.id AS invoice_id,i.number,i.currency AS invoice_currency,i.status AS invoice_status,i.total_cents,i.tax_cents,i.billing_entity_id,
      n.id AS credit_id,n.number AS credit_number,n.amount_cents AS credit_cents,n.tax_cents AS credit_tax,n.issued_at AS credit_at,v.recognition_date,v.amount_cents AS recognized,
      COALESCE(r.payment_id,(SELECT MIN(payment_id) FROM nc_allocations WHERE invoice_id=i.id HAVING COUNT(DISTINCT payment_id)=1)) AS payment_id,
      COALESCE((SELECT SUM(amount_cents) FROM nc_credit_notes WHERE invoice_id=i.id),0) AS credited_cents,
      COALESCE((SELECT SUM(tax_cents) FROM nc_credit_notes WHERE invoice_id=i.id),0) AS credited_tax,
      EXISTS(SELECT 1 FROM nc_invoice_refunds WHERE invoice_id=i.id AND status IN ('claimed','uncertain')) AS unresolved,
      EXISTS(SELECT 1 FROM nc_invoice_lines WHERE invoice_id=i.id AND kind IN ${UNSUPPORTED}) AS unsupported,
      EXISTS(SELECT 1 FROM nc_invoice_refunds WHERE payment_id=r.payment_id AND status IN ('pending','completed') AND json_type(quote_json,'$.paymentReturn')='object') AS returned,
      EXISTS(SELECT 1 FROM nc_credit_notes o LEFT JOIN nc_invoice_refunds b ON b.id=o.invoice_refund_id
        WHERE o.invoice_id=i.id AND (o.correction_id IS NOT NULL OR o.cancellation_id IS NOT NULL OR (b.destination='balance' AND b.status='completed'))
        AND o.amount_cents-o.applied_cents>COALESCE((SELECT SUM(amount_cents) FROM nc_usage_credit_applications WHERE credit_id=o.id),0)) AS carried
    FROM listed r JOIN nc_customers c ON c.id=r.customer_id
    LEFT JOIN nc_invoices i ON i.id=r.applied_invoice
    LEFT JOIN nc_invoice_refunds f ON f.id=r.native_id
    LEFT JOIN nc_prepaid_refunds g ON g.id=r.native_id
    LEFT JOIN nc_credit_notes n ON n.id=COALESCE(f.credit_id,g.credit_id)
    LEFT JOIN nc_revenue_credits v ON v.credit_id=n.id
    WHERE (? IS NULL OR r.applied_invoice=?) AND (? IS NULL OR r.customer_id=?) ) q ORDER BY q.at,q.account_ref,q.refund_ref`,
  filter.invoice ?? null, filter.invoice ?? null, filter.customer ?? null, filter.customer ?? null))
}

/** A refund that failed after its credit left that credit without cash. The next
 * refund of the same amount on the invoice is that cash, so it takes the credit. */
function replaceFailed(rows: Row[]) {
  const replaced = new Set<Row>()
  for (const failed of rows.filter(row => row.failed)) {
    const next = rows.find(row => !row.credit_id && row.consistent && row.at >= failed.at && row.invoice_id === failed.invoice_id && row.amount === failed.amount)
    if (!next) continue
    for (const key of ['credit_id', 'credit_number', 'credit_cents', 'credit_tax', 'credit_at', 'recognition_date', 'recognized']) next[key] = failed[key]
    replaced.add(failed)
  }
  const open = rows.filter(row => !replaced.has(row))
  const waiting = new Set(open.filter(row => row.failed).map(row => row.invoice_id))
  return open.map(row => ({ ...row, replaces_failed: !row.failed && waiting.has(row.invoice_id) }) as Row)
}

/** Why this refund cannot take a credit now, or null when it can. */
export function blocked(row: Row): keyof typeof REFUND_CREDIT_BLOCKS | null {
  if (row.erased_at) return 'customer_erased'
  if (row.reopened) return 'refund_payment_reversed'
  if (!row.consistent) return 'processor_refund_source_changed'
  if (!row.invoice_id || !row.payment_id || row.invoice_status !== 'issued') return 'refund_invoice_unknown'
  if (row.currency !== row.invoice_currency) return 'currency_refund_not_supported'
  if (row.unresolved) return 'invoice_refund_unresolved'
  if (row.unsupported) return 'invoice_refund_source_not_supported'
  if (row.replaces_failed) return 'refund_replaces_failed'
  if (row.returned) return 'refund_return_recorded'
  if (row.carried) return 'refund_carried_credit_open'
  if (row.amount > row.total_cents - row.credited_cents) return 'refund_already_reversed'
  if (row.amount > row.held) return 'refund_payment_reversed'
  return null
}
const taxOf = (row: Row) => reversingTax({ total: row.total_cents, tax: row.tax_cents }, { amount: row.credited_cents, tax: row.credited_tax }, row.amount)

const monthOf = (row: Row, timezone: string) => (row.refunded_on ?? localDate(row.at, timezone)).slice(0, 7)

/** The month an issued credit counts in: the close that owns it, else its own or the first open month. */
function creditPeriod(row: Row, closed: ClosedPeriods, timezone: string, reported: Map<string, string>) {
  const period = (row.recognition_date ?? localDate(row.credit_at, timezone)).slice(0, 7)
  return reported.get(row.credit_id) ?? closed.owner.get(contributionKey({ invoiceId: row.invoice_id, kind: 'credit-billing', lineId: null, creditId: row.credit_id, period, amountCents: row.recognized ?? (row.credit_tax ?? 0) - row.credit_cents })) ?? landing(period, closed)
}

/** Present only when a refund touches the months read; every other answer keeps its shape. */
export interface RevenueRefunds { refunds?: RefundCredit[]; refundsNotCredited?: RefundsNotCredited; refundsDefinition?: string }
/** The refunds a revenue reader needs beside these months, and what is not credited yet. */
export async function refundsForRevenue(env: Bindings, range: { from: string; to: string; customer: string | null; entity: string | null }, closed: ClosedPeriods,
  contributions: { creditId: string | null; period: string }[]): Promise<RevenueRefunds> {
  const { timezone } = await requireBusiness(env)
  const reported = new Map(contributions.flatMap(row => row.creditId ? [[row.creditId, row.period] as [string, string]] : []))
  const inRange = (period: string) => period >= range.from && period <= range.to
  const refunds: RefundCredit[] = [], pending = new Map<string, { amount: number; tax: number }>()
  for (const row of await refundRows(env, { customer: range.customer })) {
    // Its bill asks for this money again, so revenue already stands as it should.
    if (row.reopened && !row.credit_id) continue
    if (range.entity === 'imported' ? row.invoice_id : range.entity === 'business' ? !row.invoice_id || row.billing_entity_id : range.entity && row.billing_entity_id !== range.entity) continue
    const date = row.refunded_on ?? localDate(row.at, timezone), credited = !!row.credit_id
    // Several open refunds on one invoice share its tax in the order they happened.
    const before = pending.get(row.invoice_id) ?? { amount: 0, tax: 0 }
    const open = { ...row, credited_cents: row.credited_cents + before.amount, credited_tax: row.credited_tax + before.tax } as Row
    const block = credited ? row.failed ? 'credited_refund_failed' as const : null : blocked(open)
    const tax = credited ? row.credit_tax ?? 0 : block ? null : taxOf(open)
    if (!credited && tax !== null) pending.set(row.invoice_id, { amount: before.amount + row.amount, tax: before.tax + tax })
    const revenuePeriod = credited ? creditPeriod(row, closed, timezone, reported) : landing(monthOf(row, timezone), closed)
    if (!inRange(date.slice(0, 7)) && !inRange(revenuePeriod)) continue
    refunds.push({ reference: row.refund_ref, date, invoiceId: row.invoice_id, number: row.number, customerId: row.customer_id,
      customerName: row.erased_at ? 'Erased customer' : row.customer_name, amountCents: -row.amount, beforeTaxCents: tax === null ? null : tax - row.amount, taxCents: tax === null ? null : -tax,
      mode: row.mode, credited, creditId: row.credit_id, creditNumber: row.credit_number, revenuePeriod,
      ...(block ? { blocked: block } : {}), ...(block ? { next: REFUND_CREDIT_BLOCKS[block] } : credited ? {} : { next: creditHow(row) }) })
  }
  if (!refunds.length) return {}
  const missing = refunds.filter(row => !row.credited && inRange(row.revenuePeriod))
  const sum = (key: 'beforeTaxCents' | 'taxCents') => missing.some(row => row[key] === null) ? null : missing.reduce((total, row) => total + row[key]!, 0)
  return { refunds, refundsDefinition: REFUNDS_DEFINITION,
    refundsNotCredited: { count: missing.length, amountCents: missing.reduce((total, row) => total + row.amountCents, 0), beforeTaxCents: sum('beforeTaxCents'), taxCents: sum('taxCents') } }
}
/** Refunds without a credit whose revenue would change one of the report's own months. */
export const notCreditedIn = (report: { from: string; to: string; refunds?: RefundCredit[] }) => (report.refunds ?? []).filter(row => !row.credited && row.revenuePeriod >= report.from && row.revenuePeriod <= report.to)
const creditHow = (row: Row) => `A person with approval issues the credit at /app/invoices/${row.invoice_id}#refund-credits, or sends POST /api/nectar/credit.issue ${JSON.stringify({ invoice: row.invoice_id, refund: row.refund_ref, amount: plainMoney(row.amount), reason: 'why the money went back' })}. It sends no money.`

/** One invoice's refunds that still need a credit, for its page and its credit answers. */
export async function uncreditedRefunds(env: Bindings, invoice: string) {
  return (await refundRows(env, { invoice })).filter(row => !row.credit_id && !row.reopened).map(row => {
    const block = blocked(row)
    return { reference: row.refund_ref as string, at: row.at as number, currency: row.currency as string, amountCents: row.amount as number, taxCents: block ? null : taxOf(row), blocked: block, note: block && REFUND_CREDIT_BLOCKS[block] }
  })
}
/** What the card company took back on one invoice, or holds until it decides. A bill opened again asks for it itself. */
export const cardDisputedCents = async (env: Bindings, invoice: string) =>
  Number((await one(env, `SELECT COALESCE(SUM(amount_cents),0) AS cents FROM nc_processor_objects o WHERE invoice_id=? AND kind='dispute' AND status IN ('needs_response','under_review','lost') AND NOT ${reopenedSql('o.account_ref', 'o.object_ref')}`, invoice))!.cents)
/** Confirmed cash that went back on one invoice, credited or not. What the bill asks for again is in its balance instead. */
export const cashReturnedCents = async (env: Bindings, invoice: string) =>
  (await refundRows(env, { invoice })).reduce((sum, row) => sum + (row.failed || row.reopened ? 0 : row.amount as number), 0)
const brief = (row: Row) => ({ refund: row.refund_ref, amountCents: row.amount })

/** The refund a credit request is about: the one it names, or the only one that
 * matches an amount no open balance covers. Null leaves an ordinary credit. */
export async function refundToCredit(env: Bindings, actor: Actor, input: Input, invoice: Row): Promise<Row | null> {
  if (actor.kind !== 'member' || !can(actor, 'approve')) { insist(!input.has('refund'), 'forbidden', 403); return null }
  const amount = cents(input.text('amount', { max: 20 }))
  if (!input.has('refund') && amount <= invoice.balance_cents) return null
  const rows = await refundRows(env, { invoice: invoice.id })
  if (input.has('refund')) {
    const reference = input.text('refund', { max: 255 }), row = rows.find(candidate => candidate.refund_ref === reference)
    insist(row, 'refund_not_found', 404)
    insist(row.amount === amount, 'refund_credit_amount_mismatch', 409, brief(row))
    return row
  }
  const open = rows.filter(row => !row.credit_id && !row.reopened)
  if (!open.length) return null
  const matching = open.filter(row => row.amount === amount)
  insist(matching.length, 'exceeds_balance', 409, { balanceCents: invoice.balance_cents, refundsNotCredited: open.map(brief) })
  insist(matching.length === 1, 'refund_required', 409, { refundsNotCredited: matching.map(brief) })
  return matching[0]
}

function insistCreditable(row: Row) {
  insist(!row.credit_id, 'refund_already_credited', 409, { credit: row.credit_id, number: row.credit_number })
  const block = blocked(row)
  insist(!block, block ?? '', 409, brief(row))
}
const quoteOf = (row: Row, by: string) => ({ processorRefund: { reference: row.refund_ref, accountRef: row.account_ref }, preparedName: by })
const pendingStatement = async (env: Bindings, actor: Actor, row: Row, id: string, reason: string, at: number) => {
  const quote = quoteOf(row, actorLabel(actor))
  return stmt(env, "INSERT INTO nc_invoice_refunds(id,invoice_id,customer_id,payment_id,amount_cents,destination,basis_hash,quote_json,reason,prepared_by_id,prepared_at,status,intent_key,revision) VALUES(?,?,?,?,?,'original',?,?,?,?,?,'pending',?,?)",
    id, row.invoice_id, row.customer_id, row.payment_id, row.amount, await fingerprint(quote), canonical(quote), reason, actor.id, at, newId(), newId())
}

/** Above the owner's limit one person prepares the credit and another approves it. */
export async function prepareRefundCredit(env: Bindings, actor: Actor, input: Input, row: Row) {
  requireMember(actor, 'approve')
  insistCreditable(row)
  const id = newId(), reason = input.text('reason', { max: 500 })
  await commit(env, [refundActorGuard(env, actor), await pendingStatement(env, actor, row, id, reason, clockInstant(env))],
    { actor: actorLabel(actor), action: 'credit.prepare', subject: id, detail: { invoice: row.invoice_id, amount: row.amount, reason, refundRef: row.refund_ref } })
  return { id: row.invoice_id, request: id, refund: row.refund_ref }
}

export async function approveRefundCredit(env: Bindings, actor: Actor, request: string) {
  requireMember(actor, 'approve')
  const saved = await one(env, "SELECT * FROM nc_invoice_refunds WHERE id=? AND json_type(quote_json,'$.processorRefund')='object'", request)
  insist(saved, 'credit_request_not_found', 404)
  insist(saved.status === 'pending', 'credit_request_already_issued', 409)
  const { reference, accountRef } = parseJson<Row>(saved.quote_json, {}).processorRefund
  const row = (await refundRows(env, { invoice: saved.invoice_id })).find(candidate => candidate.refund_ref === reference && candidate.account_ref === accountRef)
  insist(row && row.amount === saved.amount_cents, 'credit_request_stale', 409)
  return creditRefund(env, actor, saved.reason, row, saved)
}

/** Issue the credit, dated the day the money went back. */
export async function creditRefund(env: Bindings, actor: Actor, reason: string, row: Row, saved?: Row) {
  requireMember(actor, 'approve')
  await requireFreshFactor(env, actor)
  if (!saved && row.credit_id) return { id: row.invoice_id, credit: row.credit_id, number: row.credit_number, refund: row.refund_ref, replayed: true }
  insistCreditable(row)
  const policy = await creditPolicy(env)
  if (aboveTwoPersonLimit(policy, row.amount, row.currency)) insist(saved && saved.prepared_by_id !== actor.id, 'second_approver_required', 409)
  const business = await requireBusiness(env), customer = (await one(env, 'SELECT * FROM nc_customers WHERE id=?', row.customer_id))!
  const number = await documentNumberAllocation(env, business, customer, 'credit-note')
  const id = saved?.id ?? newId(), credit = newId(), at = clockInstant(env), by = actorLabel(actor), tax = taxOf(row), subtotal = row.amount - tax
  const proof = { proof: 'processor-refund-observed', accountRef: row.account_ref, refundRef: row.refund_ref, amountCents: row.amount }
  const { at: noteAt, open } = await countsAt(env, row.at, at, business.timezone, monthOf(row, business.timezone))
  await commit(env, [
    refundActorGuard(env, actor),
    open,
    guard(env, 'credit_policy_changed', 'COALESCE((SELECT revision FROM nc_credit_policy WHERE singleton=1),0)=?', policy.revision),
    // The live evidence still names one uncredited refund, and nothing else has credited this invoice meanwhile.
    guard(env, 'refund_already_credited', `EXISTS(SELECT 1 FROM (${cashRefunds}) r WHERE r.account_ref=? AND r.refund_ref=? AND r.native_id IS NULL AND r.consistent AND r.amount=?)`, row.account_ref, row.refund_ref, row.amount),
    guard(env, 'refund_payment_reversed', `NOT ${reopenedSql('?', '?')}`, row.account_ref, row.refund_ref),
    guard(env, 'invoice_refund_unresolved', "NOT EXISTS(SELECT 1 FROM nc_invoice_refunds WHERE invoice_id=? AND status IN ('claimed','uncertain'))", row.invoice_id),
    guard(env, 'refund_already_reversed', `${heldOf('?', '?')}>=? AND COALESCE((SELECT SUM(amount_cents) FROM nc_credit_notes WHERE invoice_id=?),0)=?`,
      ...[1, 2, 3].flatMap(() => [row.payment_id, row.invoice_id]), row.amount, row.invoice_id, row.credited_cents),
    saved ? guard(env, 'credit_request_already_issued', "EXISTS(SELECT 1 FROM nc_invoice_refunds WHERE id=? AND status='pending' AND revision=?)", saved.id, saved.revision)
      : await pendingStatement(env, actor, row, id, reason, at),
    stmt(env, "UPDATE nc_invoice_refunds SET status='claimed',approved_by_id=?,approved_at=?,claimed_at=? WHERE id=?", actor.id, at, at, id),
    ...number.statements,
    stmt(env, 'INSERT INTO nc_credit_notes(id,number,invoice_id,customer_id,amount_cents,currency,reason,issued_by,issued_at,applied_cents,subtotal_cents,tax_cents,billing_entity_id,billing_route_json,invoice_refund_id) VALUES(?,?,?,?,?,?,?,?,?,0,?,?,?,?,?)',
      credit, number.number, row.invoice_id, row.customer_id, row.amount, row.currency, reason, by, noteAt, subtotal, tax, number.entityId, number.routeJson, id),
    ...await revenueCreditStatements(env, { id: credit, invoice: row.invoice_id, customer: row.customer_id, amountCents: row.amount, subtotalCents: subtotal, issuedAt: noteAt, belongsAt: row.at }),
    stmt(env, "UPDATE nc_invoice_refunds SET status='completed',refund_ref=?,credit_id=?,completed_at=?,proof_json=?,revision=? WHERE id=?", row.refund_ref, credit, row.at, canonical(proof), newId(), id),
  ], { actor: by, action: 'credit.issue', subject: credit, detail: { number: number.number, invoice: row.number, amount: row.amount, taxCents: tax, reason, refundRef: row.refund_ref, refundedOn: localDate(row.at, business.timezone), preparedBy: saved ? parseJson<Row>(saved.quote_json, {}).preparedName : by } })
  return { id: row.invoice_id, credit, number: number.number, refund: row.refund_ref, amountCents: row.amount, beforeTaxCents: subtotal, taxCents: tax, refundedOn: localDate(row.at, business.timezone), creditDate: localDate(noteAt, business.timezone) }
}
