import type { Bindings } from '../../auth.server'
import { requireMember, requireOwner, type Actor } from '../actor'
import { pricingTablePath } from '../pricing-table-http'
import { describeError, form, h, hidden, type Html } from './html'
import { NectarError } from '../core'
import { currentLinkMode, LIVE_LINKS_PATH, liveLinksAccount } from '../live-payment-links'
import { NativeStripeError } from '../payments/stripe'
import { paymentLinkPrices, readPaymentLinks } from '../payment-links'
import { liveSavedCards, unfinishedLiveCheckouts } from '../payment-links-expiry'

export async function paymentLinksScreen(env: Bindings, actor: Actor): Promise<Html> {
  requireMember(actor,'approve')
  const [prices,links,{mode,on}]=await Promise.all([paymentLinkPrices(env),readPaymentLinks(env,actor),currentLinkMode(env)])
  const pricingUrl = new URL(pricingTablePath, env.AUTH_ORIGIN).href
  const embed = `<iframe src="${pricingUrl}" title="Pricing" width="100%" height="480" sandbox="allow-popups allow-popups-to-escape-sandbox"></iframe>`
  return h`<header><h1>Payment links</h1><p>Share a signup link. Stripe securely saves the customer's card; Nectar creates the subscription. Saving a card does not authorize any debit. Automatic trial collection needs its separate confirmation and approval.</p><p>${mode==='test'?'New links are test links: they take no real money.':on?`New links are live: real cards are charged and the money goes to Stripe account ${on.account_ref}.`:'This installation holds a live Stripe key and live payment links are off, so no link opens.'}${actor.role==='owner'?h` <a href="${LIVE_LINKS_PATH}">Live payments</a>`:mode==='live'&&!on?' The owner can turn them on.':''}</p></header>
    ${actor.role==='owner'?h`<section class="card"><h2>Embeddable pricing table</h2>
      <p>Publish the links you want to show. Paste this iframe into your site and adjust its height to fit your offers.</p>
      <label>Embed code<textarea rows="3" readonly>${embed}</textarea></label>
      <p><a href="${pricingUrl}">Preview pricing table</a></p>
    </section><section class="card"><h2>Create a signup link</h2><p>A link keeps the mode it is created in. Changing the Stripe key never turns a test link into a live one.</p><p>Simple USD monthly fixed and seat prices. Tax uses your reviewed business policy.</p>
    ${form('payment_link.create','/app/payment-links',h`<label>Link name<input name="name" required maxlength="160"></label>
      ${Array.from({length:5},(_,index)=>h`<fieldset><legend>Plan item ${index+1}</legend><label>Monthly price<select name="price"${index===0?' required':''}><option value="">Choose a price</option>${prices.map(price=>h`<option value="${price.id}">${price.product_name} · ${price.nickname} · USD ${price.unit_amount} (${price.billing_timing??'arrears'})</option>`)}</select></label><label>Quantity<input name="quantity" type="number" min="1" max="1000000" value="1"></label></fieldset>`)}
      <fieldset><legend>Renewal terms</legend><label>Term length in months<input name="months" type="number" min="1" max="120" value="1" required></label><label>At term end<select name="auto_renew"><option value="true">Renew automatically</option><option value="false">End subscription</option></select></label><label>Notice days before renewal<input name="notice_days" type="number" min="1" max="365" value="7" required></label><label>Renewal uplift percent<input name="uplift_percent" value="0" required></label><label class="check"><input type="checkbox" name="confirm_single"> If no other owner or finance approver exists, I explicitly approve these renewal terms as sole approver.</label></fieldset><label>Trial days<input name="trial_days" type="number" min="0" max="365" value="14" required></label><label>Promotion code<input name="promotion_code" maxlength="40"></label><p>Use an existing code, or leave empty. Redemption follows the native coupon rules.</p><label>Maximum completed signups<input name="max_uses" type="number" min="1" max="1000000"></label><p>Leave empty for no limit. Pending processor outcomes reserve capacity.</p>
      <label class="check"><input type="checkbox" name="confirm" required> Authorize this ${mode} signup link with these terms. No debit is authorized.</label>`,'Create link')}
    </section><section class="card"><h2>Create a one-time payment link</h2><p>The customer confirms the exact amount on Stripe. This authorizes one on-session card payment and its ordinary numbered invoice, with no saved default or future charge authority.</p>${form('payment_link.create','/app/payment-links',h`${hidden('kind','one_time')}<label>Link name<input name="name" required maxlength="160"></label><label>Description<input name="description" required maxlength="300"></label><label>Amount before tax, USD<input name="amount" inputmode="decimal" required></label><label class="check"><input type="checkbox" name="taxable"> Apply the reviewed business tax policy</label><label>Maximum payments<input name="max_uses" type="number" min="1" max="1000000"></label><label class="check"><input type="checkbox" name="confirm" required> Authorize this exact one-time ${mode} amount, its tax and native invoice for each customer who accepts.</label>`,'Create payment link')}</section>`:''}${links.map(link=>h`<section class="card"><h2>${link.name}</h2><p>${link.mode==='live'?'Live link: real cards are charged':'Test link'} · ${link.status} · ${link.uses} completed · ${link.reserved} reserved${link.maxUses===null?'':` · limit ${link.maxUses}`}</p><p><a href="${link.path}">${link.path}</a></p>
      ${link.terms.kind==='subscription'?h`<ul>${link.terms.items.map(item=>h`<li>${item.description} · ${item.quantity} × USD ${item.unitAmount} · ${item.timing} · ${item.taxable?'Taxable':'Not taxable'}</li>`)}</ul>`:h`<p>${link.terms.oneTime?.description}</p>`}
      <p>Tax policy: ${link.terms.tax.jurisdiction} · ${link.terms.tax.mode} · ${link.terms.tax.rate}% · Total USD ${(link.terms.totalCents/100).toFixed(2)}. ${link.terms.promotion?h`Promotion ${link.terms.promotion.code}: ${link.terms.promotion.value} ${link.terms.promotion.kind} · ${link.terms.promotion.duration} ${link.terms.promotion.months??''}`:'No promotion.'}</p>
      <p>${link.terms.invoice?`One payment of invoice ${link.terms.invoice.number}, tax included`:link.terms.kind==='one_time'?'One-time payment':`${link.terms.trialDays} trial days · Full monthly price before promotion`} · Subtotal USD ${(link.terms.subtotalCents/100).toFixed(2)} · Tax USD ${(link.terms.taxCents/100).toFixed(2)}</p>
      ${actor.role==='owner'&&link.status==='active'&&link.activated&&!link.terms.invoice?h`<p>Pricing table · ${link.pricingPublished?'Published when available':'Unpublished'}</p>
        ${form('payment_link.pricing','/app/payment-links',h`${hidden('link',link.id)}${hidden('revision',link.pricingRevision)}${hidden('decision',link.pricingPublished?'unpublish':'publish')}`,link.pricingPublished?'Unpublish from pricing table':'Publish to pricing table',{secondary:true})}`:''}
      ${link.approvalStatus==='pending'?form('payment_link.approve','/app/payment-links',h`${hidden('link',link.id)}${hidden('basis_hash',link.basis)}${hidden('decision','approved')}<p>Renewal: ${link.terms.renewal?.months} months · ${link.terms.renewal?.auto_renew?'Renews':'Ends'} · ${link.terms.renewal?.notice_days} notice days · ${link.terms.renewal?.uplift_percent}% uplift</p><label class="check"><input type="checkbox" name="confirm" required> Approve these exact prices, quantities, tax, trial and renewal terms.</label>${actor.id===link.preparedBy?h`<label class="check"><input type="checkbox" name="confirm_single"> I am the sole available approver and explicitly confirm.</label>`:''}`,'Approve link policy',{secondary:true}):''}
      ${actor.role==='owner'&&link.approvalStatus==='approved'?(link.status==='active'&&link.activated?form('payment_link.deactivate','/app/payment-links',h`${hidden('link',link.id)}${hidden('revision',link.revision)}`,'Deactivate',{secondary:true}):form('payment_link.activate','/app/payment-links',h`${hidden('link',link.id)}${hidden('revision',link.revision)}<label class="check"><input type="checkbox" name="confirm" required> Authorize these retained terms with a fresh sign-in factor</label>`,'Activate')):''}</section>`)}`
}

/** The owner's own page for real money. It reads the account from Stripe each time. */
export async function livePaymentLinksScreen(env: Bindings, actor: Actor): Promise<Html> {
  requireOwner(actor)
  const [{ on }, open, cards] = await Promise.all([currentLinkMode(env), unfinishedLiveCheckouts(env), liveSavedCards(env)])
  const unfinished = open ? h`<p><strong>Unfinished live checkouts: ${open}.</strong> The page may still be open, or its payment is not recorded yet. Stripe only holds the amount on the buyer’s card; Nectar then takes it, or releases it when the link was off. ${on ? 'Turning off closes them.' : 'Nectar finishes them each minute while the Stripe key that made them is saved.'} Keep that key until this page shows none. If you already replaced it, nothing more is charged on these pages and a hold lapses after about seven days. Save the old key again for a few minutes to close them and release holds at once.</p>` : h`<p>Unfinished live checkouts: none.</p>`
  const saved = h`<p><strong>This switch covers payment links only.</strong> A card saved through a live subscription link stays saved at Stripe, and turning live links off does not remove it. A collection, first trial payment or automatic top-up that is confirmed for that customer charges the real card, also while live links are off. Customers with a real card saved this way: ${cards}.</p>`
  const heading = h`<p class="crumbs"><a href="/app/payment-links">Payment links</a></p><header><h1>Live payment links</h1></header>`
  if (on) return h`${heading}<section class="card"><h2>On</h2>
    <p><strong>Real cards are charged.</strong> The money goes to Stripe account ${on.account_ref}.</p>
    <p>A changed Stripe key, or a change to the owner who turned this on, turns it off. Before you replace the key, turn live links off here: Nectar then closes the checkout pages that are still open. Without the old key it cannot close them, record their payments or release their holds.</p>
    <p>Turning off stops new payments at once and closes every live link. Payments already taken stay in your records and can be refunded.</p>
    ${saved}${unfinished}
    ${form('payment_link.live.disable', LIVE_LINKS_PATH, hidden('confirm', 'true'), 'Turn live links off', { secondary: true })}</section>`
  let found: Awaited<ReturnType<typeof liveLinksAccount>>
  try { found = await liveLinksAccount(env) } catch (error) {
    if (!(error instanceof NectarError) && !(error instanceof NativeStripeError)) throw error
    return h`${heading}<section class="card"><h2>Off</h2><p>Payment links start no new real payment.</p>
      ${saved}${unfinished}
      <p>Not ready: ${error instanceof NectarError ? describeError(error.code) : 'Stripe did not answer. Reload to try again.'}</p></section>`
  }
  return h`${heading}<section class="card"><h2>Off</h2><p>Payment links start no new real payment until you turn this on.</p>
    ${saved}${unfinished}
    <p><strong>After you turn this on, real cards will be charged.</strong> The money goes to this Stripe account:</p>
    <dl><dt>Account</dt><dd>${found.name ?? 'No name set in Stripe'}</dd><dt>Account ID</dt><dd>${found.account}</dd><dt>Charges</dt><dd>${found.chargesEnabled ? 'Allowed by Stripe' : 'Not allowed by Stripe yet'}</dd><dt>Payouts to your bank</dt><dd>${found.payoutsEnabled ? 'Allowed by Stripe' : 'Not allowed by Stripe yet'}</dd></dl>
    <p>Links made in test mode stay in test mode. Each live link still needs your approval of its exact terms.</p>
    ${env.STRIPE_WEBHOOK_SECRET?.trim() ? '' : h`<p>No Stripe webhook secret is saved. Nectar records link payments without it, but learns of disputes and of refunds made in Stripe only through a live-mode webhook to /api/nectar/stripe/payment-events.</p>`}
    ${found.chargesEnabled ? form('payment_link.live.enable', LIVE_LINKS_PATH, h`${hidden('account_ref', found.account)}<label class="check"><input type="checkbox" name="confirm" required> Charge real cards through payment links and send the money to Stripe account ${found.account}.</label><p>This needs a second factor confirmed in the last 15 minutes at <a href="/app/security">Sign-in security</a>.</p>`, 'Turn live links on') : ''}</section>`
}
