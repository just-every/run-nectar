import { invoiceDeliveryStatus, invoiceEmailHistory, invoicePaid, reserveIssuedInvoice } from './invoice-delivery'
import { issuedBy } from './portal-data'
import { billedTo } from './bill-to'
import { heldCreditCents, readHeldMoney } from './held-credit'
import { transferInstructionIssue } from './transfer-instructions'
import { invoiceRefunds } from './invoice-refunds'
import { arrivedFrom } from './bank-reference'
import { paymentMoves } from './payment-moves'
import { currencyRecord } from './currency-rates'
import { planChangeInvoiceFingerprint } from './plan-changes'
import { consolidationCalculation,hierarchyPreIssue,hierarchyIssueStatements } from './hierarchies'
import { writeOffsFor } from './write-offs'
import { automaticCredit, automaticCreditCustomers, issueApplicationStatements } from './balance'
import { sharedCreditNotes } from './shared-credit-custody'
import { prepaidIssueStatements } from './prepaid-issue'
import { prepaidPurchaseCalculation, prepaidPurchaseIssueStatements } from './prepaid-purchase'
import { billingWindowsForMonth,currentBillingWindow,dueInMonth } from './billing-plan'
import { billingComponentClaimStatements } from './billing-components'
import type { BillingWindow } from './billing-calendar'
import { invoiceContent } from './invoice-content'
import { canonical } from './core'
import { DEBIT_HOLD, draftExceptions, RE_ADDED_VOIDS } from './staged-usage'
import { carriedUsageCredits, usageCreditAllocations } from './usage-correction-records'
import { fingerprint as correctionFingerprint } from './core'
import { invoiceNumberAllocation } from './invoice-numbering'
import { revenueIssueStatements } from './revenue-records'
import { clockInstant } from './clock'
import { cancellationApproval } from './lifecycle-approval'
import { metadataFor,withMetadata } from './metadata'
import { alertStatements } from './notifications'
import { deliverAlerts } from './notification-mail'
// Flows 9 and 10: a bill run drafts one invoice per subscription period that
// started in the chosen month and has ended, compares each with the previous
// period (and with the previous biller's invoice when one was moved in), and
// lists exceptions. A person approves exact drafts; finalising numbers and
// issues only approved invoices whose recorded inputs still match.
import type { Bindings } from '../auth.server'
import { can, canRead, requireRead, actorLabel, requireCapability, requireMember, type Actor } from './actor'
import { requireBusiness, taxReady, type Business } from './business'
import { all, commit, fingerprint as hashInputs, guard, insist, newId, now, one, parseJson, readsTogether, stmt, type Row } from './core'
import { addDays, isMonth, periodStartingIn, requireDate, today, zonedStart } from './dates'
import { rated } from './inputs'
import { manualCalculation } from './manual-invoices'
import { issueCardPayment } from './card-payments'
import { givenLastDay } from './credit-given'
import { creditPolicy, creditRequests } from './credit-policy'
import { reconciliationFor } from './reconciliation'
import { RATING_VERSION, type Exception, type Rating, type RatingInput } from './rating'
import { Input } from './input'
import { automaticCharge } from './charge-review'
import { queryBudget } from './query-budget'
import { compareChargebeeInvoice } from './movein/chargebee-comparison'

/** Exceptions that hold an invoice until a person has resolved them. */
export const BLOCKING = new Set([DEBIT_HOLD.code,'historical_usage_correction','usage_correction_pending','po_required','tax_undeclared', 'exemption_certificate', 'negative_total', 'usage_reconciliation','commitment_prior_periods','metric_late_correction','metric_duplicate_selection','metric_negative_quantity'])

interface Draft { sub: Row; period: { start: string; end: string }; rating: Rating; fingerprint: string; input: { version: string;currency?:string }; comparison: Row; exceptions: Exception[] }

async function incumbentComparison(env: Bindings, sub: Row, period: { start: string; end: string }, rating: Rating, window?: BillingWindow): Promise<Row | null> {
  if (!sub.provider_ref) return null
  if (sub.created_by === 'import:chargebee') {
    const invoices = await all(env, `SELECT i.* FROM nc_incumbent_invoices i
      WHERE i.provider = 'chargebee' AND i.document_kind = 'invoice' AND i.customer_id = ?
        AND (i.subscription_id = ? OR (i.subscription_id IS NULL AND EXISTS (
          SELECT 1 FROM json_each(i.lines_json) line WHERE json_extract(line.value, '$.subscription_ref') = ?
        )))`, sub.customer_id, sub.id, sub.provider_ref)
    return compareChargebeeInvoice(env, invoices, period, rating)
  }
  const invoices = await all(env, "SELECT * FROM nc_incumbent_invoices WHERE document_kind='invoice' AND status<>'void' AND subscription_id = ?", sub.id)
  const refs = new Map((await all(env, 'SELECT id, provider_ref FROM nc_prices WHERE provider_ref IS NOT NULL')).map(row => [row.id, row.provider_ref]))
  const captured = invoices.flatMap(invoice => parseJson<Row[]>(invoice.lines_json, []).map((line): Row => ({ ...line, invoice: invoice.number || invoice.provider_ref, source: invoice })))
  // Stripe renews at an instant and Nectar on a date, so near midnight a clock
  // change puts Stripe's day beside Nectar's. Days that close cannot be two periods, except where every day is one.
  const beside = (date: string) => period.end > addDays(period.start, 3) ? [date, addDays(date, -1), addDays(date, 1)] : [date]
  const starts = beside(period.start).find(date => captured.some(line => line.period_start === date))
  let lines = captured.filter(line => line.period_start === starts)
  if (window) {
    // One bill can carry the coming period's fixed charges beside the last
    // period's usage. The invoice that bills any of these services is compared whole.
    const prices = new Map((await all(env, 'SELECT id, price_id FROM nc_items WHERE subscription_id = ?', sub.id)).map(row => [row.id, refs.get(row.price_id)]))
    const billed = new Set(window.components.flatMap(component => beside(component.from).map(date => `${prices.get(component.itemId)}:${date}`)))
    const same = new Set(captured.filter(line => !line.proration && billed.has(`${line.price_ref}:${line.period_start}`)).map(line => line.source))
    lines = captured.filter(line => same.has(line.source))
  }
  if (!lines.length) return { found: false }
  const ours = new Map<string, number>(), theirs = new Map<string, number>()
  for (const line of rating.lines) {
    const key = line.priceId ? refs.get(line.priceId) ?? line.priceId : line.kind
    ours.set(key, (ours.get(key) ?? 0) + line.amountCents)
  }
  for (const line of lines) theirs.set(line.price_ref ?? line.kind ?? 'other', (theirs.get(line.price_ref ?? line.kind ?? 'other') ?? 0) + line.amount_cents)
  const keys = [...new Set([...ours.keys(), ...theirs.keys()])].sort()
  const rows = keys.map(key => ({ price: key, nectarCents: ours.get(key) ?? 0, incumbentCents: theirs.get(key) ?? 0 })).filter(row => row.nectarCents !== 0 || row.incumbentCents !== 0)
  const incumbentTotal = lines.reduce((sum, line) => sum + line.amount_cents, 0)
  // Reconciled compares charges before tax. Tax stands beside it, where the captured invoices state it.
  const sources = [...new Set(lines.map(line => line.source as Row))]
  const taxed = sources.every(invoice => { const source = parseJson<Row>(invoice.source_json, {}); return [source.total_taxes, source.total_tax_amounts, source.tax].some(value => value !== undefined && value !== null) })
  const incumbentTax = sources.reduce((sum, invoice) => sum + invoice.tax_cents, 0)
  return { found: true, invoices: [...new Set(lines.map(line => line.invoice))], rows, incumbentSubtotalCents: incumbentTotal, nectarSubtotalCents: rating.subtotalCents, ...(taxed ? { incumbentTaxCents: incumbentTax, nectarTaxCents: rating.taxCents } : {}),
    reconciled: rows.every(row => row.nectarCents === row.incumbentCents) }
}

async function reconciledRating(env: Bindings, business: Business, subscription: string, period: { start: string; end: string },window?:BillingWindow) {
  const result = await rated(env, business, subscription, period,undefined,window)
  const selectedMeters = window ? new Set(result.input.items.filter(item => window.components.some(component => component.itemId === item.id)).flatMap(item => { const price=result.input.prices[item.priceId]; return price.kind==='unit' ? [price.metric?.sourceId ?? price.meterId!] : [] })) : undefined
  const reconciliation = selectedMeters?.size===0 ? [] : await reconciliationFor(env, subscription, period, business.timezone, result.input.events, selectedMeters)
  if (!reconciliation.length) return result
  const input = { ...result.input, reconciliation }
  const exceptions = reconciliation.filter(row => row.mismatch && !row.acknowledged).map(row => ({
    code: 'usage_reconciliation', message: `${row.day} · ${row.meter}: source expects ${row.expectedCount} events / ${row.expectedQuantity}; ingested ${row.actualCount} / ${row.actualQuantity} (difference ${row.countDifference} events / ${row.quantityDifference}). Resolve or acknowledge before issue.`, detail: row,
  }))
  return { input, rating: { ...result.rating, exceptions: [...result.rating.exceptions, ...exceptions] }, fingerprint: await hashInputs(input) }
}

/** A metered price in effect for the period, with nothing recorded to bill it on. */
export function missesUsage(input: Pick<RatingInput, 'items' | 'prices'>, rating: Rating, period: { start: string; end: string }, window?: BillingWindow) {
  return input.items.some(item => input.prices[item.priceId]?.kind === 'unit' && (!window || window.components.some(component => component.itemId === item.id)) && item.from < period.end && (item.to ?? '9999') > period.start)
    && !rating.lines.some(line => ['usage', 'overage', 'metric_usage', 'trial_usage', 'paused_usage'].includes(line.kind))
}

export async function draftFor(env: Bindings, business: Business, sub: Row, period: { start: string; end: string },window?:BillingWindow): Promise<Draft> {
  const { rating, fingerprint, input } = await reconciledRating(env, business, sub.id, period,window)
  const exceptions = [...rating.exceptions]
  const previous = await one(env, "SELECT number, period_start, total_cents, subtotal_cents FROM nc_invoices WHERE subscription_id = ? AND status = 'issued' AND period_start < ? ORDER BY period_start DESC LIMIT 1", sub.id, period.start)
  const incumbent = await incumbentComparison(env, sub, period, rating, window)
  if (missesUsage(input, rating, period, window)) exceptions.push({ code: 'missing_usage', message: 'This subscription has a metered price but no usage was recorded for the period. Check the usage feed before approving.' })
  if (!sub.billing_email) exceptions.push({ code: 'no_billing_email', message: 'The customer has no billing email.' })
  // A person who approved more seats or another plan since the last invoice has seen this amount. Usage, discounts and credits are still questioned.
  const agreed = !!previous && rating.lines.every(line => line.priceId && line.amountCents >= 0 && ['flat', 'seat'].includes(input.prices[line.priceId]?.kind))
    && !!await one(env, "SELECT 1 FROM nc_changes WHERE subscription_id=? AND status='approved' AND effective_date>? AND effective_date<=? LIMIT 1", sub.id, previous.period_start, period.start)
  if (previous && previous.subtotal_cents > 0 && !agreed && Math.abs(rating.subtotalCents - previous.subtotal_cents) * 4 > previous.subtotal_cents) exceptions.push({ code: 'large_change', message: `The subtotal changed by more than a quarter from invoice ${previous.number}.` })
  if (incumbent?.found && !incumbent.reconciled) exceptions.push({ code: 'incumbent_mismatch', message: 'Nectar does not agree with the previous biller for this period; reconcile each price before cutover.' })
  const comparison = { previous: previous ? { number: previous.number, periodStart: previous.period_start, subtotalCents: previous.subtotal_cents, totalCents: previous.total_cents, deltaCents: rating.subtotalCents - previous.subtotal_cents } : null, incumbent }
  return { sub, period, rating, fingerprint, input, comparison, exceptions }
}

async function rateBillRun(env: Bindings, business: Business, month: string, day: string) {
  const subs = await all(env, 'SELECT s.*, c.name AS customer_name, c.billing_email FROM nc_subscriptions s JOIN nc_customers c ON c.id = s.customer_id WHERE c.erased_at IS NULL ORDER BY c.name, s.created_at')
  // Subscriptions are rated side by side, a hundred at a time, so a run stays within one request's database queries.
  const together = readsTogether(env)
  const rateOne = async (sub: Row) => {
    const windows = await billingWindowsForMonth(together, sub, month), start = periodStartingIn(sub.anchor_day, month).start
    const taken = windows ? undefined : (await one(together, `SELECT 'already consolidated' AS why,0 AS n FROM nc_hierarchy_consumed WHERE subscription_id=?1 AND period_start=?2
      UNION ALL SELECT 'already invoiced',1 FROM nc_invoices WHERE subscription_id=?1 AND invoice_kind='recurring' AND period_start=?2 AND status='issued' ORDER BY n LIMIT 1`, sub.id, start))?.why
    const found = dueInMonth(sub, month, day, windows, taken), who = { subscription: sub.id, customer: sub.customer_name }, drafts: Draft[] = []
    for (const { period, window } of found.due) drafts.push(await draftFor(together, business, sub, period, window))
    return { drafts, skipped: found.skipped ? [{ ...who, reason: found.skipped }] : [], open: found.open.map(row => ({ ...who, periodEnd: row.period.end, ...(row.window ? { dueDate: row.dueDate } : {}), ...(sub.billing_mode === 'shadow' ? { shadow: true } : {}) })) }
  }
  const results: Awaited<ReturnType<typeof rateOne>>[] = []
  for (let at = 0; at < subs.length; at += 100) results.push(...await Promise.all(subs.slice(at, at + 100).map(rateOne)))
  return { drafts: results.flatMap(row => row.drafts), skipped: results.flatMap(row => row.skipped), open: results.flatMap(row => row.open) }
}

/** Estimates the live invoices eligible on the scheduled day using the records available now. */
export async function previewBillRun(env: Bindings, business: Business, month: string, day: string) {
  const { drafts } = await rateBillRun(env, business, month, day)
  return drafts.filter(draft => draft.sub.billing_mode === 'live').map(draft => ({
    customer: draft.sub.customer_id as string,
    period: draft.period,
    totalCents: draft.rating.totalCents,
    currency: draft.input.currency ?? 'USD',
    exceptions: [...new Set(draft.exceptions.map(exception => exception.code))],
  }))
}

/** Prepares (or prepares again) the draft run for a month. Earlier drafts for that month are discarded, never edited. */
export async function prepareRun(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'records')
  const business = await requireBusiness(env)
  const month = input.text('period', { max: 7 })
  insist(isMonth(month), 'invalid_period')
  const day = today(business.timezone,clockInstant(env))
  const { drafts, skipped, open } = await rateBillRun(env, business, month, day)
  const previousRun = await one(env, "SELECT id, period, summary_json FROM nc_bill_runs WHERE status = 'finalised' AND kind = 'recurring' AND period < ? ORDER BY period DESC, finalised_at DESC LIMIT 1", month)
  // A shadow draft is the previous biller's money: comparing it never adds it to this month's bill.
  const totals = drafts.filter(draft => draft.sub.billing_mode === 'live').reduce((sum, draft) => ({ subtotal: sum.subtotal + draft.rating.subtotalCents, tax: sum.tax + draft.rating.taxCents, total: sum.total + draft.rating.totalCents }), { subtotal: 0, tax: 0, total: 0 })
  const exceptionCounts: Record<string, number> = {}
  for (const draft of drafts) for (const exception of draft.exceptions) exceptionCounts[exception.code] = (exceptionCounts[exception.code] ?? 0) + 1
  const totalsByCurrency:Record<string,{subtotal:number;tax:number;total:number}>={}
  for(const draft of drafts.filter(d=>d.sub.billing_mode==='live')){const currency=draft.input.currency??'USD',t=totalsByCurrency[currency]??{subtotal:0,tax:0,total:0};t.subtotal+=draft.rating.subtotalCents;t.tax+=draft.rating.taxCents;t.total+=draft.rating.totalCents;totalsByCurrency[currency]=t}
  const currencies=Object.keys(totalsByCurrency),runCurrency=currencies.length>1?'mixed':currencies[0]??'USD'
  const summary = {
    ...(runCurrency==='USD'?{}:{currency:runCurrency,totalsByCurrency}),
    invoices: drafts.filter(d => d.sub.billing_mode === 'live').length, shadow: drafts.filter(d => d.sub.billing_mode === 'shadow').length, totals:runCurrency==='mixed'?null:totals, exceptions: exceptionCounts, skipped, open,
    previous: previousRun ? { run: previousRun.id, period: previousRun.period, ...(parseJson<Row>(previousRun.summary_json, {}).currency?{currency:parseJson<Row>(previousRun.summary_json, {}).currency}:{}), totals: parseJson<Row>(previousRun.summary_json, {}).totals ?? null } : null,
  }
  const runVersion = drafts.find(draft => draft.input.version !== RATING_VERSION)?.input.version ?? RATING_VERSION
  const runId = newId(), at = now(), statements: D1PreparedStatement[] = []
  const prior = await one(env, "SELECT id FROM nc_bill_runs WHERE period = ? AND kind = 'recurring' AND status = 'draft'", month)
  // Erasure freezes even unfinished invoices. Close their run without writing to them.
  // A run with issued invoices closes as finalised so those invoices stay in its history.
  if (prior) statements.push(
    stmt(env, `UPDATE nc_invoices SET status = 'discarded'
      WHERE bill_run_id = ? AND status IN ('draft', 'shadow', 'approved')
        AND EXISTS (SELECT 1 FROM nc_subscriptions s JOIN nc_customers c ON c.id = s.customer_id
          WHERE s.id = nc_invoices.subscription_id AND c.id = nc_invoices.customer_id AND c.erased_at IS NULL)`, prior.id),
    stmt(env, "UPDATE nc_bill_runs SET status = CASE WHEN EXISTS(SELECT 1 FROM nc_invoices WHERE bill_run_id = ?1 AND status = 'issued') THEN 'finalised' ELSE 'discarded' END WHERE id = ?1 AND status = 'draft'", prior.id))
  statements.push(stmt(env, "INSERT INTO nc_bill_runs (id, period, cutoff_at, calc_version, status, summary_json, created_by, created_at) VALUES (?, ?, ?, ?, 'draft', ?, ?, ?)", runId, month, at, runVersion, JSON.stringify(summary), actorLabel(actor), at))
  for (const draft of drafts) {
    const invoiceId = newId()
    statements.push(stmt(env, `INSERT INTO nc_invoices (id, bill_run_id, customer_id, subscription_id, period_start, period_end, status, subtotal_cents, tax_cents, total_cents, calc_version, source_fingerprint, calculation_json, comparison_json, exceptions_json, created_at,billing_key,currency)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,?,?)`, invoiceId, runId, draft.sub.customer_id, draft.sub.id, draft.period.start, draft.period.end, draft.sub.billing_mode === 'shadow' ? 'shadow' : 'draft',
      draft.rating.subtotalCents, draft.rating.taxCents, draft.rating.totalCents, draft.input.version, draft.fingerprint,
      JSON.stringify({ version: draft.input.version, fingerprint: draft.fingerprint, tax: draft.rating.tax, consumedEvents: draft.rating.consumedEvents, inputs: draft.input }), JSON.stringify(draft.comparison), JSON.stringify(draft.exceptions), at,(draft.input as any).billing?.key??'legacy-monthly-arrears',draft.input.currency??'USD'))
    draft.rating.lines.forEach((line, index) => statements.push(stmt(env, `INSERT INTO nc_invoice_lines (id, invoice_id, seq, kind, description, quantity, unit_amount, amount_cents, taxable, price_id, meter_id, period_start, period_end, evidence_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, newId(), invoiceId, index + 1, line.kind, line.description, line.quantity, line.unitAmount, line.amountCents, line.taxable ? 1 : 0, line.priceId, line.meterId, line.periodStart, line.periodEnd, JSON.stringify(line.evidence))))
  }
  const notify = Object.keys(exceptionCounts).length > 0
  if (notify) statements.push(...await alertStatements(env,'billrun_exceptions',runId,`/app/billing/${runId}`))
  await commit(env, statements, { actor: actorLabel(actor), action: 'billrun.prepare', subject: runId, detail: { period: month, invoices: drafts.length, totals, replaced: prior?.id ?? null } })
  if (notify) await deliverAlerts(env,'billrun_exceptions',runId,actorLabel(actor))
  return { id: runId, period: month, summary }
}

export async function runs(env: Bindings, actor: Actor) {
  requireCapability(actor, 'read')
  return (await all(env, "SELECT id, period, kind, status, summary_json, created_by, created_at, finalised_at FROM nc_bill_runs WHERE status <> 'discarded' ORDER BY period DESC, created_at DESC LIMIT 60"))
    .map(row => ({ ...row, summary: parseJson(row.summary_json, {}), summary_json: undefined }))
}

export async function runDetail(env: Bindings, actor: Actor, id: string): Promise<Row> {
  requireCapability(actor, 'read')
  const run = await one(env, 'SELECT * FROM nc_bill_runs WHERE id = ?', id)
  insist(run, 'bill_run_not_found', 404)
  const invoices = await all(env, `SELECT i.id, i.subscription_id, i.status, i.number, i.currency, i.period_start, i.period_end, i.subtotal_cents, i.tax_cents, i.total_cents, i.exceptions_json, i.comparison_json, i.approved_by, c.name AS customer_name, c.id AS customer_id, c.external_id, COALESCE(s.billing_mode,'live') AS billing_mode, i.invoice_kind FROM nc_invoices i JOIN nc_customers c ON c.id = i.customer_id LEFT JOIN nc_subscriptions s ON s.id = i.subscription_id WHERE i.bill_run_id = ? ORDER BY c.name`, id)
  const exceptions = await draftExceptions(env, invoices)
  const automaticCredit = canRead(actor, 'payments') ? await automaticCreditCustomers(env, invoices.filter(row => UNISSUED.includes(row.status)) as { customer_id: string; currency: string }[]) : []
  return { ...run, summary: parseJson(run.summary_json, {}), summary_json: undefined, automaticCredit, invoices: invoices.map(row => ({ ...row, exceptions: exceptions.get(row.id), comparison: parseJson(row.comparison_json, {}), exceptions_json: undefined, comparison_json: undefined })) }
}

export async function invoiceDetail(env: Bindings, actor: Actor, id: string): Promise<Row> {
  requireRead(actor, 'invoices')
  const record = await invoiceRecord(env, actor, id)
  if (record.status !== 'issued') return record
  record.delivery = await invoiceDeliveryStatus(env, id)
  return actor.kind === 'member' && can(actor, 'approve')
    ? { ...record, emailDeliveries: await invoiceEmailHistory(env, id), paidInFull: await invoicePaid(env, id) }
    : record
}

const UNISSUED = ['draft', 'approved']
/** What goes on a bill at issue before any credit the customer holds: carried correction credit, then card money approved with it. */
async function paidBeforeCredit(env: Bindings, actor: Actor, invoice: Row) {
  const carried = usageCreditAllocations(parseJson<Row>(invoice.calculation_json, {}).inputs?.usageCredits ?? [], invoice.total_cents).reduce((sum, credit) => sum + credit.amountCents, 0)
  return carried + (invoice.invoice_kind === 'manual' ? (await issueCardPayment(env, actor, invoice, '', invoice.total_cents - carried))?.amountCents ?? 0 : 0)
}

/** An invoice's full record. Callers authorize first: the invoice door, or a
 * report figure drilling to its source invoice (GOV-001 report readers). */
export async function invoiceRecord(env: Bindings, actor: Actor, id: string): Promise<Row> {
  const invoice = await one(env, `SELECT i.*, c.name AS customer_name, c.external_id, c.billing_email, c.address AS customer_address, COALESCE(s.billing_mode,'live') AS billing_mode, i.invoice_kind FROM nc_invoices i JOIN nc_customers c ON c.id = i.customer_id LEFT JOIN nc_subscriptions s ON s.id = i.subscription_id WHERE i.id = ?`, id)
  insist(invoice, 'invoice_not_found', 404)
  const lines = await all(env, 'SELECT * FROM nc_invoice_lines WHERE invoice_id = ? ORDER BY seq', id)
  const credits = await sharedCreditNotes(env,'n.invoice_id=?',id)
  const allocations = (await all(env, 'SELECT a.*, p.reference, p.received_on, p.method, p.evidence FROM nc_allocations a JOIN nc_payments p ON p.id = a.payment_id WHERE a.invoice_id = ? ORDER BY a.allocated_at', id))
    .map((row): Row => { const arrived = arrivedFrom(row.evidence); return arrived ? { ...row, arrived } : row })
  const processorReversals=await all(env,'SELECT * FROM nc_processor_reversals WHERE invoice_id=? ORDER BY occurred_at,id',id)
  const carriedApplications=await all(env,'SELECT a.*,n.number,n.correction_id FROM nc_usage_credit_applications a JOIN nc_credit_notes n ON n.id=a.credit_id WHERE a.invoice_id=? ORDER BY a.applied_at,a.id',id)
  const writeOffs = invoice.status === 'issued' ? await writeOffsFor(env, id, canRead(actor,'payments')) : [], writtenOff = writeOffs.reduce((sum, row) => sum + row.netCents, 0)
  const balanceApplications = await all(env, "SELECT * FROM nc_balance_entries WHERE kind='application' AND grant_id IS NOT NULL AND invoice_id=? ORDER BY created_at,id", id)
  const credited = credits.reduce((sum, row) => sum + (row.applied_cents??row.amount_cents), 0)+carriedApplications.reduce((n,r)=>n+r.amount_cents,0)+balanceApplications.reduce((n,r)=>n+r.amount_cents,0), paid = allocations.reduce((sum, row) => sum + row.amount_cents, 0)-processorReversals.reduce((sum,row)=>sum+row.amount_cents,0)
  const balanceCents = invoice.status === 'issued' ? invoice.total_cents - credited - paid - writtenOff : null
  return {
    ...await currencyRecord(env,invoice,invoice.total_cents,invoice.issue_date??invoice.period_start),retainedFinancial:await one(env,"SELECT legal_name,document_date,retain_until,tax_json FROM nc_erasure_financial WHERE kind='invoice' AND record_id=?",id),...await metadataFor(env,'invoice',id), creditPolicy: await creditPolicy(env), givenLastDayCents: await givenLastDay(env, actor, invoice.customer_id, invoice.currency), creditRequests: canRead(actor, 'invoices') ? await creditRequests(env, actor, id) : [], calculation: parseJson(invoice.calculation_json, {}), comparison: parseJson(invoice.comparison_json, {}), exceptions: (await draftExceptions(env, [invoice])).get(id),
    calculation_json: undefined, comparison_json: undefined, exceptions_json: undefined,
    billedTo: invoice.status === 'issued' ? await billedTo(env, { id, legal_name: invoice.legal_name }, invoice.customer_name) : null,
    heldCreditCents: invoice.status === 'issued' && canRead(actor,'payments') ? await heldCreditCents(env, invoice.customer_id, invoice.currency) : null,
    automaticCharge: canRead(actor,'payments') ? await automaticCharge(env, id) : null,
    heldMoney: (['draft', 'approved'].includes(invoice.status) ? invoice.total_cents : balanceCents ?? 0) > 0 ? await readHeldMoney(env, actor, { ...invoice, balance_cents: balanceCents }) : null,
    automaticCredit: UNISSUED.includes(invoice.status) && canRead(actor, 'payments') ? await automaticCredit(env, invoice, await paidBeforeCredit(env, actor, invoice)) : null,
    lines: lines.map(line => ({ ...line, evidence: parseJson(line.evidence_json, {}), evidence_json: undefined })),
    refunds:canRead(actor,'payments')?await invoiceRefunds(env,actor,id):[],
    voidedBy:credits.find(row=>row.void_replacement_id)??null, reissuedFrom:parseJson<Row>(invoice.calculation_json,{}).inputs?.reissue??null,
    processorReversals:canRead(actor,'payments')?processorReversals:[],carriedApplications, credits:await withMetadata(env,'credit-note',credits), allocations:canRead(actor,'payments')?allocations:[], paymentMoves:canRead(actor,'payments')?await paymentMoves(env,'invoice_id',id):[], balanceApplications, writeOffs, writtenOffCents: writtenOff, creditedCents: credited, paidCents: paid, balanceCents,
  }
}

export async function currentFingerprint(env: Bindings, business: Business, invoice: Row) {
  if (invoice.invoice_kind === 'manual') {
    const saved = parseJson<Row>(invoice.calculation_json, {}).inputs
    insist(saved && await one(env,'SELECT 1 FROM nc_customers WHERE id=? AND erased_at IS NULL',invoice.customer_id),'customer_erased',409)
    if(saved.reissue) {
      const source=await one(env,"SELECT 1 FROM nc_invoices i JOIN nc_credit_notes n ON n.invoice_id=i.id WHERE i.id=? AND i.status='issued' AND i.source_fingerprint=? AND n.id=? AND n.void_replacement_id=? AND n.amount_cents=i.total_cents",saved.reissue.invoice,saved.reissue.sourceFingerprint,saved.reissue.credit,invoice.id)
      insist(source,'source_changed',409)
      return correctionFingerprint({...saved,invoiceContent:await invoiceContent(env,business,invoice.customer_id)})
    }
    if(saved.planChange)return planChangeInvoiceFingerprint(env,invoice)
    if (saved.consolidation)return (await consolidationCalculation(env,saved.consolidation.parent,saved.consolidation.sections.map((s:Row)=>s.sourceInvoice))).fingerprint
    if (saved.prepaidPurchase) return (await prepaidPurchaseCalculation(env, business, invoice.customer_id, saved.prepaidPurchase.intent, saved.date)).fingerprint
    if(saved.usageCorrection){
      const approved=await one(env,"SELECT 1 FROM nc_usage_corrections WHERE id=? AND status='approved'",saved.usageCorrection)
      const staged=await all(env,'SELECT id,line_json,tax_cents FROM nc_usage_adjustments WHERE correction_id=? AND target_invoice_id=? ORDER BY id',saved.usageCorrection,invoice.id)
      insist(approved&&canonicalAdjustments(staged,saved.usageAdjustments),'correction_source_changed',409)
      const current={...saved,usageCredits:await carriedUsageCredits(env,invoice.customer_id),invoiceContent:await invoiceContent(env,business,invoice.customer_id)}
      return correctionFingerprint(current)
    }
    return (await manualCalculation(env, business, invoice.customer_id, saved.charges.map((c: Row) => c.id), saved.date, saved.dueDate)).fingerprint
  }
  return (await reconciledRating(env, business, invoice.subscription_id, { start: invoice.period_start, end: invoice.period_end },await currentBillingWindow(env,invoice))).fingerprint
}

async function approveOne(env: Bindings, actor: Actor, business: Business, invoice: Row, acknowledged: boolean, authority?: () => D1PreparedStatement, reads = env) {
  const customer = await one(reads, 'SELECT revision FROM nc_customers WHERE id=?', invoice.customer_id)
  await cancellationApproval(reads,actor,invoice)
  insist(!await one(reads,"SELECT 1 FROM nc_customer_hierarchies WHERE customer_id=? AND billing_mode='consolidated'",invoice.customer_id),'consolidation_required',409)
  insist(invoice.status === 'draft', invoice.status === 'shadow' ? 'shadow_invoice' : 'not_a_draft', 409)
  const exceptions = (await draftExceptions(reads, [invoice])).get(invoice.id)!
  insist(!exceptions.some(e => BLOCKING.has(e.code)), 'blocking_exception', 409, exceptions.filter(e => BLOCKING.has(e.code)))
  insist(!exceptions.length || acknowledged, 'exceptions_not_acknowledged', 409, exceptions)
  insist(await currentFingerprint(reads, business, invoice) === invoice.source_fingerprint, 'source_changed', 409)
  return [
    ...(authority?[authority()]:[]),
    guard(env, 'source_changed', 'EXISTS(SELECT 1 FROM nc_business WHERE singleton=1 AND revision=?) AND EXISTS(SELECT 1 FROM nc_customers WHERE id=? AND revision=?)', business.revision, invoice.customer_id, customer?.revision ?? ''),
    guard(env, 'stale', "EXISTS(SELECT 1 FROM nc_invoices WHERE id = ? AND status = 'draft' AND source_fingerprint = ?)", invoice.id, invoice.source_fingerprint),
    stmt(env, "UPDATE nc_invoices SET status = 'approved', approved_fingerprint = source_fingerprint, approved_by = ?, approved_at = ? WHERE id = ?", actorLabel(actor), now(), invoice.id),
  ]
}

/** Approves one draft invoice, or every clean draft in a run, against the exact inputs shown. */
export async function approveWithAuthority(env: Bindings, actor: Actor, input: Input, authority?: () => D1PreparedStatement) {
  requireMember(actor, 'approve')
  const business = await requireBusiness(env)
  const acknowledged = input.flag('acknowledge')
  if (input.has('invoice')) {
    const invoice = await one(env, 'SELECT * FROM nc_invoices WHERE id = ?', input.text('invoice', { max: 100 }))
    insist(invoice, 'invoice_not_found', 404)
    await commit(env, await approveOne(env, actor, business, invoice, acknowledged, authority), { actor: actorLabel(actor), action: 'invoice.approve', subject: invoice.id, detail: { fingerprint: invoice.source_fingerprint, acknowledged: parseJson<Exception[]>(invoice.exceptions_json, []).map(e => e.code) } })
    return { id: invoice.id, status: 'approved' }
  }
  const run = await one(env, "SELECT * FROM nc_bill_runs WHERE id = ? AND status = 'draft'", input.text('run', { max: 100 }))
  insist(run, 'bill_run_not_found', 404)
  const drafts = await all(env, "SELECT * FROM nc_invoices WHERE bill_run_id = ? AND status = 'draft'", run.id)
  const exceptions = await draftExceptions(env, drafts)
  const clean = drafts.filter(invoice => {
    const errors = exceptions.get(invoice.id)!
    return !errors.length || acknowledged && !errors.some(e => BLOCKING.has(e.code))
  })
  insist(clean.length, 'nothing_to_approve', 409)
  // Checked side by side, a hundred at a time, so a whole run is approved in one step within one request's queries.
  const reads = readsTogether(env), statements: D1PreparedStatement[] = []
  for (let at = 0; at < clean.length; at += 100)
    statements.push(...(await Promise.all(clean.slice(at, at + 100).map(invoice => approveOne(env, actor, business, invoice, acknowledged, authority, reads)))).flat())
  await commit(env, statements, clean.map(invoice => ({ actor: actorLabel(actor), action: 'invoice.approve', subject: invoice.id, detail: { run: run.id, fingerprint: invoice.source_fingerprint, acknowledged: parseJson<Exception[]>(invoice.exceptions_json, []).map(e => e.code) } })))
  return { id: run.id, approved: clean.length, remaining: drafts.length - clean.length }
}

/** Numbers and issues approved invoices. Each issue is atomic: number, usage consumption and status together. */
export async function finaliseWithAuthority(env: Bindings, actor: Actor, input: Input, authority?: () => D1PreparedStatement) {
  requireMember(actor, 'approve')
  return finaliseCore(env, actor, input, undefined, authority)
}

async function finaliseCore(source: Bindings, actor: Actor, input: Input, trialAuthorization?: Row, authority?: () => D1PreparedStatement, accepted: (business: Business) => Business = business => business) {
  // A large run is issued over several requests: each issues what its queries allow, and says how to go on.
  const budget = queryBudget(source), env = budget.env
  let business = accepted(await requireBusiness(env))
  insist(taxReady(business), 'tax_not_reviewed', 409)
  const runId = input.has('run') ? input.text('run', { max: 100 }) : null, after = input.text('after', { max: 100, optional: true }) || null
  const targets = runId
    ? await all(env, `SELECT * FROM nc_invoices WHERE bill_run_id = ?1 AND status = 'approved'
        AND (?2 IS NULL OR (customer_id, period_start, id) > (SELECT customer_id, period_start, id FROM nc_invoices WHERE id = ?2)) ORDER BY customer_id, period_start, id`, runId, after)
    : await all(env, "SELECT * FROM nc_invoices WHERE id = ? AND status = 'approved'", input.text('invoice', { max: 100 }))
  insist(targets.length, 'nothing_approved', 409)
  // The invoice date defaults to today; it may be any day from the end of the billed period up to today.
  const day = today(business.timezone,clockInstant(env))
  const issueDate = input.has('issue_date') ? requireDate(input.text('issue_date', { max: 10 }), 'issue_date') : day
  insist(issueDate <= day && targets.every(invoice => issueDate >= (invoice.invoice_kind === 'manual' ? invoice.period_start : parseJson<Row>(invoice.calculation_json,{}).inputs?.billing?.dueDate??invoice.period_end)), 'invalid_issue_date')
  const exceptions = await draftExceptions(env, targets)
  const issued: string[] = [], refused: Row[] = []
  let done = 0
  for (const invoice of targets) {
    if (!budget.next()) break
    done++
    if (exceptions.get(invoice.id)!.some(e => e.code === DEBIT_HOLD.code)) {
      refused.push({ invoice: invoice.id, reason: DEBIT_HOLD.code })
      continue
    }
    const trial = trialAuthorization ? await import('./trial-collection-records') : null
    if (trial && trialAuthorization) {
      insist(trialAuthorization.status === 'active' && trialAuthorization.invoice_id === invoice.id, 'trial_collection_authority_changed', 409)
      const { q } = await trial.currentTrialCollection(env, trialAuthorization, true)
      insist(invoice.source_fingerprint === q.fingerprint && invoice.total_cents === q.amountCents && issueDate === q.chargeDate, 'trial_collection_terms_changed', 409)
    }
    const customer = await one(env, 'SELECT * FROM nc_customers WHERE id=?', invoice.customer_id)
    insist(customer, 'customer_not_found', 404)
    await cancellationApproval(env,actor,invoice)
    if (await currentFingerprint(env, business, invoice) !== invoice.approved_fingerprint) { refused.push({ invoice: invoice.id, reason: 'source_changed' }); continue }
    const calculation = parseJson<Row>(invoice.calculation_json, {})
    const allAdjustments:Row[]=calculation.inputs?.usageAdjustments??[]
    const planAdjustments=allAdjustments.filter(a=>a.source==='plan-change'),usageAdjustments=allAdjustments.filter(a=>a.source!=='plan-change')
    const carried=usageCreditAllocations(calculation.inputs?.usageCredits??[],invoice.total_cents)
    insist(carried.every(c=>c.issuedAt<zonedStart(addDays(issueDate,1),business.timezone)),'credit_after_invoice_date',409)
    const consumed: string[] = calculation.consumedEvents ?? []
    const charges: string[] = (calculation.inputs?.charges ?? []).map((c: Row) => c.id)
    const allocation = await invoiceNumberAllocation(env, business, customer)
    const { number } = allocation
    const content = calculation.inputs?.invoiceContent
    const approvedEntity = content?.billingEntity
    if ((approvedEntity?.id ?? null) !== allocation.entityId || approvedEntity && canonical(approvedEntity.route) !== canonical(parseJson(allocation.routeJson, {}))) {
      refused.push({ invoice: invoice.id, reason: 'source_changed' }); continue
    }
    insist(!content?.poRequired || content.poNumber, 'po_required', 409)
    // A standalone invoice may carry its own approved due date.
    const due = calculation.inputs?.dueDate ?? addDays(issueDate, content?.paymentTermsDays ?? business.payment_terms_days)
    insist(due >= issueDate, 'due_date_before_issue', 409)
    const credited = carried.reduce((n,c)=>n+c.amountCents,0)
    // Card money a person approved with this bill goes on before any credit the customer holds.
    const card = invoice.invoice_kind === 'manual' ? await issueCardPayment(env, actor, invoice, number, invoice.total_cents - credited) : null
    await commit(env, [
      ...(authority?[authority()]:[]),
      ...(trial && trialAuthorization ? [trial.trialCollectionGuard(env, trialAuthorization)] : []),
      ...await hierarchyPreIssue(env,invoice),
      ...(approvedEntity ? [guard(env, 'source_changed', 'EXISTS(SELECT 1 FROM nc_billing_entities WHERE id=? AND revision=?)', approvedEntity.id, approvedEntity.revision)] : []),
      ...allocation.statements,
      guard(env, 'source_changed', 'EXISTS(SELECT 1 FROM nc_customers WHERE id=? AND revision=? AND invoice_settings_json=?)', invoice.customer_id, customer.revision, customer.invoice_settings_json),
      guard(env, 'stale', "EXISTS(SELECT 1 FROM nc_invoices WHERE id = ? AND status = 'approved' AND approved_fingerprint = ?)", invoice.id, invoice.approved_fingerprint),
      ...chunk(consumed, 90).map(ids => guard(env, 'already_billed', `NOT EXISTS(SELECT 1 FROM nc_usage_events WHERE event_id IN (${ids.map(() => '?').join(',')}) AND (invoice_id IS NOT NULL OR status <> 'active'))`, ...ids)),
      ...planAdjustments.map((a:Row)=>guard(env,'plan_change_already_billed','EXISTS(SELECT 1 FROM nc_plan_change_adjustments WHERE id=? AND invoice_id IS NULL)',a.id)),
      ...planAdjustments.map((a:Row)=>stmt(env,'UPDATE nc_plan_change_adjustments SET invoice_id=? WHERE id=? AND invoice_id IS NULL',invoice.id,a.id)),
      ...usageAdjustments.map((a:Row)=>guard(env,'correction_already_billed',`EXISTS(SELECT 1 FROM nc_usage_adjustments a
        WHERE a.id=? AND a.invoice_id IS NULL AND (a.target_invoice_id IS NULL OR a.target_invoice_id=?)
          AND NOT EXISTS (${RE_ADDED_VOIDS}))`,a.id,invoice.id)),
      ...usageAdjustments.map((a:Row)=>stmt(env,'UPDATE nc_usage_adjustments SET invoice_id=? WHERE id=? AND invoice_id IS NULL',invoice.id,a.id)),
      ...carried.flatMap(c=>[guard(env,'credit_balance_changed',`(SELECT amount_cents-applied_cents-COALESCE((SELECT SUM(amount_cents) FROM nc_usage_credit_applications WHERE credit_id=n.id),0) FROM nc_credit_notes n WHERE n.id=?)>=?`,c.id,c.amountCents),
        stmt(env,'INSERT INTO nc_usage_credit_applications(id,credit_id,invoice_id,customer_id,amount_cents,applied_at) VALUES(?,?,?,?,?,?)',newId(),c.id,invoice.id,invoice.customer_id,c.amountCents,now())]),
      ...charges.map(id => guard(env, 'charges_already_billed_or_missing', 'EXISTS(SELECT 1 FROM nc_charges WHERE id=? AND invoice_id IS NULL)', id)),
      ...charges.map(id => stmt(env, 'UPDATE nc_charges SET invoice_id=? WHERE id=?', invoice.id, id)),
      ...chunk(consumed, 90).map(ids => stmt(env, `UPDATE nc_usage_events SET invoice_id = ? WHERE event_id IN (${ids.map(() => '?').join(',')})`, invoice.id, ...ids)),
      ...await transferInstructionIssue(env,invoice,allocation.routeJson),
      stmt(env, `UPDATE nc_invoices SET (legal_name, tax_destination_state)=(SELECT name, tax_destination_state FROM nc_customers WHERE id=nc_invoices.customer_id),
        status = 'issued', number = ?, issue_date = ?, due_date = ?, issued_by = ?, issued_at = ?,billing_entity_id=?,billing_route_json=? WHERE id = ?`, number, issueDate, due, actorLabel(actor), now(),allocation.entityId,allocation.routeJson, invoice.id),
      ...await hierarchyIssueStatements(env,invoice),
      ...await reserveIssuedInvoice(env, { ...invoice, number, due_date: due }, customer, issuedBy(business, parseJson<Row>(allocation.routeJson, {}))),
      ...prepaidPurchaseIssueStatements(env,invoice,calculation.inputs ?? {}),
      ...(card?.statements ?? []),
      ...await issueApplicationStatements(env,invoice,credited+(card?.amountCents ?? 0)),
      ...await prepaidIssueStatements(env,invoice,calculation,issueDate),
      ...await revenueIssueStatements(env,{...invoice,issue_date:issueDate}),
      ...(calculation.inputs?.billing?billingComponentClaimStatements(env,invoice.subscription_id,invoice.id,calculation.inputs.billing):[]),
    ], [{ actor: actorLabel(actor), action: 'invoice.issue', subject: invoice.id, detail: { number, total: invoice.total_cents, fingerprint: invoice.approved_fingerprint, events: consumed.length, charges, address: customer.address } }, ...(card?.audits ?? [])])
    await (await import('./automatic-collection-jobs')).collectAutomaticInvoice(env,invoice.id)
    issued.push(number)
    business = accepted(await requireBusiness(env))
  }
  // A run whose every live draft is issued is finalised.
  for (const run of new Set(targets.map(invoice => invoice.bill_run_id as string)))
    if (issued.length && !await one(env, "SELECT 1 FROM nc_invoices WHERE bill_run_id = ? AND status IN ('draft', 'approved')", run))
      await commit(env, [stmt(env, "UPDATE nc_bill_runs SET status = 'finalised', finalised_by = ?, finalised_at = ? WHERE id = ? AND status = 'draft'", actorLabel(actor), now(), run)], { actor: actorLabel(actor), action: 'billrun.finalise', subject: run, detail: { issued } })
  const remaining = targets.length - done
  insist(issued.length || remaining, refused.every(r => r.reason === DEBIT_HOLD.code) ? DEBIT_HOLD.code : 'source_changed', 409, refused)
  return { issued, refused, ...(remaining ? { remaining, next: { action: 'invoice.finalise', body: { run: runId, issue_date: issueDate, after: targets[done - 1].id }, until: 'no next' } } : {}) }
}

const chunk = <T>(list: T[], size: number) => Array.from({ length: Math.ceil(list.length / size) }, (_, index) => list.slice(index * size, index * size + size))


function canonicalAdjustments(rows:Row[],saved:Row[]) {
  return canonical(rows.map(r=>({id:r.id,line:parseJson(r.line_json,{}),taxCents:r.tax_cents})))===canonical([...saved].sort((a,b)=>a.id.localeCompare(b.id)).map(r=>({id:r.id,line:r.line,taxCents:r.taxCents})))
}

export async function approve(env: Bindings, actor: Actor, input: Input) {
  return approveWithAuthority(env,actor,input)
}
export async function finalise(env: Bindings, actor: Actor, input: Input) {
  return finaliseWithAuthority(env,actor,input)
}

/** Execute only the saved exact-term trial policy. All normal approval, tax,
 * source, numbering, component, revenue and issue obligations remain in force.
 * This internal scheduler door never accepts a caller-supplied actor or quote. */
export async function issueAuthorizedTrialInvoice(env: Bindings, authorization: string) {
  const records = await import('./trial-collection-records'), { trialSystem } = await import('./trial-collection-invoice')
  let row = await records.storedTrialCollection(env, authorization)
  insist(row.status === 'active', 'trial_collection_inactive', 409)
  const { q } = await records.currentTrialCollection(env, row, true), actor = trialSystem(row.id), at = clockInstant(env)
  if (!row.invoice_id) {
    const invoice = newId(), run = newId(), revision = newId()
    const statements = [records.trialCollectionGuard(env, row),
      stmt(env, "INSERT INTO nc_bill_runs(id,period,cutoff_at,calc_version,status,summary_json,created_by,created_at) VALUES(?,?,?,?,'draft',?,?,?)", run, q.trialEnd.slice(0,7), at, q.input.version, JSON.stringify({invoices:1,trialAuthorization:row.id}), actorLabel(actor), at),
      stmt(env, `INSERT INTO nc_invoices(id,bill_run_id,customer_id,subscription_id,period_start,period_end,status,subtotal_cents,tax_cents,total_cents,calc_version,source_fingerprint,calculation_json,comparison_json,exceptions_json,created_at,billing_key,currency)
        VALUES(?,?,?,?,?,?,'draft',?,?,?,?,?,?,'{}','[]',?,?,?)`, invoice, run, q.customer, q.subscription, q.window.period.start, q.window.period.end,
        q.rating.subtotalCents, q.rating.taxCents, q.amountCents, q.input.version, q.fingerprint,
        JSON.stringify({version:q.input.version,fingerprint:q.fingerprint,tax:q.rating.tax,consumedEvents:q.rating.consumedEvents,inputs:q.input}), at, q.window.key,q.input.currency??'USD'),
      ...q.rating.lines.map((line,index)=>stmt(env, `INSERT INTO nc_invoice_lines(id,invoice_id,seq,kind,description,quantity,unit_amount,amount_cents,taxable,price_id,meter_id,period_start,period_end,evidence_json)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, newId(), invoice, index+1, line.kind, line.description, line.quantity, line.unitAmount, line.amountCents, line.taxable?1:0, line.priceId, line.meterId, line.periodStart, line.periodEnd, JSON.stringify(line.evidence))),
      stmt(env,'UPDATE nc_trial_collections SET invoice_id=?,revision=? WHERE id=?',invoice,revision,row.id)]
    await commit(env,statements,{actor:actorLabel(actor),action:'trial.collection.invoice.prepare',subject:invoice,detail:{authorization:row.id,basis:row.basis_hash,fingerprint:q.fingerprint,amountCents:q.amountCents}})
    row = await records.storedTrialCollection(env, authorization)
  }
  const invoice = await one(env,'SELECT * FROM nc_invoices WHERE id=?',row.invoice_id)
  insist(invoice,'invoice_not_found',404)
  if(invoice.status==='draft'){
    const business = await requireBusiness(env)
    await commit(env,[records.trialCollectionGuard(env,row),...await approveOne(env,actor,business,invoice,false)],
      {actor:actorLabel(actor),action:'invoice.approve',subject:invoice.id,detail:{authorization:row.id,basis:row.basis_hash,owner:row.prepared_by,approver:row.approved_by,fingerprint:q.fingerprint}})
  }
  if(invoice.status!=='issued')await finaliseCore(env,actor,Input.of({invoice:invoice.id,issue_date:q.chargeDate}),row)
  return { invoice: invoice.id }
}

/** Complete an already captured hosted payment through ordinary native issue.
 * Authority comes from its exact owner policy and customer consent, never an impersonated member. */
export async function issueAuthorizedPaymentLinkInvoice(env: Bindings, attemptId: string) {
  const { paymentLinkInvoiceAuthority, paymentLinkSystem } = await import('./payment-links-one-time'), { acceptedBusiness, frozenPaymentLinkTerms } = await import('./payment-links')
  const attempt = await one(env, "SELECT * FROM nc_payment_link_attempts WHERE id=? AND status='recording_invoice'", attemptId)
  insist(attempt?.invoice_id && attempt.customer_id && attempt.proof_json, 'payment_link_source_missing', 409)
  const link = await one(env, 'SELECT * FROM nc_payment_links WHERE id=?', attempt.link_id)
  insist(link, 'payment_link_source_missing', 409)
  const terms = await frozenPaymentLinkTerms(link, attempt), accepted = (business: Business) => acceptedBusiness(business, terms)
  const invoice = await one(env, 'SELECT * FROM nc_invoices WHERE id=? AND customer_id=?', attempt.invoice_id, attempt.customer_id)
  insist(invoice, 'invoice_not_found', 404)
  const actor = paymentLinkSystem(attempt.id), authority = () => paymentLinkInvoiceAuthority(env, attempt.id)
  if (invoice.status === 'draft') {
    const business = accepted(await requireBusiness(env))
    await commit(env, [authority(), ...await approveOne(env, actor, business, invoice, false, authority)],
      { actor: actorLabel(actor), action: 'invoice.approve', subject: invoice.id, detail: { paymentLinkAttempt: attempt.id, consent: attempt.consent_hash, fingerprint: invoice.source_fingerprint } })
  }
  if (invoice.status !== 'issued') await finaliseCore(env, actor, Input.of({ invoice: invoice.id, issue_date: parseJson<Row>(attempt.proof_json, {}).receivedOn }), undefined, authority, accepted)
  return { invoice: invoice.id }
}
