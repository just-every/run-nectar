import { customerTransferInstructions } from './transfer-instructions'
import { customerInvoiceContent, customerInvoiceLines } from './customer-invoice'
import { taxFacts } from './invoice-tax-facts'
import { sharedCreditReasonSql } from './shared-credit-custody'
// Dedicated safe projections: no operator read models, raw calculation inputs,
// internal notes, metadata, credentials, audit actors or unissued invoices.
import type { Bindings } from '../auth.server'
import { all, insist, one, parseJson, type Row } from './core'
import { billedTo } from './bill-to'
import { monthFirst } from './locale'
import { BALANCE_SQL, GOODWILL_APPLIED_SQL, HELD_CREDIT_SQL, MONEY_HELD_SQL, PAID_SQL } from './balance-sql'
import { cashReturnedCents } from './refund-credits'
import type { CustomerSession } from './portal-session'

export const PORTAL_INVOICE_VISIBLE = "i.customer_id=? AND i.status='issued' AND NOT EXISTS(SELECT 1 FROM nc_hierarchy_sources hs WHERE hs.invoice_id=i.id)"

/** The company as it was when it issued the bill, kept with it at issue, and whether its country writes the day first. */
export const issuedBy = (business: Row | null, route: Row) => ({ legal_name: route.legalName || business?.legal_name as string,
  day_first: !monthFirst(route.addressCountry || business?.address_country, business?.currency) })

export async function portalData(env: Bindings, session: Pick<CustomerSession, 'customer'>, invoiceId?: string) {
  const customer = await one(env, 'SELECT name,language,currency FROM nc_customers WHERE id=? AND erased_at IS NULL', session.customer)
  insist(customer, 'invalid_customer_session', 401)
  const business = await one(env, 'SELECT legal_name,currency,address_country FROM nc_business WHERE singleton=1')
  let merchant: Row = { ...issuedBy(business, {}), currency: business?.currency }
  const brand = await one(env, 'SELECT brand_name,brand_color FROM nc_portal_policy WHERE singleton=1')
  const invoices = await all(env, `SELECT i.id,i.number,i.currency,i.issue_date,i.due_date,i.subtotal_cents,i.tax_cents,i.total_cents,i.transfer_instructions_json,i.billing_route_json,${BALANCE_SQL} AS balance_cents,
    COALESCE((SELECT SUM(COALESCE(applied_cents,amount_cents)) FROM nc_credit_notes WHERE invoice_id=i.id),0) + COALESCE((SELECT SUM(amount_cents) FROM nc_usage_credit_applications WHERE invoice_id=i.id),0) + ${GOODWILL_APPLIED_SQL} AS credited_cents,
    COALESCE((SELECT SUM(amount_cents) FROM nc_allocations WHERE invoice_id=i.id),0) AS paid_cents,${PAID_SQL} AS paid_in_full,${MONEY_HELD_SQL} AS money_held,
    (SELECT MAX(p.received_on) FROM nc_allocations a JOIN nc_payments p ON p.id=a.payment_id WHERE a.invoice_id=i.id) AS paid_on
    FROM nc_invoices i WHERE ${PORTAL_INVOICE_VISIBLE} ${invoiceId ? 'AND i.id=?' : ''} ORDER BY i.issue_date DESC,i.number DESC`, session.customer, ...(invoiceId ? [invoiceId] : []))
  if (invoiceId) {
    insist(invoices.length === 1, 'not_found', 404)
    const route = parseJson<Row>(invoices[0].billing_route_json, {})
    merchant = { ...merchant, ...issuedBy(business, route), address: route.address ?? '' }
  }
  const calculation=invoiceId?(await one(env,'SELECT calculation_json FROM nc_invoices WHERE id=?',invoiceId))!.calculation_json:'{}'
  const content=invoiceId?customerInvoiceContent(calculation):null
  const held = invoiceId ? await one(env, `SELECT i.id,i.legal_name,${HELD_CREDIT_SQL} AS cents FROM nc_invoices i WHERE i.id=?`, invoiceId) as Row & { id: string; legal_name: string | null } : null
  // Who corrected a bill, and why, stay inside the company.
  const printed = held ? await billedTo(env, held, customer.name) : null
  const selected = printed && invoiceId ? {
    content, billedTo: { ...printed, corrected: printed.corrected && { on: printed.corrected.on, from: printed.corrected.from } },
    tax: taxFacts(parseJson<Row>(calculation, {}).tax),
    lines: customerInvoiceLines(await all(env, `SELECT l.* FROM nc_invoice_lines l WHERE l.invoice_id=? ORDER BY l.seq`, invoiceId), !!content?.hideUsageDetail, parseJson<any>(calculation,{}).inputs?.prices??{}),
    // The saved tax split belongs to the whole note, so it is read only where the whole note applies here.
    credits: await all(env, `SELECT n.number,COALESCE(n.applied_cents,n.amount_cents) AS amount_cents,CASE WHEN COALESCE(n.applied_cents,n.amount_cents)=n.amount_cents THEN n.subtotal_cents END AS subtotal_cents,CASE WHEN COALESCE(n.applied_cents,n.amount_cents)=n.amount_cents THEN n.tax_cents END AS tax_cents,${sharedCreditReasonSql('n')} AS reason FROM nc_credit_notes n WHERE n.invoice_id=? AND n.customer_id=? ORDER BY n.issued_at,n.number,n.id`, invoiceId, session.customer),
    payments: await all(env, 'SELECT a.amount_cents,p.id AS payment_id,p.received_on,p.method FROM nc_allocations a JOIN nc_payments p ON p.id=a.payment_id WHERE a.invoice_id=? AND p.customer_id=? ORDER BY p.received_on', invoiceId, session.customer),
  } : null
  if(invoiceId)Object.assign(invoices[0],{refunded_cents:await cashReturnedCents(env,invoiceId),held_credit_cents:held!.cents})
  // An old link can still be opened after a transfer arrives. Keep the issued terms
  // intact, but withhold payment instructions on every current customer view.
  if (content && invoices[0].money_held) content.branding.remitTo = ''
  if(selected)selected.credits.push(...await all(env,`SELECT n.number,a.amount_cents,NULL AS subtotal_cents,NULL AS tax_cents,${sharedCreditReasonSql('n')} AS reason FROM nc_usage_credit_applications a JOIN nc_credit_notes n ON n.id=a.credit_id WHERE a.invoice_id=? AND a.customer_id=? ORDER BY a.applied_at,a.id`,invoiceId,session.customer))
  return { customer, merchant, brand, invoices:invoices.map(({transfer_instructions_json,billing_route_json,money_held,...row}): Row=>money_held
    ? {...row, money_held: true, transferInstructions: null}
    : {...row, transferInstructions:customerTransferInstructions(transfer_instructions_json)}), ...(selected ? selected : {}) }
}
