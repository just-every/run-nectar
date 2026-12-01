import type { Bindings } from '../../auth.server'
import { can, type Actor } from '../actor'
import { formatDate } from '../dates'
import { orbitDraft, orbitDrafts, orbitMappings, orbitPrices, type OrbitPriceLabel } from '../orbit-drafts'
import { field, form, h, hidden, page, select, table, tag, who } from './html'

const INBOX = '/app/orbit-drafts'
const priceLabel = (price: OrbitPriceLabel) =>
  `${price.product_name} · ${price.nickname || `version ${price.version}`}`

async function mappingSection(env: Bindings, actor: Actor) {
  const [mappings, prices] = await Promise.all([orbitMappings(env, actor), orbitPrices(env, actor)])
  return h`<section class="card"><h2>Orbit price mappings</h2>
    <p class="hint">Match the product code and won stage sent by your Orbit workflow to an active monthly catalog price. Issue a dedicated <code>orbit</code> credential in <a href="/app/access#agents">Access</a> and post the quote to <code>/api/nectar/orbit.deal.receive</code>.</p>
    ${table(['Orbit product', 'Won stage', 'Nectar price'], mappings.map(row => {
      const price = prices.find(price => price.id === row.price_id)
      return [row.product_code, row.won_stage, price ? priceLabel(price) : 'Price unavailable']
    }), { empty: 'No Orbit products mapped yet.' })}
    ${prices.length ? form('orbit.mapping.save', INBOX, h`
      ${field('Orbit product code', 'product_code')}
      ${field('Orbit won stage', 'won_stage')}
      ${select('Nectar catalog price', 'price', prices.map(price => ({ value: price.id, label: priceLabel(price) })), '', { blank: 'Choose a price' })}`,
      'Save mapping', { layout: 'columns' }) : h`<p>Add a monthly flat or per-seat price in the <a href="/app/catalog">catalog</a> to create a mapping.</p>`}
  </section>`
}

export async function orbitDraftsPage(env: Bindings, actor: Actor, url: URL) {
  const drafts = await orbitDrafts(env, actor)
  return page('Orbit subscription drafts', actor, h`
    <p class="crumbs"><a href="/app/proposals">Proposals</a></p>
    <h1>Orbit subscription drafts</h1>
    <section class="card">${table(['Orbit deal', 'Customer', 'Catalog price', 'Quoted start', 'Status'], drafts.map(draft => [
      h`<a href="${INBOX}/${draft.id}">${draft.deal_ref}</a>`, draft.customer_name, priceLabel(draft), formatDate(draft.start_date),
      tag(draft.subscription_id ? 'Approved' : 'Awaiting finance'),
    ]), { empty: 'No Orbit deals are waiting for review.' })}</section>
    ${actor.role === 'owner' ? await mappingSection(env, actor) : ''}`, { current: '/app/proposals', url })
}

export async function orbitDraftPage(env: Bindings, actor: Actor, id: string, url: URL) {
  const draft = await orbitDraft(env, actor, id)
  const approved = draft.approved_terms
  return page('Orbit subscription draft', actor, h`
    <p class="crumbs"><a href="${INBOX}">Orbit subscription drafts</a></p>
    <div class="title-row"><h1>Orbit deal ${draft.deal_ref}</h1>${tag(approved ? 'Approved' : 'Awaiting finance')}</div>
    <section class="card"><h2>Quoted terms</h2>
      <p><a href="/app/customers/${draft.customer_id}">${draft.customer_name}</a> · ${priceLabel(draft)} · ${draft.currency} ${draft.unit_amount} per ${draft.kind === 'seat' ? 'seat per month' : 'month'}</p>
      <dl class="figures">
        <div><dt>Orbit stage</dt><dd>${draft.won_stage}</dd></div>
        <div><dt>Quantity</dt><dd>${draft.quantity}</dd></div>
        <div><dt>Term (months)</dt><dd>${draft.term_months}</dd></div>
        <div><dt>Start date</dt><dd>${formatDate(draft.start_date)}</dd></div>
      </dl>
    </section>
    ${approved ? h`<section class="card"><h2>Approved terms</h2><dl class="figures">
      <div><dt>Quantity</dt><dd>${approved.quantity}</dd></div>
      <div><dt>Term (months)</dt><dd>${approved.term_months}</dd></div>
      <div><dt>Start date</dt><dd>${formatDate(approved.start_date)}</dd></div>
      <div><dt>Approved by</dt><dd>${who(actor, draft.approved_by)}</dd></div>
    </dl><p><a href="/app/subscriptions/${draft.subscription_id}">Open subscription</a></p></section>`
    : can(actor, 'approve') ? h`<section class="card"><h2>Confirm billing terms</h2>
      ${form('orbit.draft.approve', `${INBOX}/${id}`, h`
        ${hidden('draft', id)}
        ${field('Quantity', 'quantity', { type: 'number', value: draft.quantity })}
        ${select('Term (months)', 'term_months', [1, 12, 24, 36].map(months => ({ value: String(months), label: String(months) })), String(draft.term_months))}
        ${field('Start date', 'start_date', { type: 'date', value: draft.start_date })}`,
        'Approve subscription', { layout: 'columns', primary: true })}
    </section>` : ''}`, { current: '/app/proposals', url })
}
