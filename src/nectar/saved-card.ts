// What an agent may promise about a customer's card, read from Stripe now. The
// state reports the customer's own choice. It grants no debit: a person still
// confirms each charge, and the bank can still decline it.
import type { Bindings } from '../auth.server'
import { requireRead, type Actor } from './actor'
import { assertMethodUsable } from './card-lifecycle'
import { clockInstant } from './clock'
import { all, insist, NectarError, one, type Row } from './core'
import { NativeStripeError, savedCard, stripeForAccount } from './payments/stripe'

export const SAVED_CARD_STATES = ['chosen', 'saved_not_chosen', 'none', 'unusable', 'unknown'] as const
export type SavedCardState = typeof SAVED_CARD_STATES[number]
export interface SavedCard { state: SavedCardState; brand: string | null; last4: string | null; next: string }

/** The page on which an existing customer pays an invoice that was issued to them. */
export const INVOICE_PAGE_HOW = 'POST /api/nectar/proposal.create {"kind":"amendment","title":"Pay page","payload":{"payment_link":true,"invoice":"INVOICE_ID"}}. After the owner approves, proposals/ID gives the address to send. The customer pays there by card, on the invoice they already have.'
export const BILL_EXISTING_HOW = `To bill an existing customer a one-time amount, first POST /api/nectar/proposal.create {"kind":"amendment","title":"Extra work","payload":{"one_off_invoice":true,"reference":"YOUR-LASTING-REFERENCE","customer":"ID or external_id","lines":[...],"due_date":"YYYY-MM-DD"}}. When a person has approved it, proposals/ID names the invoice. Then prepare its pay page: ${INVOICE_PAGE_HOW}`

const NEXT: Record<SavedCardState, string> = {
  chosen: 'The customer allowed this card for later invoices. A person still prepares and confirms each charge with collection.prepare, and the bank can decline it, so promise to ask for the charge, not the money.',
  saved_not_chosen: `A card is saved, but the customer did not allow later charges, so Nectar refuses to charge it. Do not promise a charge. ${BILL_EXISTING_HOW}`,
  none: `No card is saved. Do not promise a charge. ${BILL_EXISTING_HOW}`,
  unusable: `The customer allowed this card, but it has expired or the bank refused it for good. Do not promise a charge. ${BILL_EXISTING_HOW}`,
  unknown: 'Nectar could not read this customer’s card in Stripe just now, so do not promise a charge. Read it again later.',
}
const answer = (state: SavedCardState, card: { brand: string; last4: string } | null = null): SavedCard =>
  ({ state, brand: card?.brand ?? null, last4: card?.last4 ?? null, next: NEXT[state] })

/** A parent account pays its divisions' invoices, so the parent's card is the one that counts. */
const payerBindings = `SELECT b.* FROM nc_stripe_customer_bindings b JOIN nc_customers c ON c.id=b.customer_id
  WHERE b.customer_id=COALESCE((SELECT parent_id FROM nc_customer_hierarchies WHERE customer_id=?1),?1) AND c.erased_at IS NULL
  AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (b.id,c.id)) ORDER BY b.created_at,b.id`

export async function savedCardState(env: Bindings, customer: string): Promise<SavedCard> {
  const bindings = await all(env, payerBindings, customer)
  if (!bindings.length) return answer('none')
  // More than one Stripe account: which one collects depends on the invoice, so no single answer is true.
  if (bindings.length > 1) return answer('unknown')
  const binding: Row = bindings[0]!
  try {
    const { stripe } = await stripeForAccount(env, binding.account_ref)
    const { card, paymentMethodRef } = await savedCard(stripe, binding.stripe_customer_ref)
    const today = new Date(clockInstant(env)), expired = card.expYear * 12 + card.expMonth < today.getUTCFullYear() * 12 + today.getUTCMonth() + 1
    if (expired) return answer('unusable', card)
    try { await assertMethodUsable(env, binding.account_ref, binding.stripe_customer_ref, paymentMethodRef) } catch (error) {
      if (error instanceof NectarError && error.code === 'payment_method_unusable') return answer('unusable', card)
      throw error
    }
    return answer('chosen', card)
  } catch (error) {
    if (error instanceof NectarError && error.code === 'stripe_saved_card_required') return answer((error.detail as { card: 'saved_not_chosen' | 'none' }).card)
    // Stripe did not answer, or answered for another account or key.
    if (error instanceof NativeStripeError || error instanceof NectarError) return answer('unknown')
    throw error
  }
}

export async function customerSavedCard(env: Bindings, actor: Actor, customer: string) {
  requireRead(actor, 'customers'); requireRead(actor, 'payments')
  insist(await one(env, `SELECT 1 FROM nc_customers WHERE id=? AND erased_at IS NULL AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=nc_customers.id)`, customer), 'customer_not_found', 404)
  return { customer, ...await savedCardState(env, customer) }
}
