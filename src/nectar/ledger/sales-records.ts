// Nectar's own records behind the sales ledger, up to a cut-off instant. Reads only.
import type { Bindings } from '../../auth.server'
import { all, type Row } from '../core'
import { cashRefunds } from '../processor-reports'

/** Rows recorded before `before`; documents and receipts dated up to `to`. */
export async function salesRecords(env: Bindings, to: string, before: number) {
  const [customers, invoices, credits, payments, allocations, writeOffs, recoveries, refunds, prepaidRefunds,
    processorRefunds, reversals, balance, carried, postings, sends] = await Promise.all([
    all(env, `SELECT c.id,c.name,c.billing_email,c.currency,c.billing_entity_id,c.erased_at,p.contact_id
      FROM nc_customers c LEFT JOIN nc_pantry_contacts p ON p.customer_id=c.id`),
    all(env, `SELECT i.id,i.customer_id,i.number,i.issue_date,i.due_date,i.currency,i.subtotal_cents,i.tax_cents,i.total_cents,
        i.calculation_json,i.billing_entity_id,f.tax_json AS kept_tax_json,
        (SELECT json_extract(p.quote_json,'$.originalTax') FROM nc_plan_changes p WHERE p.invoice_id=i.id) AS plan_tax_json,
        COALESCE((SELECT SUM(l.amount_cents) FROM nc_invoice_lines l WHERE l.invoice_id=i.id AND l.taxable=1),0) AS taxable_cents,
        EXISTS(SELECT 1 FROM nc_invoice_lines l WHERE l.invoice_id=i.id AND l.kind='prepaid_purchase') AS prepaid
      FROM nc_invoices i LEFT JOIN nc_erasure_financial f ON f.kind='invoice' AND f.record_id=i.id
      WHERE i.status='issued' AND i.issue_date<=? ORDER BY i.issue_date,i.id`, to),
    all(env, 'SELECT * FROM nc_credit_notes WHERE issued_at<? ORDER BY issued_at,rowid', before),
    all(env, 'SELECT * FROM nc_payments WHERE received_on<=? ORDER BY received_on,recorded_at,id', to),
    all(env, 'SELECT * FROM nc_allocations WHERE allocated_at<? ORDER BY allocated_at,rowid', before),
    all(env, "SELECT * FROM nc_write_offs WHERE status='executed' AND approved_at<? ORDER BY approved_at,rowid", before),
    all(env, 'SELECT * FROM nc_write_off_recoveries WHERE recorded_at<? ORDER BY recorded_at,rowid', before),
    // Not cut at `before`: a credit in the period can belong to money that went back after it.
    all(env, `SELECT id,invoice_id,payment_id,credit_id,amount_cents,reason,refund_ref,completed_at,
        json_extract(quote_json,'$.paymentReturn.returnedOn') AS returned_on,json_type(quote_json,'$.processorRefund') IS NOT NULL AS made_in_processor
      FROM nc_invoice_refunds WHERE status='completed' AND destination='original' ORDER BY completed_at,rowid`),
    all(env, "SELECT id,payment_id,amount_cents,credit_id,reason,refunded_on FROM nc_prepaid_refunds WHERE status='refunded' AND refunded_on<=? ORDER BY refunded_on,id", to),
    // The processor's own movement gives a refund made there one lasting date, before and after its credit.
    all(env, `SELECT r.refund_ref,r.amount,r.payment_id,r.invoice_id,COALESCE((SELECT MIN(e.at) FROM nc_cash_refund_evidence e
        WHERE e.transaction_id IS NOT NULL AND e.account_ref=r.account_ref AND e.refund_ref=r.refund_ref),r.at) AS at
      FROM (${cashRefunds}) r WHERE r.payment_id IS NOT NULL AND (r.native_id IS NULL OR EXISTS(
        SELECT 1 FROM nc_invoice_refunds n WHERE n.id=r.native_id AND json_type(n.quote_json,'$.processorRefund') IS NOT NULL)) ORDER BY r.at`),
    all(env, `SELECT r.*,a.payment_id FROM nc_processor_reversals r JOIN nc_allocations a ON a.id=r.allocation_id
      WHERE r.occurred_at<? ORDER BY r.occurred_at,r.rowid`, before),
    all(env, `SELECT e.*,q.reason FROM nc_balance_entries e JOIN nc_balance_requests q ON q.id=e.request_id
      WHERE e.kind IN ('goodwill','return') AND e.created_at<? ORDER BY e.created_at,e.rowid`, before),
    all(env, 'SELECT * FROM nc_usage_credit_applications WHERE applied_at<? ORDER BY applied_at,rowid', before),
    all(env, "SELECT id FROM nc_pantry_postings WHERE kind='payment'"),
    all(env, "SELECT json_extract(detail,'$.at') AS at FROM nc_audit WHERE action='pantry.send' ORDER BY seq"),
  ])
  const index = (rows: Row[]) => new Map(rows.map(row => [row.id as string, row]))
  return { customers: index(customers), invoices: index(invoices), credits: index(credits), payments: index(payments), allocations,
    writeOffs, recoveries, refunds, prepaidRefunds, processorRefunds, reversals, balance, carried,
    posted: new Set(postings.map(row => row.id as string)), sends: sends.map(row => Number(row.at)) }
}
export type SalesRecords = Awaited<ReturnType<typeof salesRecords>>
