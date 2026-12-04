// Transaction currencies are fixed facts; reporting conversion never relabels them.
import type { Bindings } from '../auth.server'
import { guard, insist, one } from './core'

import { BILLING_CURRENCIES } from './currency-codes'

export { BILLING_CURRENCIES } from './currency-codes'
/** Currencies Nectar invoices and records payments in, with no in-app collection: payments are recorded by hand. */
export const MANUAL_ONLY_CURRENCIES: readonly string[] = ['AUD', 'NZD']
export type BillingCurrency = typeof BILLING_CURRENCIES[number]
export function billingCurrency(value: unknown, fallback: BillingCurrency = 'USD'): BillingCurrency {
  const currency = value === undefined || value === null || value === '' ? fallback : String(value).toUpperCase()
  insist(BILLING_CURRENCIES.includes(currency as BillingCurrency), 'unsupported_currency')
  return currency as BillingCurrency
}
export function assertSameCurrency(left: unknown, right: unknown) {
  insist(billingCurrency(left) === billingCurrency(right), 'currency_mismatch', 409)
}
export function customerCurrencyGuard(env: Bindings, id: string, currency: unknown) {
  return guard(env, 'currency_mismatch', 'EXISTS(SELECT 1 FROM nc_customers WHERE id=? AND currency=?)', id, billingCurrency(currency))
}
export function invoiceCurrencyGuard(env: Bindings, id: string, currency: unknown) {
  return guard(env, 'currency_mismatch', 'EXISTS(SELECT 1 FROM nc_invoices WHERE id=? AND currency=?)', id, billingCurrency(currency))
}
/** Use before a path whose amounts still assume USD. Do not silently convert it. */
export async function requireUsdCurrency(env: Bindings, scope: { customerId?: string; invoiceId?: string; subscriptionId?: string }) {
  const row = scope.invoiceId ? await one(env, 'SELECT currency FROM nc_invoices WHERE id=?', scope.invoiceId)
    : scope.subscriptionId ? await one(env, 'SELECT c.currency FROM nc_customers c JOIN nc_subscriptions s ON s.customer_id=c.id WHERE s.id=?', scope.subscriptionId)
    : await one(env, 'SELECT currency FROM nc_customers WHERE id=?', scope.customerId ?? '')
  insist(row && billingCurrency(row.currency) === 'USD', 'currency_path_not_supported', 409)
}
/** Use before a total that adds amounts without converting them: every record in scope is in `currency`, or the
 * caller refuses and the daily-rate currency report is the place to read them. */
export async function requireReportingCurrency(env: Bindings, currency: BillingCurrency, customer: string | null = null) {
  customer=customer||null
  insist(!await one(env, `SELECT 1 FROM nc_invoices WHERE currency<>? AND status<>'discarded' AND (? IS NULL OR customer_id=?)
    UNION ALL SELECT 1 FROM nc_payments WHERE currency<>? AND (? IS NULL OR customer_id=?)
    UNION ALL SELECT 1 FROM nc_customers c JOIN nc_subscriptions s ON s.customer_id=c.id WHERE c.currency<>? AND (? IS NULL OR c.id=?) LIMIT 1`,currency,customer,customer,currency,customer,customer,currency,customer,customer),
    currency === 'USD' ? 'usd_report_requires_currency_report' : 'mixed_currency_report_requires_currency_report', 409)
}
export async function requireUsdReporting(env: Bindings, customer: string | null = null) {
  await requireReportingCurrency(env, 'USD', customer)
}
