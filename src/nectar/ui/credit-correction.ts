import { normalizedEffectBody } from './normalized'
import type { Row } from '../core'
import { cents, h, table } from './html'
import { formatPeriod } from '../dates'

export function creditCorrectionBody(p:Row){
  const i=p.impact.invoice,c=p.impact.credit,m=p.impact.mail
  return h`<h2>Invoice credit simulation</h2><p><a href="/app/invoices/${i.id}">Invoice ${i.number}</a></p>
    ${table(['Measure','Before$','After$'],[['Issued subtotal',cents(i.subtotalCents,i.currency),cents(i.subtotalCents,i.currency)],['Original invoice tax',cents(i.taxCents,i.currency),cents(i.taxCents,i.currency)],['Issued invoice total',cents(i.totalCents,i.currency),cents(i.totalCents,i.currency)],['Amount owed',cents(c.balanceBeforeCents,i.currency),cents(c.balanceAfterCents,i.currency)]])}
    <p>Proposed credit note: <strong>${cents(c.amountCents,i.currency)}</strong>. ${c.taxCents===undefined?'':`${cents(c.subtotalCents,i.currency)} before tax and ${cents(c.taxCents,i.currency)} tax. `}${p.impact.issuedInvoice}</p>${c.limit?h`<p>${c.limit}</p>`:''}<p>${p.impact.tax}</p><p>${p.impact.futureInvoices}</p>${typeof p.impact.revenue==='string'?h`<p>${p.impact.revenue}</p>`:revenueEffect(p.impact.revenue.periods,p.impact.revenue.policyVersion,i.currency)}${p.impact.normalizedMrr?normalizedEffectBody(p.impact.normalizedMrr,i.currency):''}<p>${p.impact.portal}</p>
    <h3>Cited source lines</h3><ul>${m.citations.map((cite:Row)=>h`<li><a href="${cite.source}">Source line</a><blockquote>${cite.quote}</blockquote></li>`)}</ul>
    <h3>Customer explanation</h3><p>${p.correctionMail?.explanation??m.explanation}</p><h3>Email after approval</h3><p>To: ${m.recipient}</p><p>Subject: ${m.subject}</p><pre class="message">${p.correctionMail?.body??m.body}</pre><p>${m.outcome}</p>
    ${p.payload.revenueNotice?h`<h3>For the approver, not in the mail</h3><pre class="message">${p.payload.revenueNotice.explanation}${p.payload.normalizedMrrNotice?`\n\n${p.payload.normalizedMrrNotice.explanation}`:''}</pre>`:''}
    ${p.correctionMail?h`<p>Mail outcome: <strong>${p.correctionMail.status}</strong>. Provider acceptance does not confirm mailbox delivery.</p>`:''}`
}
/** The currency of the customer whose notice covers this subscription; a proposal saved without one is in US dollars. */
export const correctionCurrency=(payload:Row,subscription:string):string=>(payload.noticeDrafts??[]).find((m:Row)=>m.subscriptions?.includes(subscription))?.currency??'USD'
export function correctionImpactRows(periods:Row[],currency:string){
  const money=(value:number)=>cents(value,currency)
  return h`${table(['Period','Subtotal before$','Subtotal after$','Tax before$','Tax after$','Total before$','Total after$','Total change$'],periods.map(p=>[formatPeriod(p.period.start,p.period.end),money(p.before.subtotalCents),money(p.after.subtotalCents),money(p.before.taxCents),money(p.after.taxCents),money(p.before.totalCents),money(p.after.totalCents),money(p.after.totalCents-p.before.totalCents)]))}${periods.filter(p=>p.normalizedMrr).map(p=>normalizedEffectBody(p.normalizedMrr,currency))}${periods.filter(p=>Array.isArray(p.revenueDeltas)).map(p=>revenueEffect(p.revenueDeltas,p.before.revenue.policyVersion,currency))}`
}
/** Said beside the approval, because the message itself stands above the decision. */
export function mailsOnApproval(payload:Row){
  const to=(payload.noticeDrafts??[]).map((m:Row)=>m.recipient)
  return to.length?h`<p class="hint">Approving also mails the explanation above to ${to.join(', ')}.</p>`:''
}
export function draftCorrectionMessages(p:Row){
  const notices=p.payload.noticeDrafts??[]
  return h`${notices.map((m:Row)=>h`<section class="card"><h2>Customer explanation after approval</h2><p>To: ${m.recipient}</p><p>Subject: ${m.subject}</p><pre class="message">${p.customerMessages?.find((r:Row)=>r.customer_id===m.customer)?.body??m.body}</pre>${m.approverNote?h`<h3>For the approver, not in the mail</h3><pre class="message">${m.approverNote}</pre>`:''}<ul>${m.citations.map((c:Row)=>h`<li><a href="${c.source}">${c.quote}</a></li>`)}</ul>
    <p>Mail outcome: ${p.customerMessages?.find((r:Row)=>r.customer_id===m.customer)?.status??(p.status==='rejected'?'Proposal rejected':'Awaiting human approval')}. Provider acceptance does not confirm mailbox delivery.</p></section>`)}`
}

function revenueEffect(periods:Row[],policy:string,currency='USD'){
 return h`<h3>Revenue recognition effect</h3><p>Tax is excluded. Recognition policy: ${policy}.</p>${table(['Month','Revenue before$','Revenue after$','Revenue change$'],periods.map(r=>[h`<span data-revenue-period="${r.period}" data-before-cents="${r.beforeCents}" data-after-cents="${r.afterCents}" data-delta-cents="${r.deltaCents}">${r.period}</span>`,cents(r.beforeCents,currency),cents(r.afterCents,currency),cents(r.deltaCents,currency)]))}`
}

export function refundCorrectionBody(p:Row){
  const r=p.impact.refund,m=p.impact.mail
  return h`<h2>Invoice refund simulation</h2><p><a href="${r.source}">Original invoice</a> · ${r.destination==='original'?'Original payment method':'Customer balance'} · ${r.mode==='live'?'Live payment: real money':'Test payment: no real money'}</p>
    ${table(['Measure','Original$','Reversing$'],[['Subtotal',cents(r.original.subtotalCents,r.currency),cents(r.reversing.subtotalCents,r.currency)],['Tax',cents(r.original.taxCents,r.currency),cents(r.reversing.taxCents,r.currency)],['Total',cents(r.original.totalCents,r.currency),cents(r.reversing.totalCents,r.currency)]])}
    ${table(['Effect','Change$'],[['Cash',cents(r.effects.cashCents,r.currency)],['Customer balance',cents(r.effects.customerBalanceCents,r.currency)],['Revenue',cents(r.effects.revenueCents,r.currency)]])}
    <p>Issued originals remain unchanged. ${r.executionAvailable?'The saved request requires human approval.':'Provider tax reversal is unavailable; execution is refused.'}</p>
    <h3>Cited source lines</h3><ul>${m.citations.map((c:Row)=>h`<li><a href="${c.source}">Source line</a><blockquote>${c.quote}</blockquote></li>`)}</ul>
    <h3>Customer explanation</h3><p>${m.explanation}</p><p>To: ${m.recipient}</p><p>Subject: ${m.subject}</p><pre class="message">${m.body}</pre><p>${m.outcome}</p>
    <p>Refund outcome: ${p.refundRequest?.status??'Not prepared'}.${p.refundRequest?.delivery==='failed'&&p.refundRequest.status==='completed'?' The processor later reported that this refund failed.':''} Mail outcome: ${p.correctionMail?.status??'Not reserved'}.</p>${p.correctionMail?.status==='suppressed'?h`<p>No customer message was sent. <a href="/app/customers/${r.customer}">Review the current billing contact</a> before contacting the customer.</p>`:''}${p.refundRequest?.refund_ref?h`<p>Processor refund reference: ${p.refundRequest.refund_ref}</p>`:''}`
}
