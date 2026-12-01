import type { Bindings } from '../../auth.server'
import { requireMember, type Actor } from '../actor'
import { all,type Row } from '../core'
import { hierarchyGoodwillView, hierarchyView } from '../hierarchies'
import { cents,check,checks,field,form,h,hidden,page,select,table } from './html'
export async function hierarchiesPage(env: Bindings, actor: Actor, url: URL) {
  requireMember(actor, 'approve')
  const parent = url.searchParams.get('parent') ?? undefined
  const goodwill = await hierarchyGoodwillView(env, actor, parent)
  const settings = actor.role === 'owner' ? await hierarchySettings(env, actor, parent) : ''
  return page('Customer hierarchies', actor, h`<h1>Customer hierarchies</h1>${settings}${goodwillSection(actor,goodwill)}`, {url,current:'/app/more'})
}

async function hierarchySettings(env: Bindings, actor: Actor, parent?: string) {
  const {links,commitments}=await hierarchyView(env,actor,parent)
  const customers=await all(env,"SELECT id,name FROM nc_customers WHERE erased_at IS NULL AND status='active' ORDER BY name"),choices=customers.map(c=>({value:c.id,label:c.name}))
  const drafts=await all(env,"SELECT i.id,c.name,i.subtotal_cents FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id JOIN nc_customer_hierarchies h ON h.customer_id=c.id WHERE i.status='draft' AND h.billing_mode='consolidated' ORDER BY c.name,i.id")
  return h`<p>Link divisions only when the parent has authorized payment. No automatic charges or customer portal access are enabled. One level, one currency and one billing entity are supported.</p>
  <section class="card"><h2>Billing relationships</h2>${table(['Parent','Division','Billing','Revision'],links.map(l=>[l.parent_name,l.child_name,l.billing_mode,l.revision]))}
  ${form('hierarchy.configure','/app/hierarchies',h`${select('Division','customer',choices)}${select('Parent payer','parent',choices)}${select('Billing arrangement','billing_mode',[{value:'consolidated',label:'Include in consolidated invoice'},{value:'separate',label:'Separate invoice, parent pays'}])}${field('Current relationship revision (0 for new)','revision',{type:'number',value:0})}${check('I confirm authority to link these accounts and the parent’s authorization to pay.','consent')}`,'Save billing relationship')}</section>
  <section class="card"><h2>Consolidate draft invoices</h2><p>Prepare ordinary division bill-run drafts first. The new invoice keeps each division’s exact tax and source calculation. No financial facts change until ordinary invoice approval and issue.</p>${form('hierarchy.invoice.prepare','/app/invoices/{id}',h`${select('Parent account','parent',choices)}${checks('Division drafts','invoices',drafts.map(d=>({value:d.id,label:`${d.name} — ${d.subtotal_cents/100}`})),[])}`,'Prepare consolidated invoice')}</section>
  <section class="card"><h2>Shared commitment tracking</h2><p>Tracks issued division spending against one agreed amount. Use Parent goodwill to apply available credit to an invoice.</p>${commitments.map(w=>h`<article><h3>${customers.find(c=>c.id===w.parent_id)?.name}</h3>${table(['Commitment$','Drawn$','Remaining$','Overage$'],[[cents(w.amount_cents),cents(w.drawnCents),cents(w.remainingCents),cents(w.overageCents)]])}${table(['Division','Invoice','Drawn$'],w.drawdowns.map((d:Row)=>[customers.find(c=>c.id===d.customer)?.name,h`<a href="/app/invoices/${d.invoice}">${d.number}</a>`,cents(d.amountCents)]))}</article>`)}
  ${form('hierarchy.commitment','/app/hierarchies',h`${select('Parent','parent',choices)}${field('Shared commitment amount','amount')}${field('From','from',{type:'date'})}${field('To (exclusive)','to',{type:'date'})}${check('I confirm these agreed tracking terms.','consent')}`,'Record shared commitment')}</section>`
}

function goodwillSection(actor: Actor, {targets, requests, threshold}: Awaited<ReturnType<typeof hierarchyGoodwillView>>) {
  const back = '/app/hierarchies#parent-goodwill'
  const invoices = new Map<string, Row[]>()
  for (const row of targets) {
    const grants = invoices.get(row.id)
    if (grants) grants.push(row)
    else invoices.set(row.id, [row])
  }
  return h`<section class="card" aria-labelledby="parent-goodwill"><h2 id="parent-goodwill">Parent goodwill</h2>
    <p>Spend a parent’s USD goodwill on an issued division invoice in the same billing entity. Review the amount before approving it.</p>
    ${invoices.size ? Array.from(invoices.values(), ([invoice, ...otherGrants]) => h`<details>
      <summary>${invoice.number} · ${invoice.division_name} · ${cents(invoice.owing)} due</summary>
      <p>Parent account: ${invoice.parent_name}</p>
      ${form('hierarchy.goodwill.prepare', back, h`${hidden('invoice', invoice.id)}
        ${select('Parent goodwill grant', 'grant', [invoice, ...otherGrants].map(row => ({value: row.grant_id, label: `${cents(row.remaining)} available · ${row.grant_id.slice(0,8)}`})))}
        ${field('Amount ($)', 'amount')}`, 'Prepare goodwill application', {secondary:true})}
    </details>`) : h`<p>No division invoices currently have parent goodwill available.</p>`}
    <h3>Goodwill applications</h3>
    ${table(['Invoice','Division','Parent','Amount','Prepared by','Review','Decision'],requests.map(r=>[
      h`<a href="/app/invoices/${r.invoice_id}">${r.number}</a>`,r.division_name,r.parent_name??'—',cents(r.amount_cents),r.prepared_name,
      r.approved_at === null ? h`Grant ${r.source_grant_id.slice(0,8)} · ${cents(r.remaining)} available · ${cents(r.owing)} due` : '—',
      r.approved_at !== null ? `Applied by ${r.approved_name}` :
      r.stale ? 'Sources changed. Prepare a new application.' :
      threshold !== null && r.amount_cents>threshold && r.prepared_by_id===actor.id ? 'Another approver is required' :
      form('hierarchy.goodwill.approve', back, hidden('request',r.id), 'Approve and apply goodwill', {secondary:true}),
    ]),{empty:'No goodwill applications.'})}
  </section>`
}
