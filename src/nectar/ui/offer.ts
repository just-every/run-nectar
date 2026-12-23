import type { Row } from '../core'
import { modeOf } from '../live-payment-links'
import type { LinkTerms } from '../payment-links'
import { declinedMailSample, signupMailSamples } from '../signup-words'
import { standingApproval } from '../standing-terms'
import { cents, h, table } from './html'

const LINK_STATUS: Record<string, string> = { active: 'Open to buyers', pending_second_approval: 'Waiting for a second approver', rejected: 'Rejected', inactive: 'Closed', full: 'All uses taken', paid: 'Closed: the invoice is paid', terms_changed: 'Closed: its price, tax policy or business details changed', live_off: 'Closed: live payment links are off', other_mode: 'Closed: it belongs to the other Stripe mode' }

/** The words this approval sends. One text serves both emails, so a second one shows only its subject. */
export function signupMailShown(terms: LinkTerms) {
  const [first, second] = signupMailSamples(terms)
  return first ? h`<p>Approval also sends each buyer ${second ? 'two emails' : 'one email'}, in the buyer’s language. After the signup, “${first.subject}”:</p><pre class="message">${first.text}</pre>
    ${second ? h`<p>${second.when}, the same text as “${second.subject}”.</p>` : ''}${terms.debitAuthority ? declinedMailShown(terms.merchant) : ''}` : ''
}

export function declinedMailShown(merchant: string) {
  const mail = declinedMailSample(merchant)
  return h`<p>When a card is declined for an invoice, one email for that invoice, “${mail.subject}”. It leaves out the next try when there is none, and names you instead of the portal while that is off:</p><pre class="message">${mail.text}</pre>`
}

export function offerBody(p: Row) {
  const { terms, creates } = p.impact.offer, renewal = terms.renewal, link = p.paymentLink, max = p.payload.max_uses
  const added = p.payload.new_product ?? p.payload.new_price
  const price = added && `USD ${added.unit_amount} ${added.kind === 'seat' ? 'per seat' : 'flat'} each ${terms.yearly ? 'year' : 'month'}`
  const rows = terms.kind === 'one_time' ? [[terms.oneTime.description, '1', cents(terms.oneTime.amountCents), terms.invoice ? 'Included' : terms.oneTime.taxable ? 'Yes' : 'No']]
    : terms.items.map((item: Row) => [item.description, String(item.quantity), cents(item.amountCents), item.taxable ? 'Yes' : 'No'])
  return h`<h2>${terms.invoice ? 'Pay page for an issued invoice' : terms.kind === 'one_time' ? 'One-time payment link' : terms.yearly ? 'Yearly signup link' : 'Monthly signup link'}</h2>
    <p><strong>${modeOf(terms) === 'live' ? 'Live link: real cards will be charged.' : 'Test link: no real money.'}</strong></p>
    <p>Seller: ${terms.merchant}. Link name: ${p.payload.name}.</p>
    ${creates ? h`<p>${p.payload.new_price ? h`Approval adds a price to the product ${creates.name} (${creates.product}) as its version ${creates.priceVersion}: ${price}. Customers who already subscribe keep the price they have.` : h`Approval adds the product ${creates.name} (${creates.product})${added.description ? h`, described as “${added.description}”,` : ''} and its first price, ${price}, to the catalog${creates.features.length ? h`, granting ${creates.features.join(', ')}` : ''}.`}</p>` : ''}
    ${table(['Item', 'Quantity', terms.kind === 'one_time' ? 'Amount$' : terms.yearly ? 'Each year$' : 'Each month$', 'Taxable'], rows)}
    ${terms.seats ? h`<p>The buyer chooses how many seats, from ${terms.seats.min} to ${terms.seats.max}. The page opens with ${terms.items[0].quantity}; the amounts here are for that number.</p>` : ''}
    ${terms.invoice ? h`<p>Total ${cents(terms.totalCents)} USD: what <a href="/app/invoices/${terms.invoice.id}">invoice ${terms.invoice.number}</a> still owes, tax included.</p>`
      : h`<p>Subtotal ${cents(terms.subtotalCents)} · tax ${cents(terms.taxCents)} (${terms.tax.jurisdiction}, ${terms.tax.mode === 'no_tax' ? 'no tax' : `${terms.tax.rate}%`}) · total ${cents(terms.totalCents)} USD.</p>`}
    ${renewal ? h`<p>${terms.trialDays ? `${terms.trialDays} trial days, free: billing and the term start when the trial ends, and a buyer who cancels before then pays nothing. ` : ''}${terms.startWithinDays ? `The buyer may choose a first service day up to ${terms.startWithinDays} days ahead, for example when time they already paid for elsewhere ends. ` : ''}Term of ${renewal.months} month${renewal.months === 1 ? '' : 's'}; ${renewal.auto_renew ? `renews automatically with ${renewal.notice_days} days’ notice and ${renewal.uplift_percent}% uplift` : 'ends without renewing'}. Billed in ${terms.items[0].timing}.${terms.promotion ? h` Promotion ${terms.promotion.code}.` : ''}</p>
      ${signupMailShown(terms as LinkTerms)}
      <p>The buyer saves a card. Signing up takes no payment; ${terms.debitAuthority ? 'invoices go through your usual review before they are issued.' : 'invoices go through your usual review and collection.'}</p>
      ${terms.debitAuthority ? h`<p><strong>${standingApproval(terms as LinkTerms)}</strong></p>` : ''}` : terms.invoice ? h`<p>The customer pays this invoice once on Stripe’s page. The page shows the invoice number and amount, never the customer. It closes when the invoice is paid or changes.</p>` : h`<p>The buyer pays this amount once on Stripe’s page. Nectar then issues the invoice and receipt.</p>`}
    ${terms.invoice ? '' : h`<p>${max ? `At most ${max} use${max === 1 ? '' : 's'}.` : 'No limit on uses.'}</p>`}
    ${link ? h`<h3>Payment link</h3><p>${LINK_STATUS[link.status]}. <a href="${link.path}">${link.url}</a></p><p>${link.uses} completed${link.reserved ? `, ${link.reserved} in progress` : ''}. <a href="/app/payment-links">Manage payment links</a></p>` : ''}`
}
