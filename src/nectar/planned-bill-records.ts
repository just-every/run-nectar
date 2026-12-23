// What may still change about an approved later bill: its day, and whether it is
// planned, held, issued or cancelled. The proposal it came from stays fixed.
import type { Bindings } from '../auth.server'
import { requireRead, type Actor } from './actor'
import { BALANCE_SQL } from './balance-sql'
import { requireBusiness } from './business'
import { clockInstant } from './clock'
import { all, insist, parseJson, type Row } from './core'
import { today } from './dates'
import { invoiceAutomation } from './invoice-automation'
import { invoiceDeliveryStatus } from './invoice-delivery'
import { heldNext } from './planned-bill-reasons'
import { ADD_DETAILS_HOW, companyDetails, NO_DETAILS_HOW } from './way-to-pay'

export const NOT_OWED = 'A planned bill is not an invoice yet. Nothing on it is owed, overdue or revenue until Nectar issues it on its day.'

const OPEN = "b.status IN ('planned','held')"
const LIMIT = 500
const STATES = ['awaiting_approval', 'planned', 'held', 'issued', 'cancelled']
const FAILED_MAIL = ['refused', 'not_sent', 'unknown']
const LATE = 'Its day has passed and Nectar has not tried it. The schedule issues it at its next run, dated that day. If it stays here, the schedule is not running: GET /api/nectar/job-runs shows the last runs.'

/** Every planned bill with what became of it: held ones first, then by day. */
export async function plannedBills(env: Bindings, actor: Actor, url: URL) {
  requireRead(actor, 'invoices')
  requireRead(actor, 'customers')
  const business = await requireBusiness(env), day = today(business.timezone, clockInstant(env)), filter = (name: string) => url.searchParams.get(name) || null
  const plan = filter('plan'), customer = filter('customer'), status = filter('status')
  insist(!status || STATES.includes(status), 'invalid_status', 400, { statuses: STATES })
  const rows = await all(env, `SELECT p.id AS proposal,json_extract(p.payload_json,'$.bill_plan') AS plan,p.title,p.impact_json,p.decided_by,p.decided_at,p.created_by,
      COALESCE(b.status,'awaiting_approval') AS status,COALESCE(b.issue_on,json_extract(p.payload_json,'$.service_date')) AS issue_on,COALESCE(b.due_on,json_extract(p.payload_json,'$.due_date')) AS due_on,
      b.reason,b.detail_json,b.changed_at,b.changed_by,c.name AS customer_name,c.billing_email,
      i.id AS invoice,i.number,i.status AS invoice_status,i.issue_date,i.due_date,CASE WHEN i.status='issued' THEN ${BALANCE_SQL} END AS balance_cents
    FROM nc_proposals p LEFT JOIN nc_planned_bills b ON b.proposal_id=p.id LEFT JOIN nc_customers c ON c.id=json_extract(p.payload_json,'$.customer')
      LEFT JOIN nc_invoices i ON i.id=b.invoice_id
    WHERE json_extract(p.payload_json,'$.bill_plan') IS NOT NULL AND (b.proposal_id IS NOT NULL OR p.status='pending') AND c.erased_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM nc_erased_records e WHERE e.record_id=p.id)
      AND (?1 IS NULL OR json_extract(p.payload_json,'$.bill_plan')=?1) AND (?2 IS NULL OR c.id=?2 OR c.external_id=?2) AND (?3 IS NULL OR COALESCE(b.status,'awaiting_approval')=?3)
    ORDER BY COALESCE(b.status,'')='held' DESC,COALESCE(b.status,'planned') IN ('issued','cancelled'),CASE WHEN b.status IN ('issued','cancelled') THEN -b.changed_at END,issue_on,p.rowid LIMIT ${LIMIT + 1}`, plan, customer, status)
  const bills = await Promise.all(rows.slice(0, LIMIT).map(async row => {
    const sale = parseJson<Row>(row.impact_json, {}).invoice, issued = row.invoice_status === 'issued', delivery = issued ? await invoiceDeliveryStatus(env, row.invoice) : null
    const mailFailed = issued && row.balance_cents > 0 && FAILED_MAIL.includes(delivery!.status)
    const next = row.status === 'awaiting_approval' ? `A person with approval reads the plan at ${env.AUTH_ORIGIN}/app/proposals/${row.plan} and approves or rejects it once, for all its bills. Until then none of them goes out.` : row.status === 'held' ? heldNext(row.reason, parseJson<Row>(row.detail_json, {}).detail) : mailFailed ? delivery!.next as string : row.status === 'planned' && row.issue_on < day ? LATE : null
    return { proposal: row.proposal as string, plan: row.plan as string, reference: sale.reference as string, title: row.title as string, stage: (sale.signed?.stage ?? null) as string | null,
      customer: { id: sale.customer.id as string, external_id: sale.customer.external_id as string, name: (row.customer_name ?? sale.customer.name) as string }, email_to: (sale.emailTo ? row.billing_email ?? sale.emailTo : null) as string | null,
      status: row.status as string, issue_on: row.issue_on as string, due_on: row.due_on as string, currency: sale.currency as string, subtotal_cents: sale.subtotalCents as number, tax_cents: sale.taxCents as number, total_cents: sale.totalCents as number,
      approved_by: row.decided_by as string | null,
      ...(row.status === 'held' ? { held: { reason: row.reason as string, since: row.changed_at as number, ...parseJson<{ detail?: Row }>(row.detail_json, {}) } } : {}),
      ...(row.status === 'cancelled' ? { cancelled: { by: row.changed_by as string, reason: row.reason as string | null } } : {}),
      invoice: issued ? { id: row.invoice as string, number: row.number as string, issue_date: row.issue_date as string, due_date: row.due_date as string, balance_cents: row.balance_cents as number, delivery, url: `${env.AUTH_ORIGIN}/app/invoices/${row.invoice}` } : null,
      needs_attention: !!next, next }
  }))
  // A bill prints what is saved on its day, so details removed since approval are said here, before it goes out.
  const unsaid = !companyDetails(business) && bills.some(bill => ['awaiting_approval', 'planned', 'held'].includes(bill.status))
  return { as_of: day, timezone: business.timezone, issue_hour: (await invoiceAutomation(env)).hour as number, note: NOT_OWED,
    payment_note: unsaid ? `${NO_DETAILS_HOW} Planned bills still go out on their days. ${ADD_DETAILS_HOW}` : null,
    needs_attention: bills.filter(bill => bill.needs_attention).length, bills, more: rows.length > LIMIT }
}
export type PlannedBill = Awaited<ReturnType<typeof plannedBills>>['bills'][number]

/** Approved bills with a later day, by currency, for the reports that leave them out. Null when there are none. */
export async function plannedOutside(env: Bindings) {
  const totals = await all<{ currency: string; bills: number; total_cents: number }>(env, `SELECT json_extract(p.impact_json,'$.invoice.currency') AS currency,COUNT(*) AS bills,SUM(json_extract(p.impact_json,'$.invoice.totalCents')) AS total_cents
    FROM nc_planned_bills b JOIN nc_proposals p ON p.id=b.proposal_id JOIN nc_customers c ON c.id=b.customer_id AND c.erased_at IS NULL WHERE ${OPEN} GROUP BY 1 ORDER BY 1`)
  return totals.length ? { totals, note: NOT_OWED } : null
}

/** Planned bills a person must look at today: held, past their day, or issued with mail nobody took. */
export async function plannedAttention(env: Bindings) {
  const day = today((await requireBusiness(env)).timezone, clockInstant(env)), rows = await all(env, `SELECT b.status,b.invoice_id FROM nc_planned_bills b JOIN nc_customers c ON c.id=b.customer_id AND c.erased_at IS NULL LEFT JOIN nc_invoices i ON i.id=b.invoice_id
    WHERE b.status='held' OR b.status='planned' AND b.issue_on<? OR b.status='issued' AND i.status='issued' AND ${BALANCE_SQL}>0
      AND EXISTS(SELECT 1 FROM nc_billing_notices n WHERE n.invoice_id=i.id AND n.kind='invoice_issued' AND (n.status NOT IN ('pending','prepared','accepted','suppressed') OR n.status='pending' AND n.claimed_at IS NOT NULL))`, day)
  const mail = await Promise.all(rows.filter(row => row.status === 'issued').map(async row => FAILED_MAIL.includes((await invoiceDeliveryStatus(env, row.invoice_id)).status)))
  return { held: rows.filter(row => row.status !== 'issued').length, unsent: mail.filter(Boolean).length }
}
