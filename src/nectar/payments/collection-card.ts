import type { Bindings } from '../../auth.server'
import { one, type Row } from '../core'
import { customerCard, type StripeClient } from './stripe'

/** The card an owner reviews and confirms for one issued invoice: the customer's
 * default, or, while they have chosen none, the card they saved when they joined
 * this invoice's subscription. A later default always wins. The buyer's default
 * choice never authorizes a debit; only the owner's exact confirmation charges. */
export async function collectionCard(env: Bindings, stripe: StripeClient, invoiceId: string, binding: { payerId: string; accountRef: string; customerRef: string }) {
  const joined = await one<Row>(env, `SELECT json_extract(a.method_json,'$.methodRef') AS method_ref FROM nc_payment_link_attributions a
    JOIN nc_invoices i ON i.subscription_id=a.subscription_id AND i.customer_id=a.customer_id
    WHERE i.id=? AND a.customer_id=? AND a.account_ref=? AND a.customer_ref=?`, invoiceId, binding.payerId, binding.accountRef, binding.customerRef)
  return customerCard(stripe, binding.customerRef, joined?.method_ref ?? null)
}
