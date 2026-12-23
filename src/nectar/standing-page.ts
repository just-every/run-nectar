// What the customer sees of the automatic charges they authorized, and the button that stops them.
import type { Bindings } from '../auth.server'
import { customerText } from './locale'
import type { CustomerSession } from './portal-session'
import { customerStandingStates, type standingState } from './standing-collection'
import { h, hidden } from './ui/html'

type State = NonNullable<Awaited<ReturnType<typeof standingState>>>

export const standingSection = (state: State, L: ReturnType<typeof customerText>, action: string, portal = false) => h`<h3>${L.t('paymentLink.standing.heading')}</h3>
  ${state.status === 'stopped' ? h`<p>${L.t('paymentLink.standing.stopped')}</p>` : h`<p>${L.t(state.status === 'paused' ? 'paymentLink.standing.paused' : 'paymentLink.standing.active')}</p><p>${state.wording}</p>
    <form method="post" action="${action}">${portal ? hidden('subscription', state.subscription) : ''}<p><label><input type="checkbox" name="confirm" required> ${L.t('paymentLink.standing.stopConfirm')}</label></p><button>${L.t('paymentLink.standing.stop')}</button></form>`}`

export async function portalStandingPage(env: Bindings, session: CustomerSession, link: (path: string) => string) {
  const L = customerText(session.language, session.currency)
  return h`${(await customerStandingStates(env, session.customer)).map(state => h`<section class="card" data-automatic-charges="${state.status}">${standingSection(state, L, link('/portal/payment-methods/automatic'), true)}</section>`)}`
}
