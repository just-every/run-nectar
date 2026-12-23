// The owner's view of the automatic charges a buyer authorized at signup.
import { can, type Actor } from '../actor'
import type { standingState } from '../standing-collection'
import { retryLimit } from '../standing-terms'
import { check, form, h, hidden } from './html'

type State = NonNullable<Awaited<ReturnType<typeof standingState>>>
const day = (at: number) => new Date(at).toISOString().slice(0, 10)
const PAUSED = {
  approval: 'Paused: the approval of the payment link no longer stands, because the person who approved it or its owner lost that role. Unpaid invoices wait and need another way to be paid.',
  mode: 'Paused: live payment links are off, or the Stripe key or account changed. Nothing is charged until that is restored; an invoice older than 14 days is then left to you.',
}

export function standingCollectionSection(state: State | null, actor: Actor) {
  if (!state) return ''
  return h`<section class="card" id="automatic-charges" data-automatic-charges="${state.status}"><h2>Automatic charges</h2>
    ${state.status === 'stopped' ? h`<p>Stopped by the ${state.stoppedBy} on ${day(state.stoppedAt!)}. Collect later invoices in the ordinary way.</p>`
      : h`<p>${state.paused ? PAUSED[state.paused] : 'On. Nectar charges each issued invoice of this subscription once, without another confirmation.'}</p>
        <p>Card: ${state.card.brand} ending ${state.card.last4}, ${state.replacedAt ? `which the customer put in place of the earlier one on ${day(state.replacedAt)}` : 'saved at signup'}. Only the customer can replace it, at Payment methods in their portal.</p><p>${retryLimit(state.retry)}</p>`}
    <p>The customer agreed on ${day(state.authorizedAt)}: “${state.wording}”</p>
    ${state.status !== 'stopped' && actor.kind === 'member' && actor.role === 'owner' && can(actor, 'approve') ? form('standing.collection.withdraw', `/app/subscriptions/${state.subscription}`, h`${hidden('subscription', state.subscription)}${check('Stop automatic charges for this subscription. This cannot be turned on again here; the customer would sign up again.', 'confirm')}`, 'Stop automatic charges', { secondary: true }) : ''}</section>`
}
