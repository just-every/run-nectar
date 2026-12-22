import type { Bindings } from '../auth.server'
import { insist } from './core'
import { modeOf } from './live-payment-links'
import { stripeForAccount } from './payments/stripe'

/** Account identity alone cannot distinguish a live key from a test key. Check
 * a mode-bearing read before any signup mutation, including customer creation. */
export async function paymentLinkStripe(env:Bindings,account:string|null,terms:{livemode?:unknown}) {
  const selected=await stripeForAccount(env,account),balance=await selected.stripe('/balance'),live=modeOf(terms)==='live'
  insist(balance.object==='balance'&&balance.livemode===live,live?'payment_link_mode_changed':'payment_link_test_mode_required',409)
  return selected
}
