// Nectar's own records behind the sales ledger, up to a cut-off instant. Reads only.
import type { Bindings } from '../../auth.server'
import { REFUND_REVERSAL_SQL } from '../balance-sql'
import { all, type Row } from '../core'
import { statedDay } from '../money-back'
import { cashRefunds, observedRefunds } from '../processor-reports'
import { booksSends } from './books-sent'

/** Rows recorded before `before`; documents and receipts dated up to `to`. Allocations, recoveries and money
 * that went back are not cut: money matched after `to` can count from a day before it. */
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
    all(env, 'SELECT * FROM nc_allocations ORDER BY allocated_at,rowid'),
    all(env, "SELECT * FROM nc_write_offs WHERE status='executed' AND approved_at<? ORDER BY approved_at,rowid", before),
    all(env, 'SELECT * FROM nc_write_off_recoveries ORDER BY recorded_at,rowid'),
    // A credit in the period can also belong to money that went back after it.
    // `failed` is Nectar's own rule: the processor says so, or its evidence of the money is gone.
    all(env, `SELECT r.id,r.invoice_id,r.payment_id,r.credit_id,r.amount_cents,r.reason,r.completed_at,MAX(COALESCE(r.claimed_at,0),r.completed_at) AS recorded_at,
        COALESCE(r.refund_ref,json_extract(r.quote_json,'$.processorRefund.reference')) AS refund_ref,
        json_extract(r.quote_json,'$.paymentReturn.returnedOn') AS returned_on,json_extract(r.quote_json,'$.paymentReturn.reference') AS returned_reference,json_extract(r.proof_json,'$.countsOn') AS counts_on,
        k.number AS credit_number,k.issued_at AS credited_at,json_type(r.quote_json,'$.processorRefund') IS NOT NULL AS made_in_processor,
        COALESCE(o.status IN ('failed','canceled'),0)
          OR (r.id IN (${observedRefunds}) AND NOT EXISTS(SELECT 1 FROM (${cashRefunds}) c WHERE c.native_id=r.id)) AS failed
      FROM nc_invoice_refunds r LEFT JOIN nc_credit_notes k ON k.id=r.credit_id LEFT JOIN nc_processor_objects o ON o.kind='refund' AND o.object_ref=COALESCE(r.refund_ref,json_extract(r.quote_json,'$.processorRefund.reference'))
        AND o.account_ref=COALESCE(json_extract(r.quote_json,'$.proof.accountRef'),json_extract(r.quote_json,'$.processorRefund.accountRef'))
      WHERE r.status='completed' AND r.destination='original' ORDER BY r.completed_at,r.rowid`),
    all(env, `SELECT r.id,r.payment_id,r.amount_cents,r.credit_id,r.reason,r.refunded_on,k.number AS credit_number,k.issued_at AS credited_at
      FROM nc_prepaid_refunds r LEFT JOIN nc_credit_notes k ON k.id=r.credit_id WHERE r.status='refunded' AND r.refunded_on<=? ORDER BY r.refunded_on,r.id`, to),
    // The processor's own movement gives a refund made there one lasting date, before and after its credit.
    all(env, `SELECT r.refund_ref,r.amount,r.payment_id,r.invoice_id,(SELECT MIN(z.occurred_at) FROM nc_processor_reversals z WHERE z.account_ref=r.account_ref AND z.source_ref=r.refund_ref) AS reopened_at,COALESCE((SELECT MIN(e.at) FROM nc_cash_refund_evidence e
        WHERE e.transaction_id IS NOT NULL AND e.account_ref=r.account_ref AND e.refund_ref=r.refund_ref),r.at) AS at
      FROM (${cashRefunds}) r WHERE r.payment_id IS NOT NULL AND (r.native_id IS NULL OR EXISTS(
        SELECT 1 FROM nc_invoice_refunds n WHERE n.id=r.native_id AND json_type(n.quote_json,'$.processorRefund') IS NOT NULL)) ORDER BY r.at`),
    all(env, `SELECT r.*,a.payment_id FROM nc_processor_reversals r JOIN nc_allocations a ON a.id=r.allocation_id
      WHERE NOT ${REFUND_REVERSAL_SQL} ORDER BY r.occurred_at,r.rowid`),
    all(env, `SELECT e.*,q.reason,q.reference,${statedDay('q')} AS returned_on FROM nc_balance_entries e JOIN nc_balance_requests q ON q.id=e.request_id
      WHERE e.kind IN ('goodwill','return') AND e.created_at<? ORDER BY e.created_at,e.rowid`, before),
    all(env, 'SELECT * FROM nc_usage_credit_applications WHERE applied_at<? ORDER BY applied_at,rowid', before),
    all(env, "SELECT id FROM nc_pantry_postings WHERE kind='payment'"),
    booksSends(env),
  ])
  const index = (rows: Row[]) => new Map(rows.map(row => [row.id as string, row]))
  return { customers: index(customers), invoices: index(invoices), credits: index(credits), payments: index(payments), allocations,
    writeOffs, recoveries, refunds, prepaidRefunds, processorRefunds, reversals, balance, carried,
    posted: new Set(postings.map(row => row.id as string)), sends }
}
export type SalesRecords = Awaited<ReturnType<typeof salesRecords>>
