import type { Bindings } from '../auth.server'
import { requireCapability, requireRead, type Actor } from './actor'
import { BALANCE_SQL } from './balance-sql'
import { requireBusiness } from './business'
import { clockInstant } from './clock'
import { insist, stmt, type Row } from './core'
import { today } from './dates'
import { serviceEndSql } from './renewal-sql'

/** The ticket projection deliberately selects only fields that can appear beside a ticket. */
export async function supportContext(env: Bindings, actor: Actor, id: string) {
  if (actor.kind === 'agent') {
    requireCapability(actor, 'happytohelp.read')
    insist(actor.supportCustomer === id, 'forbidden', 403)
  } else {
    for (const family of ['customers', 'subscriptions', 'invoices', 'payments'] as const) requireRead(actor, family)
  }
  const day = today((await requireBusiness(env)).timezone, clockInstant(env))
  const [customers, plans, invoices] = await env.DB.batch<Row>([
    stmt(env, 'SELECT id, name, currency FROM nc_customers WHERE id=? AND erased_at IS NULL', id),
    stmt(env, `SELECT s.id AS subscription_id, pr.name AS product, p.nickname AS price, i.quantity
      FROM nc_subscriptions s JOIN nc_items i ON i.subscription_id=s.id
      JOIN nc_prices p ON p.id=i.price_id JOIN nc_products pr ON pr.id=p.product_id
      WHERE s.customer_id=? AND s.start_date<=? AND ${serviceEndSql()}>?
        AND i.effective_from<=? AND (i.effective_to IS NULL OR i.effective_to>?)
      ORDER BY s.start_date,s.id,pr.name,i.id`, id, day, day, day, day),
    stmt(env, `WITH receivables AS (
      SELECT i.number,i.due_date,i.currency,i.total_cents,${BALANCE_SQL} AS balance_cents
      FROM nc_invoices i WHERE i.customer_id=? AND i.status='issued'
      UNION ALL
      SELECT i.number,i.due_date,upper(i.currency),i.total_cents,i.remaining_cents
        - COALESCE((SELECT SUM(amount_cents) FROM nc_imported_collections WHERE invoice_id=i.id AND charge_ref IS NOT NULL AND collected_on IS NOT NULL),0)
        - COALESCE((SELECT SUM(amount_cents) FROM nc_processor_cash_imported_applications WHERE invoice_id=i.id AND status='collected'),0)
      FROM nc_incumbent_invoices i WHERE i.customer_id=? AND i.document_kind='invoice' AND i.status='open'
    ) SELECT * FROM receivables WHERE balance_cents>0 ORDER BY due_date,number`, id, id),
  ])
  const customer = customers.results[0]
  insist(customer, 'customer_not_found', 404)
  const totals = new Map<string, number>()
  for (const invoice of invoices.results) {
    totals.set(invoice.currency, (totals.get(invoice.currency) ?? 0) + invoice.balance_cents)
  }
  if (!totals.size) totals.set(customer.currency, 0)
  const outstanding = Array.from(totals, ([currency, balance_cents]) => ({ currency, balance_cents }))
  return { customer, planItems: plans.results, openInvoices: invoices.results, outstanding }
}
