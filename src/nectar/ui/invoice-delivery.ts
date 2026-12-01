import type { Bindings } from '../../auth.server'
import { can, type Actor } from '../actor'
import { clockInstant } from '../clock'
import type { Row } from '../core'
import { invoiceDeliveryOriginalCanResend, invoiceDeliverySettings, invoiceDeliveryTransportAvailable } from '../invoice-delivery'
import { check, field, form, h, hidden, select, table, tag } from './html'

export async function invoiceDeliveryPolicy(env: Bindings, actor: Actor) {
  if (actor.kind !== 'member' || !can(actor, 'approve')) return ''
  const settings = await invoiceDeliverySettings(env)
  return h`<section class="card" aria-labelledby="invoice-delivery"><h2 id="invoice-delivery">Invoice email delivery</h2>
    <p>Send newly issued invoices to the customer’s billing email and contacts with the <strong>billing</strong> role.
      Contacts with the <strong>billing_cc</strong> role receive a copy. Each email includes the PDF and a 30-day invoice link.</p>
    <p>Status: ${tag(settings.sender === 'nectar' ? 'Enabled' : 'Off')}. <a href="/app/settings#policy-changes">Review delivery policy changes</a></p>
    ${!invoiceDeliveryTransportAvailable(env) ? h`<p>Configure Resend, SendGrid or Cloudflare with a verified sender to enable invoice email.</p>` : ''}
    ${actor.role === 'owner' ? form('billing.notice.configure','/app/billing#invoice-delivery',h`${hidden('kind','invoice_issued')}${hidden('revision',settings.revision)}
      ${select('Delivery','sender',[{value:'off',label:'Off'},{value:'nectar',label:'Send newly issued invoices'}],settings.sender)}
      ${field('Archive BCC','archive_email',{type:'email',value:settings.archive_email,required:false})}
      ${check('Confirm these recipients for newly issued invoices','confirm')}`,'Prepare email delivery policy',{secondary:true}) : ''}
    ${actor.role === 'owner' ? h`<p class="hint">Preparing changes requires a recent <a href="/app/security">security check</a>.</p>` : ''}</section>`
}

const observed = (label: string, at: number | null) => at === null ? '' : h`<span class="sub">${label} <time datetime="${new Date(at).toISOString()}">${new Date(at).toISOString().replace('T', ' ').slice(0, 16)} UTC</time></span>`

const labels: Record<string,string> = {
  pending: 'Queued', prepared: 'Awaiting approval', sending: 'Submission in progress or unconfirmed',
  accepted: 'Accepted by mail provider', rejected: 'Rejected by mail provider', rate_limited: 'Rate limited',
  uncertain: 'Submission unconfirmed', blocked: 'Blocked before submission', suppressed: 'Suppressed in development',
}

export function invoiceDeliverySection(env: Bindings, actor: Actor, invoice: Row) {
  if (invoice.status !== 'issued' || actor.kind !== 'member' || !can(actor, 'approve')) return ''
  const history: Row[] = invoice.emailDeliveries
  const [initial, resend] = history
  const back = `/app/invoices/${invoice.id}#invoice-email`
  return h`<section class="card" aria-labelledby="invoice-email"><h2 id="invoice-email">Invoice email</h2>
    ${table(['Send','Recipients','Outcome'],history.map(row=>[
      row.kind==='invoice_issued'?'Original':'Corrected-address resend',
      h`<span>${row.to.join(', ')}</span>${row.cc.length?h`<br>CC ${row.cc.join(', ')}`:''}${row.bcc.length?h`<br>BCC ${row.bcc.join(', ')}`:''}`,
      h`${tag(!row.localAuthority && ['pending', 'prepared'].includes(row.status) ? 'Restored without send approval' : labels[row.status]??row.status)}
        ${!row.messageAvailable ? h`<span class="sub">Original message details unavailable</span>` : ''}
        ${row.localAuthority ? observed('Held until next check', row.next_attempt_at) : ''}
        ${observed('Delivered', row.delivered_at)}${observed('Opened', row.opened_at)}${observed('Bounced', row.bounced_at)}
        ${row.bounced_at?h` <a href="/app/receivables#tasks">Review follow-up</a>`:''}`,
    ]),{empty:'No invoice email was reserved.'})}
    ${(!resend || resend.status === 'prepared') && initial && invoiceDeliveryOriginalCanResend(initial) ? form('invoice.delivery.prepare',back,h`
      ${hidden('invoice',invoice.id)}${field('Corrected billing address','recipient',{type:'email',value:resend?.recipient})}`,resend?'Refresh resend review':'Review resend',{secondary:true}) : ''}
    ${resend?.status === 'prepared' && resend.localAuthority ? resend.expires_at > clockInstant(env) ? h`<article><h3>Review corrected-address resend</h3>
      <p><strong>${resend.subject}</strong></p><p>${resend.body}</p><p>The invoice PDF and a new invoice link will be included.</p>
      ${form('invoice.delivery.approve',back,h`${hidden('notice',resend.id)}${hidden('basis_hash',resend.basis_hash)}
        ${check('Approve this message, attachment and recipient','confirm')}`,'Approve and send',{secondary:true})}</article>` :
      h`<p>The corrected-address resend review expired.</p>` : ''}
  </section>`
}
