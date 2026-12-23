// Preparing a card link: an agent names the customer, an owner or finance
// person says yes, and the approved proposal gives the address to send. Nectar
// sends nothing and charges nobody by this.
import type { Bindings } from '../auth.server'
import { CARD_LINK_DAYS, cardLinkOrigin } from './card-link'
import { insist, one, type Row } from './core'
import { Input } from './input'
import { cardPlaces } from './portal-card'

export async function cardLinkPlan(env: Bindings, payload: Row) {
  const input = Input.of(payload)
  input.only(['card_link', 'customer'])
  const asked = input.text('customer', { max: 200 })
  const customer = await one(env, `SELECT id,name FROM nc_customers WHERE (id=?1 OR external_id=?1) AND status='active' AND erased_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=nc_customers.id) ORDER BY id=?1 DESC LIMIT 1`, asked)
  insist(customer, 'customer_not_found', 404)
  const { origin, revision } = await cardLinkOrigin(env), places = await cardPlaces(env, customer.id)
  insist(places.length, 'card_page_unavailable', 409)
  return {
    normalized: { card_link: true, customer: customer.id as string },
    impact: { customer: { id: customer.id, name: customer.name }, cardLink: { days: CARD_LINK_DAYS, host: new URL(origin).host, mode: places[0]!.mode, cards: places.flatMap(({ card }) => card ? [{ brand: card.brand, last4: card.last4 }] : []) } },
    basis: { portal: revision, bindings: places.map(({ binding, mode }) => [binding.id, binding.revision, mode]) },
  }
}
