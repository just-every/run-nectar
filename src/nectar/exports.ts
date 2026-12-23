import { GOODWILL_APPLIED_SQL, WRITE_OFF_NET_SQL } from './balance-sql'
import { customerHistory } from './movein/history-reports'
import { termRecords } from './renewal-terms'
// Flow 13: leave with the data. Invoices, usage and subscriptions as CSV, a
// bill run as one auditable JSON document with its calculation evidence and
// approvals, and an explanation for every entitlement decision. The complete
// restore package is the installation archive from `rer export`.
import type { Bindings } from '../auth.server'
import { canRead, requireRead, requireCapability, type Actor } from './actor'
import { invoiceDisputeRecords } from './invoice-dispute-records'
import { requireBusiness } from './business'
import { all, insist, one, parseJson, type Row } from './core'
import { metadataFor,withMetadata } from './metadata'
import { metadataFilter,metadataPredicate } from './metadata-query'
import { customerNotes } from './note-records'
import { plainMoney } from './decimal'
import { paymentMode } from './payment-mode'
import { RETIRED_CHARGE } from './planned-bill-sql'
import { UNALLOCATED_SQL } from './receivables'
import { contractsFor,contractBurnDown } from './contract-terms'
import { lifecycleHistory, lifecycleIntervals } from './lifecycle-records'
import { blockedAt } from './lifecycle-math'
import { isDate, today } from './dates'
import { filterCustomerSearch } from './customers'
import { invoicePdf } from './invoice-pdf'
import { portalData } from './portal-data'

const cell = (value: unknown) => {
  const text = value === null || value === undefined ? '' : String(value)
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}
const csv = (header: string[], rows: unknown[][]) => [header, ...rows].map(row => row.map(cell).join(',')).join('\r\n') + '\r\n'

const file = (body: string | ArrayBuffer, name: string, type: string) => new Response(body, { headers: { 'content-type': type, 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } })

export async function invoicesCsv(env: Bindings, actor: Actor,url?:URL) {
  requireCapability(actor, 'export')
  requireRead(actor, 'invoices')
  const filter=metadataPredicate('invoice','i.id',url?metadataFilter(url):null)
  const rows = await all(env, `SELECT i.number, i.status, c.external_id, c.name, i.period_start, i.period_end, i.issue_date, i.due_date, i.subtotal_cents, i.tax_cents, i.total_cents,
    COALESCE((SELECT SUM(COALESCE(applied_cents,amount_cents)) FROM nc_credit_notes WHERE invoice_id = i.id), 0) + COALESCE((SELECT SUM(amount_cents) FROM nc_usage_credit_applications WHERE invoice_id=i.id),0) + ${GOODWILL_APPLIED_SQL} AS credited, COALESCE((SELECT SUM(amount_cents) FROM nc_allocations WHERE invoice_id = i.id), 0) AS paid, ${WRITE_OFF_NET_SQL} AS written_off, i.calc_version, i.approved_fingerprint, i.approved_by, i.issued_by, i.id, i.tax_destination_state, i.billing_entity_id, i.currency
    FROM nc_invoices i JOIN nc_customers c ON c.id = i.customer_id WHERE i.status = 'issued' AND ${filter.sql} ORDER BY i.number`,...filter.params)
  const meta=await withMetadata(env,'invoice',rows)
  return file(csv(['number', 'status', 'customer_external_id', 'customer', 'period_start', 'period_end', 'issue_date', 'due_date', 'subtotal', 'tax', 'total', 'credited', 'paid', 'balance', 'calculation_version', 'source_fingerprint', 'approved_by', 'issued_by', 'invoice_id','metadata_json','written_off','tax_destination_state','billing_entity_id','currency'],
    meta.map(r => [r.number, r.status, r.external_id, r.name, r.period_start, r.period_end, r.issue_date, r.due_date, plainMoney(r.subtotal_cents), plainMoney(r.tax_cents), plainMoney(r.total_cents), plainMoney(r.credited), plainMoney(r.paid), plainMoney(r.total_cents - r.credited - r.paid - r.written_off), r.calc_version, r.approved_fingerprint, r.approved_by, r.issued_by, r.id,JSON.stringify(r.metadata),plainMoney(r.written_off),r.tax_destination_state,r.billing_entity_id,r.currency])), 'nectar-invoices.csv', 'text/csv; charset=utf-8')
}

/** Every payment, one row for each bill it pays and one for what no bill has taken yet or went back. */
export async function paymentsCsv(env: Bindings, actor: Actor) {
  requireCapability(actor, 'export')
  requireRead(actor, 'payments')
  requireRead(actor, 'invoices')
  const rows = await all(env, `WITH part AS (
      SELECT a.payment_id, 1 AS place, 'invoice' AS applied_to, i.number, a.amount_cents, a.allocated_at AS at, a.id FROM nc_allocations a JOIN nc_invoices i ON i.id = a.invoice_id
      UNION ALL SELECT payment_id, 2, 'returned', '', amount_cents, created_at, id FROM nc_balance_entries WHERE kind = 'return'
      UNION ALL SELECT p.id, 3, 'customer_credit', '', ${UNALLOCATED_SQL}, p.recorded_at, p.id FROM nc_payments p WHERE ${UNALLOCATED_SQL} > 0)
    SELECT p.id, p.received_on, c.external_id, c.name, c.erased_at, p.method, p.reference, p.amount_cents AS received_cents, part.applied_to, part.number, part.amount_cents, p.currency, ${paymentMode('p.id')} AS mode
    FROM nc_payments p JOIN nc_customers c ON c.id = p.customer_id JOIN part ON part.payment_id = p.id ORDER BY p.received_on, p.recorded_at, p.id, part.place, part.number, part.at, part.id`)
  return file(csv(['payment_id', 'received_on', 'customer_external_id', 'customer', 'method', 'reference', 'payment_total', 'applied_to', 'invoice_number', 'amount', 'currency', 'card_mode'],
    rows.map(r => [r.id, r.received_on, r.external_id, r.name, r.method, r.erased_at ? '' : r.reference, plainMoney(r.received_cents), r.applied_to, r.number, plainMoney(r.amount_cents), r.currency, r.mode])), 'nectar-payments.csv', 'text/csv; charset=utf-8')
}

export async function usageCsv(env: Bindings, actor: Actor) {
  requireCapability(actor, 'export')
  requireCapability(actor, 'read')
  const rows = await all(env, `SELECT e.event_id, c.external_id, m.code, e.quantity, e.occurred_text, e.received_at, e.status, e.void_reason,e.properties_json, i.number, CASE WHEN EXISTS(SELECT 1 FROM nc_usage_voids v WHERE v.event_id=e.event_id) THEN 'voided' ELSE e.status END AS effective_status, COALESCE((SELECT correction_id FROM nc_usage_voids v WHERE v.event_id=e.event_id),(SELECT id FROM nc_usage_corrections c WHERE c.id=e.invoice_id)) AS correction_id FROM nc_usage_events e JOIN nc_customers c ON c.id = e.customer_id JOIN nc_meters m ON m.id = e.meter_id LEFT JOIN nc_invoices i ON i.id = e.invoice_id ORDER BY e.occurred_at, e.event_id`)
  return file(csv(['event_id', 'customer_external_id', 'meter', 'quantity', 'occurred_at', 'received_at', 'status', 'void_reason', 'invoice_number','properties_json','effective_status','correction_id'],
    rows.map(r => [r.event_id, r.external_id, r.code, r.quantity, r.occurred_text, new Date(r.received_at).toISOString(), r.status, r.void_reason, r.number,r.properties_json,r.effective_status,r.correction_id])), 'nectar-usage.csv', 'text/csv; charset=utf-8')
}

export async function subscriptionsCsv(env: Bindings, actor: Actor,url?:URL) {
  requireCapability(actor, 'export')
  requireRead(actor, 'subscriptions')
  const filter=metadataPredicate('subscription','s.id',url?metadataFilter(url):null)
  const rows = await all(env, `SELECT s.id, s.external_id, c.external_id AS customer, s.anchor_day, s.start_date, s.trial_end, s.end_date, s.billing_mode, s.cutover_start, s.provider_ref, pr.code AS product, p.version, p.kind, p.unit_amount, i.quantity, i.effective_from, i.effective_to
    FROM nc_subscriptions s JOIN nc_customers c ON c.id = s.customer_id JOIN nc_items i ON i.subscription_id = s.id JOIN nc_prices p ON p.id = i.price_id JOIN nc_products pr ON pr.id = p.product_id WHERE c.erased_at IS NULL AND ${filter.sql} ORDER BY c.external_id, s.id, i.effective_from`,...filter.params)
  const meta: Row[]=await Promise.all((await withMetadata(env,'subscription',rows)).map(async r=>({...r,renewal:await termRecords(env,actor,r.id),lifecycle:await lifecycleHistory(env,r.id),contracts:await contractsFor(env,r.id),burnDown:await contractBurnDown(env,r.id)})))
  return file(csv(['subscription_id', 'subscription_external_id', 'customer_external_id', 'anchor_day', 'start_date', 'trial_end', 'end_date', 'billing_mode', 'cutover_start', 'provider_ref', 'product', 'price_version', 'price_kind', 'unit_amount', 'quantity', 'item_from', 'item_to','metadata_json','lifecycle_json','contracts_json','commitment_burn_down_json','renewal_json'],
    meta.map(r => [r.id, r.external_id, r.customer, r.anchor_day, r.start_date, r.trial_end, r.end_date, r.billing_mode, r.cutover_start, r.provider_ref, r.product, r.version, r.kind, r.unit_amount, r.quantity, r.effective_from, r.effective_to,JSON.stringify(r.metadata),JSON.stringify(r.lifecycle),JSON.stringify(r.contracts),JSON.stringify(r.burnDown),JSON.stringify(r.renewal)])), 'nectar-subscriptions.csv', 'text/csv; charset=utf-8')
}

/** The PDF the customer receives, for the person who sends it again or answers the customer's call. */
export async function invoiceFile(env: Bindings, actor: Actor, id: string) {
  requireRead(actor, 'invoices')
  requireRead(actor, 'payments')
  const invoice = await one(env, "SELECT customer_id,number FROM nc_invoices WHERE id=? AND status='issued'", id)
  insist(invoice, 'invoice_not_found', 404)
  const data = await portalData(env, { customer: invoice.customer_id }, id)
  return file(invoicePdf(data).buffer as ArrayBuffer, `${invoice.number}.pdf`, 'application/pdf')
}

/** One bill run with every invoice, line, calculation input, approval and issue event. */
export async function billRunJson(env: Bindings, actor: Actor, id: string) {
  requireCapability(actor, 'export')
  requireCapability(actor, 'read')
  const run = await one(env, 'SELECT * FROM nc_bill_runs WHERE id = ?', id)
  insist(run, 'bill_run_not_found', 404)
  const invoices = await all(env, "SELECT * FROM nc_invoices WHERE bill_run_id = ? AND status <> 'discarded' ORDER BY number, id", id)
  const documents = []
  for (const invoice of invoices) {
    const lines = await all(env, 'SELECT seq, kind, description, quantity, unit_amount, amount_cents, taxable, price_id, meter_id, period_start, period_end, evidence_json FROM nc_invoice_lines WHERE invoice_id = ? ORDER BY seq', invoice.id)
    const audit = await all(env, 'SELECT at, actor, action, detail FROM nc_audit WHERE subject = ? ORDER BY seq', invoice.id)
    documents.push({
      id: invoice.id,...await metadataFor(env,'invoice',invoice.id), number: invoice.number, status: invoice.status, customer: invoice.customer_id, subscription: invoice.subscription_id, period: { start: invoice.period_start, end: invoice.period_end },
      issueDate: invoice.issue_date, dueDate: invoice.due_date, taxDestinationState: invoice.tax_destination_state, billingEntityId: invoice.billing_entity_id, currency: invoice.currency, subtotalCents: invoice.subtotal_cents, taxCents: invoice.tax_cents, totalCents: invoice.total_cents,
      calculation: parseJson(invoice.calculation_json, {}), comparison: parseJson(invoice.comparison_json, {}), exceptions: parseJson(invoice.exceptions_json, []),
      approval: { fingerprint: invoice.approved_fingerprint, by: invoice.approved_by, at: invoice.approved_at }, issued: { by: invoice.issued_by, at: invoice.issued_at },
      lines: lines.map(line => ({ ...line, evidence: parseJson(line.evidence_json, {}), evidence_json: undefined })), audit: audit.map(event => ({ ...event, detail: parseJson(event.detail, {}) })),
    })
  }
  const body = JSON.stringify({ format: 'nectar-bill-run-1', run: { ...run, summary: parseJson(run.summary_json, {}), summary_json: undefined }, invoices: documents }, null, 2)
  return file(body, `nectar-bill-run-${run.period}.json`, 'application/json; charset=utf-8')
}

export { entitlements, explainEntitlement } from './entitlements'

/** What was added to a customer's account and is on no issued invoice yet: money a company would forget when it leaves. */
const unbilledCharges = async (env: Bindings, customer: string) => (await all(env, `SELECT id,subscription_id,effective_date,description,quantity,amount_cents,currency,taxable FROM nc_charges
    WHERE customer_id=? AND NOT ${RETIRED_CHARGE} AND NOT EXISTS(SELECT 1 FROM nc_invoices i WHERE i.id=nc_charges.invoice_id AND i.status='issued') ORDER BY effective_date,id`, customer))
  .map(({ amount_cents, taxable, ...row }) => ({ ...row, amount: plainMoney(amount_cents), taxable: !!taxable }))

/** Customer custody export, including every note and mention delivery outcome. */
export async function customersCsv(env: Bindings, actor: Actor,url?:URL) {
  requireCapability(actor, 'export')
  requireRead(actor, 'customers')
  const filter=metadataPredicate('customer','c.id',url?metadataFilter(url):null)
  const customers = await all(env, `SELECT c.id,c.external_id,c.name,c.billing_email,c.address FROM nc_customers c WHERE c.erased_at IS NULL AND ${filter.sql} ORDER BY c.external_id`,...filter.params)
  const matches = await filterCustomerSearch(env, actor, customers, url)
  const rows = await Promise.all(matches.map(async c => [c.id,c.external_id,c.name,c.billing_email,c.address,JSON.stringify(await customerNotes(env,c.id,actor)),JSON.stringify((await metadataFor(env,'customer',c.id)).metadata),JSON.stringify(await customerHistory(env,actor,c.id)),JSON.stringify(canRead(actor,'invoices') ? await invoiceDisputeRecords(env,'customer',c.id) : []),
    JSON.stringify(await all(env,'SELECT name,email,role FROM nc_contacts WHERE customer_id=? ORDER BY created_at,id',c.id)),canRead(actor,'invoices') ? JSON.stringify(await unbilledCharges(env,c.id)) : '']))
  return file(csv(['customer_id','external_id','name','billing_email','address','notes_json','metadata_json','incumbent_history_json','invoice_disputes_json','contacts_json','charges_not_billed_json'], rows), 'nectar-customers.csv', 'text/csv; charset=utf-8')
}
