// Transaction currencies are fixed facts; reporting conversion never relabels them.
import type { Bindings } from '../auth.server'
import { all, guard, insist, one } from './core'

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
export async function requireUsdCurrency(env: Bindings, scope: { subscriptionId: string }) {
  const row = await one(env, 'SELECT c.currency FROM nc_customers c JOIN nc_subscriptions s ON s.customer_id=c.id WHERE s.id=?', scope.subscriptionId)
  insist(row && billingCurrency(row.currency) === 'USD', 'currency_path_not_supported', 409)
}

const RECORDED = `SELECT currency,customer_id FROM nc_invoices WHERE status<>'discarded'
  UNION ALL SELECT currency,customer_id FROM nc_payments
  UNION ALL SELECT c.currency,c.id FROM nc_customers c JOIN nc_subscriptions s ON s.customer_id=c.id`
// A report also adds credit granted before any invoice, and the history moved in from the last biller.
const EARLIER = `SELECT c.currency,c.id AS customer_id FROM nc_customers c JOIN nc_balance_entries b ON b.customer_id=c.id
  UNION ALL SELECT UPPER(COALESCE(currency,'USD')),customer_id FROM nc_incumbent_invoices
  UNION ALL SELECT UPPER(COALESCE(currency,'USD')),customer_id FROM nc_incumbent_history WHERE amount_cents IS NOT NULL`
const mixedCode = (currency: BillingCurrency) => currency === 'USD' ? 'usd_report_requires_currency_report' : 'mixed_currency_report_requires_currency_report'
export const workspaceCurrency = async (env: Bindings) => billingCurrency((await one(env, 'SELECT currency FROM nc_business WHERE singleton=1'))?.currency)

/** Said on a bill that is not in the company's own currency. Information for whoever approves it, never a block. */
export const foreignBill = (currency: string, own: string) => currency === own ? null
  : `This bill is in ${currency}. The company’s own currency is ${own}. Nectar does not convert it: the customer owes and pays ${currency}, and is billed in ${currency} from now on.`

/** The currencies these records use, the company's own first; its own alone when there are no records. */
export function currenciesOf(rows: { currency?: unknown }[], own: BillingCurrency): BillingCurrency[] {
  const used = new Set(rows.map(row => billingCurrency(row.currency)))
  return used.size ? [...used].sort((a, b) => Number(b === own) - Number(a === own) || a.localeCompare(b)) : [own]
}

/** The one currency every record in scope already uses: the workspace currency, or USD. Null when a total would
 * mix currencies; it then needs the recorded daily rates, or refuses. */
export async function nativeReportingCurrency(env: Bindings, customer: string | null = null): Promise<BillingCurrency | null> {
  const used = (await Promise.all([RECORDED, EARLIER].map(source =>
    all(env, `SELECT DISTINCT currency FROM (${source}) WHERE (?1 IS NULL OR customer_id=?1)`, customer || null)))).flat().map(row => row.currency)
  const workspace = await workspaceCurrency(env)
  return [workspace, 'USD' as const].find(currency => used.every(value => value === currency)) ?? null
}
/** For a report with no daily-rate form: its one currency, or a refusal. */
export async function requireNativeReporting(env: Bindings, customer: string | null = null): Promise<BillingCurrency> {
  const currency = await nativeReportingCurrency(env, customer)
  if (!currency) insist(false, mixedCode(await workspaceCurrency(env)), 409)
  return currency
}
const NATIVE_ONLY = new Set(['ar', 'mrr', 'unbilled', 'credit-balances'])
/** The currency a money report adds in. Where records mix, the reports with a daily-rate form use recorded USD rates. */
export const reportCurrency = async (env: Bindings, metric: string, customer: string | null): Promise<BillingCurrency> =>
  NATIVE_ONLY.has(metric) ? requireNativeReporting(env, customer) : await nativeReportingCurrency(env) ?? 'USD'
