import type { Actor } from '../actor'
import { can } from '../actor'
import type { Row } from '../core'
import type { renewalReview } from '../renewal-review'
import { area, cents, check, field, form, h, hidden, table } from './html'
type Review = Awaited<ReturnType<typeof renewalReview>>

export function renewalSection(s:Row,actor:Actor,review:Review|null) {
  const data=s.renewal,back=`/app/subscriptions/${s.id}`,approve=actor.kind==='member'&&can(actor,'approve')
  const stopped = review?.reviews.some(row => row.status !== 'restored')
  return h`<section class="card" id="renewals"><h2>Term and renewal</h2>${can(actor,'read') ? h`<p><a href="/app/retention">Cancellation saves and return offers</a></p>` : ''}<p>Contract terms are separate from monthly billing. Annual automatic renewals require 15–45 days’ notice. Provider acceptance does not confirm mailbox delivery.</p>
  ${table(['Term','Next boundary','Renewal','Uplift','Notice','Status'],data.terms.map((t:Row)=>[`${t.months} months`,t.end_date,t.auto_renew?'Automatic':'Ends',`${t.uplift_percent}%`,`${t.notice_days} days before`,t.cancelled_at?'Customer cancelled renewal':t.status]),{empty:'No renewal term configured.'})}
  ${review ? reviewSection(review, back) : ''}
  ${approve?data.terms.filter((t:Row)=>t.status==='pending').map((t:Row)=>h`<article><p>Prepared by ${t.prepared_by}. Approval changes the term end; billing stays monthly.</p>${stopped?'Approval blocked by renewal review.':form('term.decide',back,h`${hidden('term',t.id)}${hidden('decision','approved')}${actor.id===t.prepared_by_id?check('Confirm as sole owner only when no other approver exists','confirm_single'):''}`,'Approve term')}${form('term.decide',back,h`${hidden('term',t.id)}${hidden('decision','rejected')}`,'Reject',{secondary:true})}</article>`):''}
  ${approve?data.terms.filter((t:Row)=>t.status==='active'&&!t.cancelled_at).map((t:Row)=>h`<form method="post" action="/app/renewal-link"><input type="hidden" name="term" value="${t.id}"><button type="submit">Create cancellation link</button><p>Replaces the previous link. This link permits only cancellation of this renewal; share it with this customer only.</p></form>`):''}
  ${approve&&!stopped?form('term.prepare',back,h`${hidden('subscription',s.id)}${hidden('revision',s.revision)}${field('Term starts (billing anchor day)','term_start',{type:'date',value:s.start_date})}${field('Term length (months)','months',{type:'number',value:12})}${check('Renew automatically','auto_renew',{checked:true})}${field('Notice days before renewal','notice_days',{type:'number',value:30})}${field('Uplift at each renewal (%)','uplift_percent',{value:'0'})}${field('Agreed terms or source quote','quote',{required:false})}`,'Prepare term',{layout:'columns',secondary:true}):''}
  ${table(['Renewal','Scheduled notice','Recipient','Provider outcome'],data.notices.map((n:Row)=>[n.renewal_date,n.due_date,n.recipient,n.status]),{empty:'No renewal notice attempted.'})}
  ${table(['Effective','Until','Change','Uplift'],data.events.map((e:Row)=>[e.effective_date,e.end_date,e.kind,`${e.uplift_percent}%`]),{empty:'No term transitions yet.'})}</section>`
}

function reviewSection(review: Review, back: string) {
  const { reviews, target, hold } = review
  const fields = target && Object.entries(target).map(([key, value]) => hidden(key, value))
  const destination = back + '#renewal-review'
  const open = reviews.find(row => row.status === 'held')
  return h`<article id="renewal-review">
    <h3>Review automatic renewal</h3>
    <p>A hold stops this renewal indefinitely. Paid access runs to the existing boundary.
      Customers can still cancel. Existing balances, disputes and contact preferences stay separate.</p>
    ${reviews.map(row => h`<div>
      <h4>${row.status === 'held' ? 'Renewal on hold' : row.status === 'nonrenewal' ? 'Nonrenewal confirmed' : 'Automatic renewal restored'} · ${row.renewal_date}</h4>
      ${row.status === 'restored' ? h`<p>Restored on staff attestation. This record does not authenticate a customer response.</p>` : ''}
      <p>Cycle ${row.cycle} · <a href="/app/payments/${row.receipt_id}/receipt">${row.receipt_number}</a>
        · Held by ${row.reviewer} on ${new Date(row.held_at).toISOString()}</p>
      <details><summary>Private instruction and review history</summary>
        <pre class="message">${row.instruction}</pre>
        ${row.resolved_at ? h`<p>Resolved by ${row.resolver} on ${new Date(row.resolved_at).toISOString()}</p><pre class="message">${row.evidence}</pre>` : ''}
      </details>
    </div>`)}
    ${!target ? h`<p>${open ? 'This review needs reconciliation. The hold remains in place.' :
      'A new hold requires one current paid receipt covering a native automatic term to its end. Check the term, invoice and payment before proceeding.'}</p>` : h`
      <p><a href="/app/invoices/${target.invoice}">${review.invoiceNumber}</a> ·
        <a href="/app/payments/${target.receipt}/receipt">${target.receipt_number}</a> · ${cents(review.amountCents, review.currency)}
        · Service from ${review.serviceStart} until ${target.renewal_date} (exclusive) · Cycle ${target.cycle}</p>
      ${!hold ? form('term.hold', destination, h`${fields}
        ${area('Original customer instruction (private, up to 4,000 characters)', 'instruction')}
        ${check('I verified this subscriber, receipt and renewal date', 'confirm')}`, 'Hold renewal for review')
        : h`${review.cancelledAt ? h`<p>The customer has cancelled renewal.</p>` : ''}
          ${form('term.resolve', destination, h`${fields}${hidden('hold', hold)}${hidden('decision', 'nonrenewal')}
            ${area('Evidence supporting nonrenewal (private)', 'evidence')}
            ${check('Confirm this subscription ends at the paid boundary', 'confirm')}`, 'Confirm nonrenewal')}
          ${review.canRestore ? h`<details><summary>Restore after verifying a new customer request</summary>
            <p>This form records your attestation. It cannot verify who sent the request or whether they can agree for the customer.
              Check both independently and record the new instruction for this exact renewal. If unsure, leave the hold in place.</p>
            <p>Restoring the original term before the notice window allows scheduled billing to resume. This grants no payment authority.</p>
            ${form('term.resolve', destination, h`${fields}${hidden('hold', hold)}${hidden('decision', 'restore')}
              ${area('New customer instruction and verification evidence (private)', 'evidence')}
              ${check('I verified fresh customer agreement to this exact renewal', 'customer_reaffirmed')}
              ${check('Restore the original automatic renewal', 'confirm')}`, 'Restore automatic renewal', { secondary: true })}
          </details>` : h`<p>Restoration is unavailable. The hold never releases on a timer.</p>
            ${!review.cancelledAt ? h`<p>Check the notice window, changes to the records and any unissued invoices for the next term.
              Reconcile queued billing before considering restoration.</p>` : ''}`}`}`}
  </article>`
}
