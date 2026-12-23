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
import { all, insist, one, parseJson, readsTogether, type Row } from './core'
import { metadataFor,withMetadata } from './metadata'
import { metadataFilter,metadataPredicate } from './metadata-query'
import { customerNotes } from './note-records'
import { plainMoney } from './decimal'
import { contractsFor,contractBurnDown } from './contract-terms'
import { lifecycleHistory, lifecycleIntervals } from './lifecycle-records'
import { blockedAt } from './lifecycle-math'
import { isDate, today } from './dates'
import { filterCustomerSearch } from './customers'
import { paymentFacts, type PaymentFacts } from './payment-matching'
import { UNALLOCATED_SQL } from './receivables'
import { GRANT_REMAINING_SQL } from './balance'

const cell = (value: unknown) => {
  const text = value === null || value === undefined ? '' : String(value)
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}
const csv = (header: string[], rows: unknown[][]) => [header, ...rows].map(row => row.map(cell).join(',')).join('\r\n') + '\r\n'

const file = (body: string, name: string, type: string) => new Response(body, { headers: { 'content-type': type, 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } })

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
  const rows = await all(env, `SELECT s.id, s.external_id, c.external_id AS customer, s.anchor_day, s.start_date, s.trial_end, s.end_date, s.billing_mode, s.cutover_start, s.provider_ref, pr.code AS product, p.version, p.kind, p.unit_amount, i.quantity, i.effective_from, i.effective_to,
    p.currency, p.nickname, p.provider_ref AS price_provider_ref, COALESCE(v.interval_unit, p.billing_interval) AS interval_unit, COALESCE(v.interval_count, 1) AS interval_count, COALESCE(v.billing_timing, 'arrears') AS billing_timing,
    s.provider_collection, s.billing_anchor_date, s.trial_payment,
    (SELECT MAX(l.period_end) FROM nc_invoice_lines l JOIN nc_invoices n ON n.id = l.invoice_id WHERE n.subscription_id = s.id AND n.status = 'issued' AND l.price_id = p.id AND json_extract(l.evidence_json, '$.item') = i.id) AS billed_through,
    (SELECT json_group_array(json(d.term)) FROM (SELECT json_object('kind', a.kind, 'value', a.value, 'price', a.price_id, 'item', a.item_id, 'from', a.effective_from, 'to', a.effective_to, 'note', a.note) AS term FROM nc_amendments a WHERE a.subscription_id = s.id AND a.status = 'approved'
      UNION ALL SELECT json_object('kind', 'discount_amount', 'value', t.value, 'prices', json(t.price_ids_json), 'from', t.effective_from, 'duration', t.duration, 'months', t.months, 'note', t.note) FROM nc_coupon_amount_terms t WHERE t.subscription_id = s.id) d) AS discounts_json
    FROM nc_subscriptions s JOIN nc_customers c ON c.id = s.customer_id JOIN nc_items i ON i.subscription_id = s.id JOIN nc_prices p ON p.id = i.price_id JOIN nc_products pr ON pr.id = p.product_id LEFT JOIN nc_price_intervals v ON v.price_id = p.id WHERE c.erased_at IS NULL AND ${filter.sql} ORDER BY c.external_id, s.id, i.effective_from`,...filter.params)
  const together=readsTogether(env)
  const meta: Row[]=await Promise.all((await withMetadata(together,'subscription',rows)).map(async r=>({...r,renewal:await termRecords(together,actor,r.id),lifecycle:await lifecycleHistory(together,r.id),contracts:await contractsFor(together,r.id),burnDown:await contractBurnDown(together,r.id)})))
  return file(csv(['subscription_id', 'subscription_external_id', 'customer_external_id', 'anchor_day', 'start_date', 'trial_end', 'end_date', 'billing_mode', 'cutover_start', 'provider_ref', 'product', 'price_version', 'price_kind', 'unit_amount', 'quantity', 'item_from', 'item_to','metadata_json','lifecycle_json','contracts_json','commitment_burn_down_json','renewal_json','currency','price_nickname','price_provider_ref','billing_interval','billing_interval_count','billing_timing','collection','billing_anchor_date','billed_through','discounts_json','bill_day','trial_payment'],
    meta.map(r => [r.id, r.external_id, r.customer, r.anchor_day, r.start_date, r.trial_end, r.end_date, r.billing_mode, r.cutover_start, r.provider_ref, r.product, r.version, r.kind, r.unit_amount, r.quantity, r.effective_from, r.effective_to,JSON.stringify(r.metadata),JSON.stringify(r.lifecycle),JSON.stringify(r.contracts),JSON.stringify(r.burnDown),JSON.stringify(r.renewal),r.currency,r.nickname,r.price_provider_ref,r.interval_unit,r.interval_count,r.billing_timing,r.provider_collection,r.billing_anchor_date,r.billed_through,r.discounts_json,r.billing_anchor_date ? Number(r.billing_anchor_date.slice(8)) : r.anchor_day,r.trial_payment])), 'nectar-subscriptions.csv', 'text/csv; charset=utf-8')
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

/** Every payment, the invoices it settled and what went back, for the books or the next biller. */
export async function paymentsCsv(env: Bindings, actor: Actor) {
  requireCapability(actor, 'export')
  requireRead(actor, 'payments')
  requireRead(actor, 'invoices')
  const rows = await all(env, `SELECT p.id, c.external_id, c.name, p.received_on, p.method, p.reference, p.amount_cents, p.currency, ${UNALLOCATED_SQL} AS unallocated FROM nc_payments p JOIN nc_customers c ON c.id = p.customer_id WHERE c.erased_at IS NULL ORDER BY p.received_on, p.recorded_at, p.id`)
  const ids = rows.map(row => row.id as string), facts = new Map<string, PaymentFacts>()
  for (let from = 0; from < ids.length; from += 1000) for (const [id, fact] of await paymentFacts(env, ids.slice(from, from + 1000))) facts.set(id, fact)
  return file(csv(['payment_id', 'customer_external_id', 'customer', 'received_on', 'method', 'reference', 'amount', 'currency', 'unallocated', 'invoices_json', 'returned_json'],
    rows.map(r => [r.id, r.external_id, r.name, r.received_on, r.method, r.reference, plainMoney(r.amount_cents), r.currency, plainMoney(r.unallocated),
      JSON.stringify(facts.get(r.id)!.allocations.map(a => ({ number: a.invoice_number, amount: plainMoney(a.amount_cents) }))),
      JSON.stringify(facts.get(r.id)!.refunds.map(b => ({ kind: b.kind, date: b.date, reference: b.reference, amount: plainMoney(b.amount_cents) })))])), 'nectar-payments.csv', 'text/csv; charset=utf-8')
}

/** Customer custody export, including every note and mention delivery outcome. */
export async function customersCsv(env: Bindings, actor: Actor,url?:URL) {
  requireCapability(actor, 'export')
  requireRead(actor, 'customers')
  const filter=metadataPredicate('customer','c.id',url?metadataFilter(url):null)
  // The next biller charges the same saved card through Stripe's own customer, on the terms agreed with this one.
  const linked = canRead(actor, 'payments') ? `(SELECT json_group_array(json_object('account',b.account_ref,'customer',b.stripe_customer_ref)) FROM nc_stripe_customer_bindings b WHERE b.customer_id=c.id)` : `'[]'`
  // Credit a customer still has comes off their next bill, whoever sends it.
  const credit = canRead(actor, 'payments') ? `(SELECT COALESCE(SUM(${GRANT_REMAINING_SQL}),0) FROM nc_balance_entries g WHERE g.kind='goodwill' AND g.customer_id=c.id)` : 'NULL'
  const { payment_terms_days: usualTerms } = await requireBusiness(env)
  const customers = await all(env, `SELECT c.id,c.external_id,c.name,c.billing_email,c.address,c.language,COALESCE(json_extract(c.invoice_settings_json,'$.paymentTermsDays'),${Number(usualTerms)}) AS terms,json_extract(c.invoice_settings_json,'$.poNumber') AS po,${linked} AS linked,${credit} AS credit FROM nc_customers c WHERE c.erased_at IS NULL AND ${filter.sql} ORDER BY c.external_id`,...filter.params)
  const matches = await filterCustomerSearch(env, actor, customers, url), together = readsTogether(env)
  const rows = await Promise.all(matches.map(async c => [c.id,c.external_id,c.name,c.billing_email,c.address,JSON.stringify(await customerNotes(together,c.id,actor)),JSON.stringify((await metadataFor(together,'customer',c.id)).metadata),JSON.stringify(await customerHistory(together,actor,c.id)),JSON.stringify(canRead(actor,'invoices') ? await invoiceDisputeRecords(together,'customer',c.id) : []),c.language,c.terms,c.po,c.linked,c.credit === null ? '' : plainMoney(c.credit)]))
  return file(csv(['customer_id','external_id','name','billing_email','address','notes_json','metadata_json','incumbent_history_json','invoice_disputes_json','language','payment_terms_days','purchase_order','stripe_customers_json','goodwill_credit'], rows), 'nectar-customers.csv', 'text/csv; charset=utf-8')
}
