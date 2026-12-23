// Preparing a card link: an agent names the customer, an owner or finance
// person says yes, and the approved proposal gives the address to send. Nectar
// sends nothing and charges nobody by this.
import type { Bindings } from '../auth.server'
import { CARD_LINK_DAYS, cardLinkOrigin } from './card-link'
import { insist, one, type Row } from './core'
import { Input } from './input'
import { customerSourceSql } from './movein/sources'
import { cardPlaces } from './portal-card'

/** Nectar charges only its own bills, but the default card belongs to the Stripe customer, and Stripe charges it too. */
const OLD_STRIPE = 'This customer moved in from Stripe. The new card becomes their default card there too, so Stripe can charge it for a subscription still running or an invoice still open there. Stop those in Stripe before you send the link.'

export async function cardLinkPlan(env: Bindings, payload: Row) {
  const input = Input.of(payload)
  input.only(['card_link', 'customer'])
  const asked = input.text('customer', { max: 200 })
  const customer = await one(env, `SELECT id,name,origin='import' AND ${customerSourceSql('provider_ref')} IS 'stripe' AS from_stripe FROM nc_customers WHERE (id=?1 OR external_id=?1) AND status='active' AND erased_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=nc_customers.id) ORDER BY id=?1 DESC LIMIT 1`, asked)
  insist(customer, 'customer_not_found', 404)
  const { origin, revision } = await cardLinkOrigin(env), places = await cardPlaces(env, customer.id)
  insist(places.length, 'card_page_unavailable', 409)
  return {
    normalized: { card_link: true, customer: customer.id as string },
    impact: { customer: { id: customer.id, name: customer.name }, cardLink: { days: CARD_LINK_DAYS, host: new URL(origin).host, mode: places[0]!.mode, cards: places.flatMap(({ card }) => card ? [{ brand: card.brand, last4: card.last4 }] : []), ...(customer.from_stripe ? { warning: OLD_STRIPE } : {}) } },
    basis: { portal: revision, bindings: places.map(({ binding, mode }) => [binding.id, binding.revision, mode]) },
  }
}
