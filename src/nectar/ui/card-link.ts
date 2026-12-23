import type { Row } from '../core'
import { quoted } from '../outside-text'
import { form, h, hidden } from './html'

export function cardLinkBody(p: Row, decider: boolean, day: (at: number) => unknown) {
  const { customer, cardLink } = p.impact, link = p.cardLink
  return h`<h2>Card link for one customer</h2>
    <p>${quoted(customer.name)} can put in a new card alone on the page this link opens, without signing in. ${cardLink.cards.length ? `In use now: ${cardLink.cards.map((card: Row) => `${card.brand} ending in ${card.last4}`).join(', ')}.` : 'No card is in use now.'}</p>
    <p>The page belongs to this customer only. It shows their cards, the subscriptions a card is for, and bills their bank refused. Whoever has the address can open it, so send it to the customer and nobody else.</p>
    <p>The link works for ${cardLink.days} days, or until a card is in use. Nectar sends nothing. A refused bill is charged only if the customer ticks it there.${cardLink.mode === 'test' ? ' Test cards only.' : ''}</p>
    ${cardLink.warning ? h`<p><strong>${cardLink.warning}</strong></p>` : ''}
    ${link ? h`<h3>The link</h3>${link.status === 'open' ? h`${link.address ? h`<p><code>${link.address}</code></p>` : ''}<p>Works until ${day(link.expiresAt)}.</p>${decider ? form('card_link.end', `/app/proposals/${p.id}`, hidden('proposal', p.id), 'End this link now', { secondary: true }) : ''}`
      : h`<p>${link.status === 'expired' ? 'This link has expired.' : 'This link has ended: a card is in use, a newer link took its place, or somebody ended it.'} Prepare a new one if the customer still needs it.</p>`}` : ''}`
}
