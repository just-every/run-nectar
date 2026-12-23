import { clockInstant } from './clock'
import { carriedUsageCredits,usageCreditApplicationLines } from './usage-correction-records'
// A standalone invoice uses the same immutable lines, approval, numbering and
// receivables ledger as subscription invoices, without inventing a subscription.
import type { Bindings } from '../auth.server'
import { actorLabel, requireCapability, type Actor } from './actor'
import { requireBusiness, type Business } from './business'
import { certificateBasis } from './certificates'
import { all, commit, fingerprint, guard, insist, newId, now, one, stmt, type Row } from './core'
import { addDays, requireDate, today } from './dates'
import type { Input } from './input'
import { invoiceTotals } from './invoice-tax'
import { CHARGE_RATING_VERSION, chargeLines } from './charge-lines'
import { invoiceContent, type InvoiceContent } from './invoice-content'
import { chargeInput } from './one-time-charges'
import { billingCurrency, assertSameCurrency, customerCurrencyGuard } from './currency'
import { declaredTax } from './tax-input'

export async function manualCalculation(env: Bindings, b: Business, customerId: string, ids: string[], date: string, dueDate?: string) {
  const customer = await one(env, 'SELECT * FROM nc_customers WHERE id=?', customerId)
  insist(customer, 'customer_not_found', 404)
  const rows = await all(env, `SELECT * FROM nc_charges WHERE customer_id=? AND invoice_id IS NULL
    AND json_extract(pricing_evidence_json,'$.rampCatchUpProposal') IS NULL AND id IN (${ids.map(() => '?').join(',')}) ORDER BY effective_date,id`, customerId, ...ids)
  insist(rows.length === ids.length, 'charges_already_billed_or_missing', 409)
  return await chargeCalculation(env, b, customer, rows, date, await invoiceContent(env, b, customerId), dueDate)
}

/** The tax a buyer signed for one bill, when these are exactly that bill's charges. */
function signedTax(charges: ReturnType<typeof chargeInput>[]) {
  const evidence = charges.map(charge => charge.evidence as Row), first = evidence[0]?.signedTax
  return first && first.lines === charges.length && evidence.every(e => e.signedTax && e.callerReference === evidence[0].callerReference) ? { rate: first.rate as string, amountCents: first.amountCents as number } : null
}

/** What the buyer signed about tax in words, when every charge carries the same. */
function taxNote(charges: ReturnType<typeof chargeInput>[]) {
  const notes = new Set(charges.map(charge => (charge.evidence as Row).taxNote as string | undefined))
  return notes.size === 1 ? [...notes][0] : undefined
}

/** Rates charge rows for one customer row. Neither row needs to be saved yet. */
export async function chargeCalculation(env: Bindings, b: Business, customer: Row, rows: Row[], date: string, content: InvoiceContent, dueDate?: string) {
  // A stated due date replaces the payment terms, so the document never names both.
  const customerId = customer.id
  for (const row of rows) assertSameCurrency(customer.currency, row.currency)
  insist(rows.every(row => row.effective_date <= date), 'charge_in_future')
  const certificate = await certificateBasis(env, customerId, b, { start: date, end: addDays(date, 1) })
  const charges = rows.map(chargeInput), signed = signedTax(charges), note = taxNote(charges)
  const tax = { ...declaredTax(b, customer), exempt: certificate?.exempt ?? !!customer.tax_exempt, exemptRef: certificate?.exemptRef ?? customer.tax_exempt_ref, ...(certificate ? { certificate: certificate.certificate, exception: certificate.exception } : {}), ...(signed ? { signed } : {}), ...(note ? { note } : {}) }
  const lines = chargeLines(charges),usageCredits=await carriedUsageCredits(env,customerId)
  const input = { ...(usageCredits.length?{usageCredits}:{}),version: CHARGE_RATING_VERSION, currency: billingCurrency(customer.currency), customer: customerId, date, ...(dueDate ? { dueDate } : {}), charges, tax, invoiceContent: dueDate ? { ...content, paymentTermsDays: 0 } : content }
  const totals = invoiceTotals(tax, lines)
  if (input.invoiceContent.poRequired && !input.invoiceContent.poNumber) totals.exceptions.push({ code: 'po_required', message: 'A purchase order number is required before this invoice can be approved or issued.' })
  return { input, rating: { ...totals, lines:[...lines,...usageCreditApplicationLines(usageCredits,totals.totalCents,{start:date,end:addDays(date,1)})], consumedEvents: [] }, fingerprint: await fingerprint(input) }
}

export async function prepareManualInvoice(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'records')
  const b = await requireBusiness(env), date = requireDate(input.text('service_date', { max: 10 }), 'service_date')
  insist(date <= today(b.timezone,clockInstant(env)), 'service_date_in_future')
  const customer = input.text('customer', { max: 100 }), ids = input.list('charges')
  insist(ids.length > 0 && ids.length <= 20 && new Set(ids).size === ids.length, 'charges_required')
  const due = input.has('due_date') ? requireDate(input.text('due_date', { max: 10 }), 'due_date') : undefined
  insist(!due || due >= date, 'due_date_before_service_date')
  const calculation = await manualCalculation(env, b, customer, ids, date, due), invoice = newId()
  const draft = manualInvoiceStatements(env, actor, calculation, invoice)
  await commit(env, [
    customerCurrencyGuard(env, customer, calculation.input.currency),
    ...ids.map(id => guard(env, 'charges_already_billed_or_missing', 'EXISTS(SELECT 1 FROM nc_charges WHERE id=? AND invoice_id IS NULL AND customer_id=?)', id, customer)),
    ...draft.statements,
  ], draft.audit)
  return { id: invoice, run: draft.run }
}

export const manualCalculationJson = ({ input, rating, fingerprint }: Awaited<ReturnType<typeof chargeCalculation>>) =>
  JSON.stringify({ version: CHARGE_RATING_VERSION, fingerprint, tax: rating.tax, consumedEvents: [], inputs: input })

/** The draft invoice and its own run. The charge and customer rows must exist by the time these statements run. */
export function manualInvoiceStatements(env: Bindings, actor: Actor, calculation: Awaited<ReturnType<typeof manualCalculation>>, invoice: string) {
  const { rating, fingerprint: basis } = calculation, { customer, date } = calculation.input
  const run = newId(), at = now()
  const summary = { invoices: 1, shadow: 0, currency: calculation.input.currency, totals: { subtotal: rating.subtotalCents, tax: rating.taxCents, total: rating.totalCents }, exceptions: Object.fromEntries(rating.exceptions.map(e => [e.code, 1])), previous: null, skipped: [], open: [], manual: true }
  return { run, statements: [
    stmt(env, "INSERT INTO nc_bill_runs (id,period,cutoff_at,calc_version,status,summary_json,created_by,created_at,kind) VALUES (?,?,?,?,'draft',?,?,?,'manual')", run, date.slice(0, 7), at, CHARGE_RATING_VERSION, JSON.stringify(summary), actorLabel(actor), at),
    stmt(env, "INSERT INTO nc_invoices (id,bill_run_id,customer_id,subscription_id,invoice_kind,period_start,period_end,status,subtotal_cents,tax_cents,total_cents,currency,calc_version,source_fingerprint,calculation_json,comparison_json,exceptions_json,created_at) VALUES (?,?,?,NULL,'manual',?,?,'draft',?,?,?,?,?,?,?,?, ?,?)", invoice, run, customer, date, addDays(date, 1), rating.subtotalCents, rating.taxCents, rating.totalCents, calculation.input.currency, CHARGE_RATING_VERSION, basis, manualCalculationJson(calculation), '{}', JSON.stringify(rating.exceptions), at),
    ...rating.lines.map((line, index) => stmt(env, 'INSERT INTO nc_invoice_lines (id,invoice_id,seq,kind,description,quantity,unit_amount,amount_cents,taxable,price_id,meter_id,period_start,period_end,evidence_json) VALUES (?,?,?,?,?,?,?,?,?,?,NULL,?,?,?)', newId(), invoice, index + 1, line.kind, line.description, line.quantity, line.unitAmount, line.amountCents, line.taxable ? 1 : 0, line.priceId, line.periodStart, line.periodEnd, JSON.stringify(line.evidence))),
  ], audit: { actor: actorLabel(actor), action: 'invoice.manual', subject: invoice, detail: { customer, charges: calculation.input.charges.map(c => c.id), fingerprint: basis } } }
}
