// A subscription link can carry automatic charges: the owner approves them with
// the link, and each buyer authorizes them at signup in these exact words.
import type { Bindings } from '../auth.server'
import type { customerText } from './locale'
import { selectedRetryPolicy } from './retry-policy'

export interface StandingRetry { maxAttempts: number; windowDays: number }
interface Charging { debitAuthority: boolean; retry?: StandingRetry }

/** The owner's default retry policy, frozen into the terms the owner and the buyer accept. */
export async function standingRetry(env: Bindings): Promise<StandingRetry> {
  const { policy } = await selectedRetryPolicy(env, { id: '', customer_id: '' }, 'card')
  return { maxAttempts: policy.maxAttempts, windowDays: policy.windowDays }
}

export const retryLimit = (retry: StandingRetry) => retry.maxAttempts > 1
  ? `A declined charge may be tried again: at most ${retry.maxAttempts} attempts in total for one invoice within ${retry.windowDays} days. A card the bank refused for good is not tried again.`
  : 'A declined charge is not tried again.'

/** What the owner approves. Null for a link without automatic charges. */
export const standingApproval = (terms: Charging) => terms.debitAuthority && terms.retry
  ? `Automatic charges: each issued invoice of this subscription is charged to the card the buyer saves at signup, without another confirmation by you or the buyer. ${retryLimit(terms.retry)} The buyer must agree to this at signup. The buyer can stop it in the customer portal, and the owner on the subscription’s page. Closing the link does not stop it for buyers who already signed up.`
  : null

/** The buyer's words. They are saved whole in the consent record. */
export function standingWording(terms: Charging & { merchant: string }, L: ReturnType<typeof customerText>) {
  const retry = terms.retry!
  const retries = retry.maxAttempts > 1 ? L.t('paymentLink.standing.retries', { count: retry.maxAttempts, days: retry.windowDays }) : L.t('paymentLink.standing.noRetry')
  return { text: `${L.t('paymentLink.standing.authorize', { merchant: terms.merchant })} ${retries} ${L.t('paymentLink.standing.stopHow', { merchant: terms.merchant })}`, ...retry }
}
