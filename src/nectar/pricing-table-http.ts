import type { Bindings } from '../auth.server'
import { customerText } from './locale'
import { pricingTableOffers } from './payment-links'
import { portalHeaders, portalPage } from './portal-page'
import { h } from './ui/html'

export const pricingTablePath = '/pay-links/pricing'

export async function pricingTableResponse(request: Request, env: Bindings, url: URL) {
  const origin = new URL(env.AUTH_ORIGIN).origin
  const headers = { ...portalHeaders,
    'content-security-policy': "default-src 'none'; style-src 'self'; form-action 'none'; frame-ancestors http: https:; base-uri 'none'" }
  if (url.origin !== origin) return new Response(null, { status: 403, headers })
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { ...headers, allow: 'GET, HEAD' } })
  }

  const L = customerText(url.searchParams.get('language'))
  const title = L.t('pricingTable.heading')
  let page
  try {
    const offers = await pricingTableOffers(env)
    page = portalPage(title, h`<h1>${title}</h1>${offers.length ? h`
      <table class="pricing-table">
        <thead><tr><th scope="col">${L.t('pricingTable.offer')}</th><th scope="col">${L.t('pricingTable.price')}</th><th scope="col">${L.t('pricingTable.checkout')}</th></tr></thead>
        <tbody>${offers.map(offer => {
          const href = new URL(`/pay-links/${encodeURIComponent(offer.id)}`, origin)
          href.searchParams.set('language', L.tag)
          const every = offer.yearly ? 'pricingTable.yearly' : 'pricingTable.monthly'
          const total = L.t(offer.kind === 'subscription' ? every : 'pricingTable.once', { amount: L.money(offer.totalCents, offer.currency) })
          const price = offer.seats ? L.t('pricingTable.perSeat', { price: L.t(every, { amount: L.amount(offer.seats) }) }) : total
          return h`<tr><th scope="row">${offer.name}</th>
            <td>${price}${offer.hasPromotion ? h`<small>${L.t('pricingTable.beforePromotion')}</small>` : ''}</td>
            <td><a href="${href.href}" target="_blank" rel="noopener" aria-label="${L.t('pricingTable.open', { offer: offer.name })}">${L.t('pricingTable.choose')}</a></td></tr>`
        })}</tbody>
      </table>` : h`<p>${L.t('pricingTable.empty')}</p>`}`, { lang: L.tag })
  } catch (error) {
    console.error('pricing_table_unavailable', error)
    page = portalPage(title, h`<h1>${title}</h1><p>${L.t('pricingTable.unavailable')}</p>`, { lang: L.tag, status: 503 })
  }
  return new Response(request.method === 'HEAD' ? null : page.body, {
    status: page.status, headers: { ...Object.fromEntries(page.headers), ...headers },
  })
}
