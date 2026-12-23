// Every payment as CSV, split into what it paid, what was given back and what is still the
// customer's. The parts of one payment add up to its amount.
import type { Bindings } from '../auth.server'
import { requireCapability, requireRead, type Actor } from './actor'
import { all } from './core'
import { plainMoney } from './decimal'
import { paymentFacts, paymentTotals } from './payment-matching'
import { csv, file } from './exports'
import { UNALLOCATED_SQL } from './receivables'

const HEADER = ['payment_id', 'received_on', 'customer_external_id', 'customer', 'method', 'reference', 'currency', 'amount', 'use', 'invoice_number', 'part_amount', 'sent_back', 'sent_back_json']

export async function paymentsCsv(env: Bindings, actor: Actor) {
  requireCapability(actor, 'export')
  requireRead(actor, 'payments')
  requireRead(actor, 'invoices')
  const rows = await all(env, `WITH parts AS (
      SELECT a.payment_id,1 AS part,'paid_invoice' AS used,i.number,a.amount_cents AS cents FROM nc_allocations a JOIN nc_invoices i ON i.id=a.invoice_id
      UNION ALL SELECT payment_id,2,'returned',NULL,amount_cents FROM nc_balance_entries WHERE kind='return'
      UNION ALL SELECT p.id,3,'held_for_customer',NULL,${UNALLOCATED_SQL} FROM nc_payments p WHERE ${UNALLOCATED_SQL}<>0)
    SELECT p.id,p.received_on,c.external_id,c.name,p.method,p.reference,p.currency,p.amount_cents,parts.used,parts.number,parts.cents
    FROM nc_payments p JOIN nc_customers c ON c.id=p.customer_id JOIN parts ON parts.payment_id=p.id
    ORDER BY p.received_on,p.recorded_at,p.id,parts.part,parts.number`)
  // Money sent back later leaves the payment and its bill as they were, so it has columns of its own.
  const facts = await paymentFacts(env, [...new Set(rows.map(r => r.id as string))])
  const sentBack = (id: string) => { const { refunds } = facts.get(id)!; return [plainMoney(paymentTotals(facts.get(id)!).refunded_cents), JSON.stringify(refunds.map(r => ({ on: r.date, amount: plainMoney(r.amount_cents), reference: r.reference, kind: r.kind })))] }
  return file(csv(HEADER, rows.map(r => [r.id, r.received_on, r.external_id, r.name, r.method, r.reference, r.currency, plainMoney(r.amount_cents), r.used, r.number, plainMoney(r.cents), ...sentBack(r.id)])), 'nectar-payments.csv', 'text/csv; charset=utf-8')
}
