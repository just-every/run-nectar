// The customer's own page part for replacing the saved card. The words come from the consent that is saved with it.
import type { Bindings } from '../auth.server'
import { customerText } from './locale'
import { customerCards } from './portal-card'
import type { CustomerSession } from './portal-session'
import { h, hidden, raw } from './ui/html'

export async function portalCardPage(env: Bindings, session: CustomerSession, link: (path: string) => string, setup?: string) {
  const L = customerText(session.language, session.currency), offers = await customerCards(env, session)
  // Back from Stripe only that card is shown. Once it is settled nothing is asked any more.
  const back = setup ? offers.filter(offer => offer.latest?.id === setup) : [], cards = back.length ? back : offers
  const settled = back.length > 0 && ['complete', 'failed'].includes(back[0].latest!.status)
  return { shown: cards.length > 0, body: h`${cards.map(({ binding, card, latest, pending, wording, hash }) => h`<section class="card" data-saved-card="${card?.last4 ?? ''}"><h2>${L.t('card.heading')}</h2>
    ${card ? h`<p>${L.t('card.current', { brand: card.brand, last4: card.last4 })}</p>` : ''}
    ${latest?.status === 'complete' ? h`<p role="status">${L.t(latest.automatic ? 'card.done.automatic' : 'card.done')}</p>` : settled ? h`<p role="status">${L.t('card.expired')}</p>` : ''}
    ${pending ? h`<p role="status">${L.t('card.pending')}</p><form method="post" action="${link('/portal/payment-methods/replaced')}">${hidden('setup', pending)}<button>${L.t('card.use')}</button></form>` : ''}
    ${settled ? '' : h`<details${raw(pending || card ? '' : ' open')}><summary>${L.t(pending ? 'card.again' : card ? 'card.replace' : 'card.save')}</summary><p>${L.t('card.explain')}</p>
    <form method="post" action="${link('/portal/payment-methods/replace')}">${hidden('binding', binding)}${hidden('consent_hash', hash)}
      <p><label><input type="checkbox" name="confirm" required> ${wording.save}${wording.charges ? '' : ` ${wording.default}`}</label></p>
      ${wording.charges ? h`<p><label><input type="checkbox" name="automatic_charges" required> ${wording.charges.map(words => words.text).join(' ')}</label></p>` : ''}
      <button>${L.t('checkout.continue')}</button></form></details>`}</section>`)}` }
}
