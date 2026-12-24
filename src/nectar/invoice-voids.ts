import { refundActorGuard } from './prepaid-refund-records'
import type { Bindings } from '../auth.server'
import { actorLabel, requireMember, type Actor } from './actor'
import { BALANCE_SQL, CHARGE_SENT_SQL } from './balance-sql'
import { requireBusiness } from './business'
import { clockInstant } from './clock'
import { all, commit, fingerprint, guard, insist, newId, one, parseJson, stmt, type Row } from './core'
import { authorizeCredit, creditRequestStatements } from './credit-policy'
import { plainMoney } from './decimal'
import { Input } from './input'
import { invoiceContent } from './invoice-content'
import { invoiceTotals } from './invoice-tax'
import type { Line } from './rating'
import { documentNumberAllocation } from './invoice-numbering'
import { requireFreshFactor } from './mfa'
import { revenueCreditStatements } from './revenue-records'

// A provider write may have succeeded before its response was lost. Its
// durable claim must settle before a correction can consume the owed balance.
const confirmedUnresolved = (invoice: string) => `SELECT invoice_id FROM nc_native_collections WHERE invoice_id=${invoice} AND ${CHARGE_SENT_SQL}`
const chargeUnresolved = (invoice: string) => `${confirmedUnresolved(invoice)}
  UNION ALL SELECT invoice_id FROM nc_automatic_collections WHERE invoice_id=${invoice} AND status IN ('claimed','uncertain','pending_settlement')`
/** A charge Nectar sent for this invoice has no confirmed outcome yet, so other money for it waits. */
export const chargeUnresolvedSql = (invoice: string) => `EXISTS(${chargeUnresolved(invoice)})`
/** A person's money goes on no bill whose card the owner charged without an answer yet: the customer may have paid already, and
 * a bill that owes less could no longer take that payment in. A charge the customer agreed to in advance keeps what the bill no
 * longer owes as credit, so it needs no such wait. The guard refuses a charge that is sent while this is being saved. */
export async function chargeAnswered(env: Bindings, invoice: string) {
  insist(!await one(env, confirmedUnresolved('?1'), invoice), 'invoice_charge_unresolved', 409)
  return guard(env, 'invoice_charge_unresolved', `NOT EXISTS(${confirmedUnresolved('?')})`, invoice)
}
const unresolvedCollection = `SELECT invoice_id FROM nc_invoice_partial_reservations WHERE invoice_id=?
  UNION ALL ${chargeUnresolved('?')}
  UNION ALL SELECT invoice_id FROM nc_processor_cash_applications WHERE invoice_id=? AND status='uncertain'
  UNION ALL SELECT invoice_id FROM nc_payment_link_attempts WHERE invoice_id=? AND (status IN ('captured','recording_invoice') OR status='open' AND payment_intent_ref IS NOT NULL)`
const collectionArguments = (invoice: string) => [invoice, invoice, invoice, invoice, invoice]
/** A payment for this invoice may still arrive. */
export const collectionUnresolved = async (env: Bindings, invoice: string) => !!await one(env, unresolvedCollection, ...collectionArguments(invoice))

async function source(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  await requireFreshFactor(env, actor)
  const invoice = await one(env, `SELECT i.*,${BALANCE_SQL} AS balance_cents FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id WHERE i.id=? AND c.erased_at IS NULL`, input.text('invoice', { max: 100 }))
  insist(invoice, 'invoice_not_found', 404)
  insist(invoice.status === 'issued', 'invoice_not_issued', 409)
  insist(invoice.source_fingerprint === input.text('basis', { max: 100 }), 'source_changed', 409)
  insist(!await one(env,"SELECT 1 FROM nc_customer_hierarchies WHERE customer_id=? AND billing_mode='consolidated'",invoice.customer_id),'consolidation_required',409)
  const lines = await all(env, 'SELECT * FROM nc_invoice_lines WHERE invoice_id=? ORDER BY seq', invoice.id)
  const original = parseJson<Row>(invoice.calculation_json, {})
  insist(original.inputs?.tax && ['no_tax','flat_rate'].includes(original.inputs.tax.mode), 'invoice_void_source_unavailable', 409)
  const kinds = ['one_time', 'flat', 'seat', 'usage', 'overage', 'discount', 'metric_usage', 'prepaid_purchase']
  insist(invoice.tax_cents >= 0 && invoice.subtotal_cents > 0 && invoice.total_cents > 0 && lines.length > 0 && lines.every(line => kinds.includes(line.kind)), 'invoice_void_scope_not_supported', 409)
  const totals = invoiceTotals(original.inputs.tax, lines.map(line => ({ amountCents: line.amount_cents, taxable: !!line.taxable } as Line)))
  insist(!totals.exceptions.length && totals.subtotalCents === invoice.subtotal_cents && totals.taxCents === invoice.tax_cents && totals.totalCents === invoice.total_cents, 'invoice_void_source_unavailable', 409)
  insist(invoice.balance_cents === invoice.total_cents && !await one(env, 'SELECT 1 FROM nc_credit_notes WHERE invoice_id=?', invoice.id), 'invoice_not_wholly_unpaid', 409)
  insist(!await one(env, unresolvedCollection, ...collectionArguments(invoice.id)), 'invoice_collection_unresolved', 409)
  const funding = original.inputs.prepaidPurchase ? await one(env, "SELECT * FROM nc_prepaid_funding_intents WHERE id=? AND invoice_id=? AND status='pending'", original.inputs.prepaidPurchase.intent, invoice.id) : null
  insist(!lines.some(line => line.kind === 'prepaid_purchase') || funding && lines.length === 1 && !await one(env, 'SELECT 1 FROM nc_prepaid_grants WHERE funding_id=?', funding.id), 'invoice_void_funding_changed', 409)
  return { invoice, lines, funding }
}

export async function prepareInvoiceVoid(env: Bindings, actor: Actor, input: Input) {
  const { invoice } = await source(env, actor, input)
  const prepared = await creditRequestStatements(env, actor, Input.of({ amount: plainMoney(invoice.total_cents), reason: input.text('reason', { max: 500 }) }), invoice, 'invoice-void')
  await commit(env, [refundActorGuard(env, actor), guard(env, 'invoice_collection_unresolved', `NOT EXISTS(${unresolvedCollection})`, ...collectionArguments(invoice.id)), ...prepared.statements], prepared.audits.map(event => ({ ...event, action: 'invoice.void.prepare' })))
  return prepared.result
}

export async function voidInvoice(env: Bindings, actor: Actor, input: Input) {
  const { invoice, lines, funding } = await source(env, actor, input)
  insist(input.flag('confirm'), 'confirmation_required')
  const reason = input.text('reason', { max: 500 })
  const authorization = await authorizeCredit(env, actor, input, invoice, invoice.total_cents, reason, undefined, undefined, undefined, 'invoice-void')
  if (authorization.request) insist(await one(env,"SELECT 1 FROM nc_members m JOIN oa_operators o ON o.email=m.email WHERE m.id=? AND m.status='active' AND m.role IN ('owner','finance') AND o.status='active' AND (m.role<>'owner' OR o.role='owner')",authorization.request.prepared_by),'void_preparer_no_longer_authorized',409)
  const business = await requireBusiness(env), customer = await one(env, 'SELECT * FROM nc_customers WHERE id=? AND erased_at IS NULL', invoice.customer_id)
  insist(customer, 'customer_not_found', 404)
  const number = await documentNumberAllocation(env, business, customer, 'credit-note')
  insist(number.entityId === invoice.billing_entity_id && number.routeJson === invoice.billing_route_json, 'source_changed', 409)
  const id = newId(), credit = newId(), run = newId(), at = clockInstant(env)
  const original = parseJson<Row>(invoice.calculation_json, {})
  const inputs = { ...(original.inputs.timezone ? { timezone: original.inputs.timezone } : {}), ...(original.inputs.period ? { period: original.inputs.period } : {}), ...(original.inputs.events ? { events: original.inputs.events } : {}), ...(funding ? { prepaidPurchase: original.inputs.prepaidPurchase } : {}), version: invoice.calc_version, currency: invoice.currency, customer: customer.id, date: invoice.period_start, charges: [], tax: original.inputs.tax, invoiceContent: await invoiceContent(env, business, customer.id), reissue: { invoice: invoice.id, credit, sourceFingerprint: invoice.source_fingerprint } }
  const basis = await fingerprint(inputs)
  const calculation = { version: invoice.calc_version, fingerprint: basis, tax: original.tax, consumedEvents: [], inputs }
  await commit(env, [
    refundActorGuard(env, actor), ...authorization.guards, ...number.statements,
    ...(authorization.request ? [guard(env, 'void_preparer_no_longer_authorized', "EXISTS(SELECT 1 FROM nc_members m JOIN oa_operators o ON o.email=m.email WHERE m.id=? AND m.status='active' AND m.role IN ('owner','finance') AND o.status='active' AND (m.role<>'owner' OR o.role='owner'))", authorization.request.prepared_by)] : []),
    guard(env, 'invoice_collection_unresolved', `NOT EXISTS(${unresolvedCollection})`, ...collectionArguments(invoice.id)),
    guard(env, 'invoice_not_wholly_unpaid', `(SELECT ${BALANCE_SQL} FROM nc_invoices i WHERE i.id=? AND i.status='issued')=? AND NOT EXISTS(SELECT 1 FROM nc_credit_notes WHERE invoice_id=?)`, invoice.id, invoice.total_cents, invoice.id),
    stmt(env, "INSERT INTO nc_bill_runs(id,period,cutoff_at,calc_version,status,summary_json,created_by,created_at,kind) VALUES(?,?,?,?,'draft',?,?,?,'manual')", run, invoice.period_start.slice(0, 7), at, invoice.calc_version, JSON.stringify({ invoices: 1, totals: { subtotal: invoice.subtotal_cents, tax: invoice.tax_cents, total: invoice.total_cents }, reissuedFrom: invoice.id }), actorLabel(actor), at),
    stmt(env, "INSERT INTO nc_invoices(id,bill_run_id,customer_id,subscription_id,invoice_kind,period_start,period_end,status,subtotal_cents,tax_cents,total_cents,currency,calc_version,source_fingerprint,calculation_json,comparison_json,exceptions_json,created_at) VALUES(?,?,?,?,'manual',?,?,'draft',?,?,?,?,?,?,?,'{}','[]',?)", id, run, invoice.customer_id, funding?.subscription_id ?? null, invoice.period_start, invoice.period_end, invoice.subtotal_cents, invoice.tax_cents, invoice.total_cents, invoice.currency, invoice.calc_version, basis, JSON.stringify(calculation), at),
    ...lines.map(line => stmt(env, 'INSERT INTO nc_invoice_lines(id,invoice_id,seq,kind,description,quantity,unit_amount,amount_cents,taxable,price_id,meter_id,period_start,period_end,evidence_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)', newId(), id, line.seq, line.kind, line.description, line.quantity, line.unit_amount, line.amount_cents, line.taxable, line.price_id, line.meter_id, line.period_start, line.period_end, line.evidence_json)),
    stmt(env, 'INSERT INTO nc_credit_notes(id,number,invoice_id,customer_id,amount_cents,reason,issued_by,issued_at,applied_cents,subtotal_cents,tax_cents,billing_entity_id,billing_route_json,void_replacement_id,currency) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', credit, number.number, invoice.id, invoice.customer_id, invoice.total_cents, reason, actorLabel(actor), at, invoice.total_cents, invoice.subtotal_cents, invoice.tax_cents, number.entityId, number.routeJson, id, invoice.currency),
    ...await revenueCreditStatements(env, { id: credit, invoice: invoice.id, customer: invoice.customer_id, amountCents: invoice.total_cents, subtotalCents: invoice.subtotal_cents, issuedAt: at }),
    ...(funding ? [guard(env, 'invoice_void_funding_changed', "EXISTS(SELECT 1 FROM nc_prepaid_funding_intents WHERE id=? AND invoice_id=? AND status='pending') AND NOT EXISTS(SELECT 1 FROM nc_prepaid_grants WHERE funding_id=?)", funding.id, invoice.id, funding.id), stmt(env, 'UPDATE nc_prepaid_funding_intents SET invoice_id=? WHERE id=?', id, funding.id)] : []),
    ...(authorization.request ? [stmt(env, "UPDATE nc_credit_requests SET status='issued',approved_by=?,approved_at=?,credit_id=? WHERE id=?", actorLabel(actor), at, credit, authorization.request.id)] : []),
  ], { actor: actorLabel(actor), action: 'invoice.void', subject: invoice.id, detail: { replacement: id, credit, amountCents: invoice.total_cents, reason, request: authorization.request?.id ?? null, preparedBy: authorization.request?.prepared_name ?? actorLabel(actor), approvedBy: actorLabel(actor) } })
  return { id, original: invoice.id, credit, run }
}
