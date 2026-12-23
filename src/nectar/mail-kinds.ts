// What each mail to a customer is. The Business relay stops mail to a person who opted out, unless it is `auth` or
// `transactional`. So this is the one place that says which mail is which, and no sender sets it itself.
import type { Bindings } from '../auth.server'
import { operatorMail } from '../mail.server.mjs'

/** `auth`: a sign-in link the customer just asked for. `transactional`: their own bill and its reminder, their own
 * payment or refund, and what happens to a subscription they hold. `null`: everything else, and whatever is in doubt.
 * A mail a person can write their own words into is `null`, because an offer could stand in it. */
const KINDS = {
  portal_sign_in: 'auth',
  invoice: 'transactional',
  invoice_reminder: 'transactional',
  payment_receipt: 'transactional',
  payment_failed: 'transactional',
  card_failed: 'transactional',
  card_expiring: 'transactional',
  prepaid_refund: 'transactional',
  subscription_renewal: 'transactional',
  subscription_terms_changed: 'transactional',
  /** What the buyer agreed to at signup, and again before their free trial becomes a paid term. Nectar's own words, with no offer. */
  signup_terms: 'transactional',
  trial_terms: 'transactional',
  /** Any of the above in the company's own words: a collections cadence, a notice or refund template. */
  own_words: null,
  /** The company's own archive copy of a bill goes to no customer. */
  invoice_archive: null,
  /** The proposer writes the body. */
  credit_correction: null,
  usage_correction: null,
  usage_alert: null,
  /** The company's own notice, which can carry an offer. */
  trial_ending: null,
  winback: null,
  certificate_reminder: null,
  erasure_confirmation: null,
} as const
export type CustomerMail = keyof typeof KINDS

export type CustomerSender =NonNullable<ReturnType<typeof operatorMail>>
export type MailResult = Awaited<ReturnType<CustomerSender['send']>>

/** The mail service for one sort of customer mail. */
export function customerMail(env: Bindings, name: CustomerMail): CustomerSender | undefined {
  const sender = operatorMail(env), kind = KINDS[name]
  return sender && kind ? { send: message => sender.send({ ...message, kind }) } : sender
}

/** When mail the relay put off may be tried again. Null when it was not put off, or the relay named no time. */
export const mailRetryAt = (result: Pick<MailResult, 'status' | 'retryAfterMs'>, at: number) =>
  result.status === 'rate_limited' && result.retryAfterMs ? at + result.retryAfterMs : null
