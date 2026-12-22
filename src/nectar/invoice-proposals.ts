// One sale, billed once: an agent proposes the customer, the lines and the due
// date, and one person approves. Nectar rates the lines with the ordinary
// standalone-invoice calculation, so tax and totals are never the caller's.
// Preparation writes no customer, charge or invoice; approval writes all of
// them together and then issues through the ordinary invoice door. A bill with a
// later day is one of a plan: bill-plans.ts, planned-bills.ts.
import type { Bindings } from '../auth.server'
import { actorLabel, type Actor } from './actor'
import { BALANCE_SQL } from './balance-sql'
import { requireBusiness, taxReady, type Business } from './business'
import { clockInstant } from './clock'
import { canonical, fingerprint, guard, insist, NectarError, newId, now, one, parseJson, stmt, type Audit, type Row } from './core'
import { assertSameCurrency, billingCurrency, customerCurrencyGuard, foreignBill } from './currency'
import { customerAudit, customerStatement, newCustomer } from './customers'
import { requireDate, today } from './dates'
import { Input } from './input'
import { contentForSettings, invoiceContent, invoiceSettings } from './invoice-content'
import { invoiceDeliverySettings, invoiceDeliveryStatus } from './invoice-delivery'
import { chargeCalculation, manualInvoiceStatements } from './manual-invoices'
import { CHARGE_REFERENCE, chargeTerms, insertCharge, INVOICE_REFERENCE, type ChargeRecord } from './one-time-charges'
import { CANCELLED } from './planned-bill-sql'
import { billCustomer, comparedTotal, relatedBills, signedBill, type SignedBill } from './signed-bill'
import { heldCreditNote } from './held-credit'
import { issuedPaymentNote, plannedWayToPay } from './way-to-pay'

const FIELDS = ['one_off_invoice', 'reference', 'customer', 'new_customer', 'lines', 'due_date', 'service_date', 'currency', 'revises']
const CUSTOMER = ['external_id', 'name', 'billing_email', 'address', 'language', 'currency', 'tax_exempt', 'tax_exempt_ref', 'tax_country', 'tax_number', 'tax_destination_state']

const record = (value: unknown, code: string): Record<string, unknown> => {
  insist(value && typeof value === 'object' && !Array.isArray(value), code)
  return value as Record<string, unknown>
}

/** The customer every bill of one plan is for. The first bill finds or describes it; the others share it. */
export interface Party { customer: Row; created: boolean }

interface Request { reference: string; customer: string | null; new_customer: Row | null; lines: Row[]; due_date: string; service_date: string | null; currency: string | null; revises: string | null }

/** The caller's own words, before anything is looked up. A repeat is compared on exactly this. */
export async function readRequest(payload: Row): Promise<{ request: Request; key: string; bill?: SignedBill }> {
  const input = Input.of(payload)
  if (payload.bill !== undefined) {
    input.only(['one_off_invoice', 'bill'])
    const bill = await signedBill(payload.bill)
    return { request: bill.request, key: bill.key, bill }
  }
  input.only(FIELDS)
  const reference = input.text('reference', { max: 120 })
  insist(input.has('customer') !== input.has('new_customer'), 'customer_or_new_customer_required')
  const lines = input.json('lines')
  insist(Array.isArray(lines) && lines.length > 0 && lines.length <= 20, 'invoice_lines_required')
  const request = { reference, customer: input.text('customer', { max: 100, optional: true }) || null,
    new_customer: input.has('new_customer') ? record(input.json('new_customer'), 'invalid_new_customer') : null,
    lines: lines.map(line => record(line, 'invalid_invoice_line')), due_date: requireDate(input.text('due_date', { max: 10 }), 'due_date'),
    service_date: input.has('service_date') ? requireDate(input.text('service_date', { max: 10 }), 'service_date') : null,
    currency: input.text('currency', { max: 3, optional: true }) || null, revises: input.text('revises', { max: 100, optional: true }) || null }
  return { request, key: await fingerprint(request) }
}

/** The proposal this request already made, whatever became of it. The reference
 * lasts: other terms under it are refused, and a rejected one is replaced only
 * by naming it, so a retry can never bill the sale twice. */
export async function repeatedOneOffInvoice(env: Bindings, payload: Row) {
  const { request, key } = await readRequest(payload)
  const own = `SELECT id,kind,CASE WHEN ${CANCELLED} THEN 'cancelled' ELSE status END AS status,payload_json,impact_json,result_json FROM nc_proposals WHERE json_extract(payload_json,'$.one_off_invoice')=1 AND json_extract(payload_json,'$.reference')=?`
  const invoiceOf = async (row: Row) => (await one(env, 'SELECT id FROM nc_invoices WHERE id=?', parseJson<Row | null>(row.result_json, null)?.invoice ?? ''))?.id as string ?? null
  const same = await one(env, `${own} AND json_extract(payload_json,'$.request')=?`, request.reference, key)
  if (same) {
    // A later bill's day and state can have changed since it was approved, so both are read now.
    const saved = parseJson<Row>(same.payload_json, {}), plan = saved.bill_plan as string | undefined
    const planned = plan ? await one(env, 'SELECT status,issue_on,due_on,reason FROM nc_planned_bills WHERE proposal_id=?', same.id) : undefined
    const read = ['planned', 'held'].includes(planned?.status) ? 'planned' : same.status as string
    return { id: same.id as string, kind: same.kind as string, status: same.status as string, impact: await billImpactNow(env, read, saved, parseJson(same.impact_json, {})), invoice: await invoiceOf(same), plan, planned, replayed: true }
  }
  const latest = await one(env, `${own} ORDER BY created_at DESC,rowid DESC LIMIT 1`, request.reference)
  const charge = await one(env, CHARGE_REFERENCE, request.reference)
  const replaces = ['rejected', 'cancelled'].includes(latest?.status) && request.revises === latest!.id
  insist(!charge && (!latest || replaces), 'reference_in_use', 409, latest ? { proposal: latest.id, status: latest.status, invoice: await invoiceOf(latest) } : { charge: charge?.id })
  insist(latest || !request.revises, 'proposal_not_found', 404)
  return null
}

export const oneOffReferenceGuard = (env: Bindings, reference: string) =>
  guard(env, 'reference_in_use', `NOT EXISTS(${INVOICE_REFERENCE}) AND NOT EXISTS(${CHARGE_REFERENCE})`, reference, reference)

/** Resolves the request into the exact records approval will write. Their IDs are fixed here. */
async function readInvoice(env: Bindings, business: Business, payload: Row, party?: Party): Promise<Row> {
  const { request, key, bill } = await readRequest(payload)
  let customer: Row, created = !!request.new_customer, related: Awaited<ReturnType<typeof relatedBills>> | undefined
  if (bill) {
    related = await relatedBills(env, bill);
    ({ customer, created } = party ?? await billCustomer(env, business, bill))
  } else if (party) ({ customer, created } = party)
  else if (request.new_customer) {
    const input = Input.of({ currency: business.currency, ...request.new_customer })
    input.only(CUSTOMER)
    customer = await newCustomer(env, input, newId())
  } else {
    const found = await one(env, "SELECT * FROM nc_customers WHERE (id=? OR external_id=?) AND status='active' AND erased_at IS NULL ORDER BY id=? DESC LIMIT 1", request.customer, request.customer, request.customer)
    insist(found, 'customer_not_found', 404)
    customer = found
  }
  const currency = billingCurrency(request.currency ?? undefined, billingCurrency(customer.currency))
  assertSameCurrency(currency, customer.currency)
  // Lines keep the caller's order: the ordinary calculation reads charges by date, then ID.
  const ids = request.lines.map(() => newId()).sort(), charges = []
  for (const [index, line] of request.lines.entries()) {
    const input = Input.of(line)
    input.only(['description', 'amount', 'taxable', 'price', 'quantity'])
    if (input.has('price')) insist(!input.has('taxable'), 'unexpected_input')
    else {
      insist(!input.has('quantity'), 'quantity_needs_price')
      // Tax treatment is the company's fact. An agent states it; Nectar never assumes it.
      insist(input.has('taxable'), 'missing_taxable')
      insist(typeof input.json('taxable') === 'boolean', 'invalid_taxable')
    }
    const terms = await chargeTerms(env, input, currency)
    const signedTax = bill?.request.signed.tax
    charges.push({ ...terms, id: ids[index], evidence: { ...terms.evidence, callerReference: request.reference, ...(signedTax ? { signedTax: { rate: signedTax.rate, amountCents: signedTax.amountCents, lines: request.lines.length } } : {}) } })
  }
  return { one_off_invoice: true, reference: request.reference, request: key, ...(request.revises ? { revises: request.revises } : {}), invoice: newId(), customer: customer.id,
    ...(created ? { new_customer: customer } : {}), ...(bill ? { signed: bill.request.signed, related } : {}), currency, service_date: request.service_date ?? today(business.timezone, clockInstant(env)), due_date: request.due_date, charges }
}

const printedContent = async (env: Bindings, business: Business, customer: Row, created: boolean) =>
  created ? contentForSettings(business, invoiceSettings(parseJson(customer.invoice_settings_json, {}))) : await invoiceContent(env, business, customer.id)

async function billedCustomer(env: Bindings, payload: Row, approved: boolean) {
  // Another approved bill for the same signed customer may have created that customer already.
  const existing = await one(env, "SELECT * FROM nc_customers WHERE id=? AND status='active' AND erased_at IS NULL", payload.customer)
  const created = approved || existing && payload.signed ? undefined : payload.new_customer as Row | undefined
  const customer = created ?? existing
  insist(customer, 'customer_not_found', 404)
  return { customer, created }
}

/** A bill's impact as it reads today. The owner can add payment details while it waits, so what it says about paying is never
 * kept. `pending` waits for approval; `planned` is approved and still to go out on its day. */
export async function billImpactNow(env: Bindings, status: string, payload: Row, impact: Row): Promise<Row> {
  if (!['pending', 'planned'].includes(status) || !impact.invoice) return impact
  const business = await requireBusiness(env)
  try {
    const { customer, created } = await billedCustomer(env, payload, status === 'planned')
    const credit = created ? null : await heldCreditNote(env, customer.id, impact.invoice.currency, false)
    return { ...impact, invoice: { ...impact.invoice, ...await plannedWayToPay(env, business, await printedContent(env, business, customer, !!created), impact.invoice.currency, impact.invoice.totalCents, !!payload.bill_plan, status === 'planned'), ...(credit ? { creditNote: credit } : {}) } }
  } catch (error) {
    // The customer has gone since. Approval refuses this bill, and its reader is told that instead.
    if (error instanceof NectarError && error.status < 500) return impact
    throw error
  }
}

async function calculation(env: Bindings, business: Business, payload: Row, { approved = false, withoutDetails = false } = {}) {
  const { customer, created } = await billedCustomer(env, payload, approved)
  if (created) insist(!await one(env, 'SELECT 1 FROM nc_customers WHERE external_id=?', created.external_id), 'external_id_in_use', 409)
  insist(!await one(env, "SELECT 1 FROM nc_customer_hierarchies WHERE customer_id=? AND billing_mode='consolidated'", customer.id), 'consolidation_required', 409)
  const current = await printedContent(env, business, customer, !!created)
  const content = withoutDetails && current.branding ? { ...current, branding: { ...current.branding, remitTo: '' } } : current
  const rows = payload.charges.map((charge: ChargeRecord) => ({ id: charge.id, price_id: charge.priceId, description: charge.description, quantity: charge.quantity, unit_amount: charge.unit,
    amount_cents: charge.amountCents, taxable: charge.taxable ? 1 : 0, currency: payload.currency, effective_date: payload.service_date, pricing_evidence_json: JSON.stringify(charge.evidence) }))
  return { customer, created, result: await chargeCalculation(env, business, customer, rows, payload.service_date, content, payload.due_date) }
}

/** `plan` marks the bills that one approval covers, each issued on its own service date. */
export async function oneOffInvoicePlan(env: Bindings, business: Business, payload: Row, saved: boolean, plan?: { id: string; party?: Party }) {
  insist(taxReady(business), 'tax_review_required', 409)
  const invoice = saved ? payload : { ...await readInvoice(env, business, payload, plan?.party), ...(plan ? { bill_plan: plan.id } : {}) } as Row, day = today(business.timezone, clockInstant(env))
  insist(invoice.bill_plan || invoice.service_date <= day, 'service_date_in_future')
  insist(!invoice.bill_plan || invoice.due_date >= invoice.service_date, 'due_date_before_service_date')
  // A signed amount due at once is payable on the day it is issued when approval comes later.
  insist(saved && (invoice.signed || invoice.bill_plan) || invoice.due_date >= day, 'due_date_in_past', saved ? 409 : 400)
  for (const charge of invoice.charges as ChargeRecord[])
    if (charge.priceId) insist(await one(env, "SELECT 1 FROM nc_prices WHERE id=? AND status='active'", charge.priceId), 'price_retired', 409)
  const { customer, result } = await calculation(env, business, invoice), { rating } = result
  insist(!rating.exceptions.length, 'invoice_blocked', 409, rating.exceptions)
  const settings = await invoiceDeliverySettings(env), email = settings.sender === 'nectar' ? customer.billing_email : null
  const signed = invoice.signed as SignedBill['request']['signed'] | undefined, party = signed?.customer
  const agreed = signed && { ...signed.source, totalCents: signed.totalCents, tax: signed.tax, ...comparedTotal(signed, rating), ...invoice.related,
    ...(party!.name !== customer.name || party!.billing_email !== customer.billing_email ? { customer: party } : {}) }
  // A waiting new customer that another signed bill has created since is the same customer, unchanged.
  const basis = (fingerprint: string) => ({ invoice: fingerprint, customer: signed && invoice.new_customer ? null : customer.revision ?? null, emailTo: email })
  const undetailed = async () => (await calculation(env, business, invoice, { withoutDetails: true })).result.fingerprint
  return { normalized: invoice, impact: { invoice: { reference: invoice.reference,
      customer: { id: customer.id, external_id: customer.external_id, name: customer.name, billing_email: customer.billing_email, new: !!invoice.new_customer },
      currency: invoice.currency, ...(foreignBill(invoice.currency, business.currency) ? { currencyNote: foreignBill(invoice.currency, business.currency) } : {}), serviceDate: invoice.service_date, dueDate: invoice.due_date,
      lines: rating.lines.map(line => ({ description: line.description, quantity: line.quantity, unitAmount: line.unitAmount, amountCents: line.amountCents, taxable: line.taxable })),
      subtotalCents: rating.subtotalCents, taxCents: rating.taxCents, totalCents: rating.totalCents, tax: rating.tax, emailTo: email, ...(agreed ? { signed: agreed } : {}) },
      approval: invoice.bill_plan ? 'One person with approval reads the whole plan and approves it once. Nectar then issues each bill on its serviceDate. Nothing is created, sent or charged before the approval.'
        : 'One person with approval reads this proposal and approves it. Nectar then creates the records and issues the invoice that day. Nothing is created, sent or charged before that.' },
    // A bill of a plan prints the details saved on its own day, so they are no part of what its approver agrees to.
    basis: basis(invoice.bill_plan ? await undetailed() : result.fingerprint),
    // A bill prepared without payment details stays good when the owner adds them, so the cure costs no second
    // preparation. Details that were changed or removed make it stale, like any other change.
    sameFacts: async (row: Row) => canonical(basis(await undetailed())) === canonical(parseJson(row.basis_json, {})) }
}

/** The records of one approved bill. `approver` is the person who approved it earlier as part of a plan, whose customer already exists. */
export async function oneOffInvoiceStatements(env: Bindings, actor: Actor, saved: Row, approver?: string) {
  const business = await requireBusiness(env), day = today(business.timezone, clockInstant(env))
  const payload = (saved.signed || saved.bill_plan) && saved.due_date < day ? { ...saved, due_date: day } : saved
  const { customer, created, result } = await calculation(env, business, payload, { approved: !!approver })
  const draft = manualInvoiceStatements(env, actor, result, payload.invoice), by = actorLabel(actor)
  const charges = payload.charges as ChargeRecord[]
  const audits: Audit[] = [...(created ? [customerAudit(actor, created)] : []),
    ...charges.map(charge => ({ actor: by, action: 'charge.add', subject: charge.id, detail: { customer: customer.id, subscription: null, price: charge.priceId, amount: charge.amountCents, currency: payload.currency, date: payload.service_date, reference: payload.reference } })),
    draft.audit, { actor: by, action: 'invoice.approve', subject: payload.invoice, detail: { fingerprint: result.fingerprint, acknowledged: [], ...(approver ? { approvedBy: approver, plan: payload.bill_plan } : {}) } }]
  return { audits, rating: result.rating, result: { invoice: payload.invoice as string, customer: customer.id as string }, statements: [
    guard(env, 'reference_in_use', `NOT EXISTS(${CHARGE_REFERENCE})`, payload.reference),
    created ? customerStatement(env, created) : guard(env, 'stale', 'EXISTS(SELECT 1 FROM nc_customers WHERE id=? AND revision=?)', customer.id, customer.revision),
    customerCurrencyGuard(env, customer.id, payload.currency),
    ...charges.map(charge => insertCharge(env, actor, { ...charge, customer: customer.id, subscription: null, currency: payload.currency, effectiveDate: payload.service_date })),
    ...draft.statements,
    stmt(env, "UPDATE nc_invoices SET status='approved',approved_fingerprint=source_fingerprint,approved_by=?,approved_at=? WHERE id=?", approver ?? by, now(), payload.invoice),
  ] }
}

/** Issues the approved invoice. If issue is refused the invoice stays approved, unnumbered and visible, never silently lost. */
export async function deliverOneOffInvoice(env: Bindings, actor: Actor, invoice: string) {
  const { finalise } = await import('./billruns')
  try { await finalise(env, actor, Input.of({ invoice })) } catch (error) {
    if (!(error instanceof NectarError) || error.status >= 500) throw error
    return { ...await oneOffInvoiceState(env, invoice), issueRefused: error.code }
  }
  return await oneOffInvoiceState(env, invoice)
}

/** What the approved invoice is now, for the agent that proposed it. */
export async function oneOffInvoiceState(env: Bindings, id: string) {
  const row = await one(env, `SELECT i.id,i.number,i.status,i.customer_id,i.issue_date,i.due_date,i.total_cents,i.currency,i.calculation_json,(SELECT currency FROM nc_business WHERE singleton=1) AS own_currency,CASE WHEN i.status='issued' THEN ${BALANCE_SQL} END AS balance_cents
    FROM nc_invoices i WHERE i.id=? AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=i.id)`, id)
  const note = row && await issuedPaymentNote(env, row.own_currency, row)
  const credit = row && row.balance_cents > 0 && await heldCreditNote(env, row.customer_id, row.currency, true)
  return { invoiceState: row && { id: row.id, number: row.number, status: row.status, issueDate: row.issue_date, dueDate: row.due_date, totalCents: row.total_cents, balanceCents: row.balance_cents, currency: row.currency,
    ...(note ? { paymentNote: note } : {}), ...(credit ? { creditNote: credit } : {}), delivery: row.status === 'issued' ? await invoiceDeliveryStatus(env, id) : null, url: `${env.AUTH_ORIGIN}/app/invoices/${row.id}` } }
}
