import type { Bindings } from '../../auth.server'
import { can, type Actor } from '../actor'
import { clockInstant } from '../clock'
import type { Row } from '../core'
import { INVOICE_LINK_LIFETIME } from '../invoice-link'
import { invoiceAgainRecipients, invoiceDeliverySettings, invoiceDeliveryTransportAvailable, invoiceResendOptions, relaysInvoices } from '../invoice-delivery'
import { deliveryNext, deliveryState, MONEY_HELD, NOT_TAKEN, type DeliveryOutcome, type DeliveryState } from '../invoice-delivery-status'
import { check, field, form, h, hidden, select, table, tag } from './html'

export async function invoiceDeliveryPolicy(env: Bindings, actor: Actor) {
  if (actor.kind !== 'member' || !can(actor, 'approve')) return ''
  const settings = await invoiceDeliverySettings(env)
  return h`<section class="card" aria-labelledby="invoice-delivery"><h2 id="invoice-delivery">Invoice email delivery</h2>
    <p>Send newly issued invoices to the customer’s billing email and contacts with the <strong>billing</strong> role.
      Contacts with the <strong>billing_cc</strong> role receive a copy. ${relaysInvoices(env)
        ? h`The Business relay takes no attachments, so each recipient gets their own email with a private link to the invoice and its PDF, and the memo, remit-to and transfer details the invoice prints. Set those under <a href="/app/settings">Settings</a>.`
        : 'Each email includes the PDF and a private invoice link.'} A link works while the invoice is owed and for ${INVOICE_LINK_LIFETIME / 86400_000} days after it is settled. It ends sooner when the address it went to is no longer on the customer’s record, or the customer is archived or erased.</p>
    <p>Status: ${tag(settings.sender === 'nectar' ? 'Enabled' : 'Off')}. <a href="/app/settings#policy-changes">Review delivery policy changes</a></p>
    ${!invoiceDeliveryTransportAvailable(env) ? h`<p>Configure Resend, SendGrid or Cloudflare with a verified sender, or the Business relay, to enable invoice email.</p>` : ''}
    ${actor.role === 'owner' ? form('billing.notice.configure','/app/billing#invoice-delivery',h`${hidden('kind','invoice_issued')}${hidden('revision',settings.revision)}
      ${select('Delivery','sender',[{value:'off',label:'Off'},{value:'nectar',label:'Send newly issued invoices'}],settings.sender)}
      ${field('Archive BCC','archive_email',{type:'email',value:settings.archive_email,required:false})}
      ${check('Confirm these recipients for newly issued invoices','confirm')}`,'Prepare email delivery policy',{secondary:true}) : ''}
    ${actor.role === 'owner' ? h`<p class="hint">Preparing changes requires a recent <a href="/app/security">security check</a>.</p>` : ''}</section>`
}

const observed = (label: string, at: number | null) => at === null ? '' : h`<span class="sub">${label} <time datetime="${new Date(at).toISOString()}">${new Date(at).toISOString().replace('T', ' ').slice(0, 16)} UTC</time></span>`

export const DELIVERY_LABELS: Record<DeliveryState,string> = {
  not_emailed: 'Not emailed', waiting: 'Waiting to send', not_sent: 'Not sent', accepted: 'Accepted by the mail service', refused: 'Refused by the mail service',
  unknown: 'Unknown: in progress or no clear answer', suppressed: 'Suppressed in development',
}
const ROLES = { billing: '', copy: 'CC ', archive: 'BCC ' }

export function invoiceDeliverySection(env: Bindings, actor: Actor, invoice: Row) {
  if (invoice.status !== 'issued' || actor.kind !== 'member' || !can(actor, 'approve')) return ''
  const history: Row[] = invoice.emailDeliveries
  const { prepared, prior, refused, corrected } = invoiceResendOptions(history, invoice.paidInFull)
  const again = invoiceAgainRecipients(history, clockInstant(env))
  const back = `/app/invoices/${invoice.id}#invoice-email`
  const held = invoice.heldMoney?.undecided
  return h`<section class="card" aria-labelledby="invoice-email"><h2 id="invoice-email">Invoice email</h2>
    ${table(['Send','Recipient','Outcome'],history.flatMap(row=>(row.outcomes as DeliveryOutcome[]).map((item,index)=>{
      const state=deliveryState(item.status), reason=NOT_TAKEN.includes(state)&&item.code
      return [row.kind==='invoice_issued'?'Original':'Resend', `${ROLES[item.role]}${item.email}`,
        h`${tag(!row.localAuthority && ['pending', 'prepared'].includes(row.status) ? 'Restored without send approval' : row.status==='prepared' ? 'Awaiting approval' : DELIVERY_LABELS[state])}
        ${reason ? h`<span class="sub">Reason: ${reason.replaceAll('_',' ')}</span>` : ''}
        ${row.status==='prepared' ? '' : h`<span class="sub">${deliveryNext(state,row.status==='pending'&&held?MONEY_HELD:item.code)}</span>`}
        ${index ? '' : h`${!row.messageAvailable ? h`<span class="sub">Original message details unavailable</span>` : ''}
        ${row.localAuthority ? observed('Held until next check', row.next_attempt_at) : ''}
        ${observed('Delivered', row.delivered_at)}${observed('Opened', row.opened_at)}${observed('Bounced', row.bounced_at)}
        ${row.bounced_at?h` <a href="/app/receivables#tasks">Review follow-up</a>`:''}`}`]
    })),{empty:'No invoice email was reserved. Invoice email was off when this invoice was issued.'})}
    ${invoice.paidInFull ? h`<p>This invoice is paid. A copy says so, asks for no payment and starts no reminder.</p>` : ''}
    ${held ? h`<p>Before mailing this bill, <a href="#held-credit">review the money held</a>.</p>` : ''}
    ${!held && (prior || invoice.paidInFull) && (corrected || refused.length) ? form('invoice.delivery.prepare',back,h`
      ${hidden('invoice',invoice.id)}${field(corrected ? 'Billing address' : 'Refused address to try again','recipient',{type:'email',value:prepared?.recipient ?? refused[0]})}`,prepared?'Refresh resend review':invoice.paidInFull?'Review paid copy':'Review resend',{secondary:true}) : ''}
    ${!held && again.length ? h`<h3 id="send-again">Send it again</h3><p>${invoice.billedTo?.corrected ? 'The bill was corrected, so the customer may need the corrected one. ' : ''}Use this when the customer lost the email or the bill was corrected. Each press reviews one more email.</p>
      ${form('invoice.delivery.prepare',back,h`${hidden('invoice',invoice.id)}${hidden('again','yes')}${select('Send again to','recipient',again.map(email=>({value:email,label:email})),again[0])}`,'Review sending again',{secondary:true})}` : ''}
    ${!held && prepared?.localAuthority ? prepared.expires_at > clockInstant(env) ? h`<article><h3>Review resend</h3>
      <p><strong>${prepared.subject}</strong></p><p>${prepared.body}</p><p>${relaysInvoices(env) ? `A new private invoice link${invoice.paidInFull ? ' and its PDF link' : ', its PDF link and the payment details printed on the invoice'}` : 'The invoice PDF and a new invoice link'} will be included. Links already sent keep working while their address is on the customer’s record. If an earlier address was wrong, correct it on the customer.</p>
      ${form('invoice.delivery.approve',back,h`${hidden('notice',prepared.id)}${hidden('basis_hash',prepared.basis_hash)}
        ${check('Approve this message, invoice and recipient','confirm')}`,'Approve and send',{secondary:true})}</article>` :
      h`<p>The resend review expired.</p>` : ''}
  </section>`
}
