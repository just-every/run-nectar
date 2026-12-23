// A buyer who left the optional box empty has a saved card that nobody may charge.
// The page they finished on says so and lets them allow it, for as long as that
// browser holds the page. The choice is the buyer's own and moves no money.
import type { Bindings } from '../auth.server'
import { commit, insist, newId, one, parseJson, stmt, type Row } from './core'
import { customerText } from './locale'
import { modeOf } from './live-payment-links'
import { linkTerms } from './payment-links'
import { providerCustomer } from './payment-links-provider'
import { attemptGuard, paymentLinkAttemptView } from './payment-links-state'
import { paymentLinkStripe } from './payment-links-stripe'
import { setHostedDefault } from './payments/hosted-setup'
import { providerReference } from './payments/stripe'
import { h } from './ui/html'

/** Null when the page has no such choice: not a finished subscription signup. */
export async function laterCharges(env: Bindings, attempt: Row): Promise<'allowed' | 'not_allowed' | null> {
  if (attempt.status !== 'complete' || !attempt.subscription_id) return null
  const row = await one(env, 'SELECT default_choice FROM nc_payment_link_attributions WHERE id=?', attempt.id)
  return row ? row.default_choice ? 'allowed' : 'not_allowed' : null
}

/** The buyer's words are kept before Stripe is asked, and the record says "allowed" only after Stripe did it. Repeating it is safe. */
export async function allowLaterCharges(env: Bindings, link: Row, initial: Row) {
  let attempt = initial
  const state = await laterCharges(env, attempt)
  insist(state, 'payment_link_state_changed', 409)
  if (state === 'allowed') return paymentLinkAttemptView(attempt)
  const terms = linkTerms(link), livemode = modeOf(terms) === 'live', { stripe } = await paymentLinkStripe(env, link.account_ref, terms)
  const method = providerReference(parseJson<Row>(attempt.method_json, {}).methodRef)
  const chosen = async () => (await providerCustomer(stripe, attempt, livemode)).invoice_settings?.default_payment_method ?? null
  const before = await chosen()
  insist(!before || providerReference(before) === method, 'payment_link_default_changed', 409)
  if (!attempt.default_choice) {
    const L = customerText(attempt.language)
    await commit(env, [attemptGuard(env, attempt), stmt(env, 'UPDATE nc_payment_link_attempts SET default_choice=1,revision=? WHERE id=?', newId(), attempt.id)],
      { actor: 'customer:payment-link', action: 'payment_link.default.claim', subject: attempt.id, detail: { link: link.id, customer: attempt.customer_id, wording: { language: L.tag, text: L.t('paymentLink.default') } } })
    attempt = (await one(env, 'SELECT * FROM nc_payment_link_attempts WHERE id=?', attempt.id))!
  }
  if (!before) await setHostedDefault(stripe, attempt.customer_ref, method, attempt.id, livemode)
  await commit(env, [attemptGuard(env, attempt), stmt(env, 'UPDATE nc_payment_link_attributions SET default_choice=1 WHERE id=?', attempt.id)],
    { actor: 'customer:payment-link', action: 'payment_link.default.complete', subject: attempt.id, detail: { link: link.id, customer: attempt.customer_id, debitAuthority: false } })
  return paymentLinkAttemptView(attempt)
}

/** What the finished page says about later charges. */
export function laterChargesPart(L: ReturnType<typeof customerText>, attempt: Row, state: 'allowed' | 'not_allowed' | null) {
  if (!state) return ''
  if (state === 'allowed') return h`<p>${L.t('paymentLink.allowed')}</p>`
  return h`<p><strong>${L.t('paymentLink.notAllowed')}</strong></p>
    <form method="post" action="/pay-links/attempts/${attempt.id}/allow"><p><label><input type="checkbox" name="confirm" value="true" required> ${L.t('paymentLink.default')}</label></p><button>${L.t('paymentLink.allow')}</button></form>`
}
