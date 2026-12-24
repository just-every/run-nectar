import assert from 'node:assert/strict'
import {file} from './harness.mjs'
import {nativeCollectionEdge} from './native-collection.mjs'
const edge=nativeCollectionEdge()
export const harnessOptions=()=>({stripeFetch:edge.fetch,stripeSecret:'synthetic-nectar-1'})
export async function hierarchiesFlow(h,owner,{onState=async()=>{},configure,consolidate}={}) {
  const api=(path,body,status)=>h.api(path,owner,body,status)
  await h.advanceClock('2026-10-22T10:00:00Z');edge.capturedAt('2026-10-22T10:00:00Z')
  await api('business.configure',{...await api('business'),timezone:'UTC'})
  const make=async(n)=>(await api('customer.create',{external_id:`synthetic-nectar-hierarchy-${n}`,name:n===0?'Parent group':`Division ${n}`,billing_email:`division-${n}@example.test`})).id
  const parent=await make(0),children=await Promise.all([1,2,3].map(make)),other=await make(4)
  await api('access.give',{email:'hierarchy-finance@example.test',name:'Hierarchy Finance',role:'finance'})
  const finance=await h.signIn('hierarchy-finance@example.test',{requested:true}),agent={bearer:(await api('credential.issue',{name:'Hierarchy observer',scopes:['prepare']})).key}
  for(const who of [finance,agent])for(const action of ['hierarchy.configure','hierarchy.invoice.prepare','hierarchy.commitment'])await h.api(action,who,{},403)
  for(const who of [finance,agent])await h.api('hierarchies',who,undefined,403)
  const link=configure??(payload=>api('hierarchy.configure',payload))
  for(const customer of children)await link({customer,parent,billing_mode:'consolidated',revision:0,consent:true})
  await api('hierarchy.configure',{customer:parent,parent:children[0],billing_mode:'consolidated',revision:0,consent:true},409)
  await api('hierarchy.configure',{customer:other,parent:children[0],billing_mode:'consolidated',revision:0,consent:true},409)
  await api('hierarchy.configure',{customer:children[0],parent,billing_mode:'separate',revision:0,consent:true},409)
  await api('hierarchy.commitment',{parent,amount:'1000',from:'2026-09-01',to:'2026-11-01',consent:true})
  const product=(await api('product.create',{code:'synthetic-nectar-hierarchy-flat',name:'Division platform'})).id
  const flat=(await api('price.create',{product,kind:'flat',unit_amount:'100',taxable:false})).id
  const meter=(await api('meter.create',{code:'synthetic-nectar-hierarchy-calls',name:'Division calls',unit_label:'calls'})).id
  const usageProduct=(await api('product.create',{code:'synthetic-nectar-hierarchy-usage',name:'Division usage'})).id
  const usagePrice=(await api('price.create',{product:usageProduct,kind:'unit',unit_amount:'1',meter,taxable:false})).id
  const subscriptions=[]
  for(let i=0;i<3;i++)subscriptions.push((await api('subscription.create',{customer:children[i],start_date:'2026-09-01',price:[flat,usagePrice]})).id)
  await api('usage.submit',{events:children.map((_,i)=>({event_id:`synthetic-nectar-hierarchy-usage-${i}`,customer:`synthetic-nectar-hierarchy-${i+1}`,meter:'synthetic-nectar-hierarchy-calls',quantity:String((i+1)*10),occurred_at:'2026-09-15T12:00:00Z'}))})
  const run=await api('billrun.prepare',{period:'2026-09'}),drafts=(await api(`runs/${run.id}`)).invoices
  assert.deepEqual(drafts.map(i=>i.subtotal_cents).sort((a,b)=>a-b),[11000,12000,13000])
  await api('invoice.approve',{invoice:drafts[0].id,acknowledge:true},409)
  const prepare=consolidate??(payload=>api('hierarchy.invoice.prepare',payload))
  const invoice=(await prepare({parent,invoices:drafts.map(i=>i.id)})).id
  const saved=await api(`invoices/${invoice}`)
  assert.equal(saved.customer_id,parent);assert.equal(saved.subtotal_cents,36000);assert.equal(saved.tax_cents,0)
  assert.deepEqual(saved.calculation.inputs.consolidation.sections.map(s=>s.subtotalCents).sort((a,b)=>a-b),[11000,12000,13000])
  for(let n=1;n<=3;n++)assert.ok((await h.page(`/app/invoices/${invoice}`,owner)).includes(`<h3>Division ${n}</h3>`),'each division has its own charge section')
  await onState({label:'consolidated-draft',parent,invoice,children})
  await h.api('invoice.approve',finance,{invoice,acknowledge:true})
  const second=(await api('hierarchy.invoice.prepare',{parent,invoices:drafts.map(i=>i.id)})).id
  await api('invoice.approve',{invoice:second,acknowledge:true})
  await h.api('invoice.finalise',finance,{invoice,issue_date:'2026-10-01'})
  await api('invoice.finalise',{invoice:second,issue_date:'2026-10-01'},409)
  assert.ok((await api(`runs/${run.id}`)).invoices.every(i=>i.status==='discarded'))
  assert.equal((await api('billrun.prepare',{period:'2026-09'})).summary.invoices,0,'division service is not billed a second time')
  const pool=(await api('hierarchies')).commitments[0]
  assert.equal(pool.drawnCents,36000);assert.equal(pool.remainingCents,64000)
  assert.equal(new Set(pool.drawdowns.map(d=>d.customer)).size,3,'each division draws down the shared spending commitment')
  const revenue=await api(`revenue/${invoice}`)
  assert.equal(revenue.schedules.reduce((n,s)=>n+s.amountCents,0),36000)
  assert.equal(revenue.schedules.flatMap(s=>s.entries).reduce((n,e)=>n+e.amountCents,0),36000,'one exact revenue source for all divisions')
  assert.equal((await api(`invoices/${invoice}`)).total_cents,36000)
  const {csvRows}=await import('./financial-reports.mjs')
  assert.deepEqual(csvRows(await h.page('/app/exports/subscriptions.csv',owner)).filter(row=>subscriptions.includes(row.subscription_id)&&row.price_kind==='flat').map(row=>row.billed_through),['2026-10-01','2026-10-01','2026-10-01'],'the next biller sees what the parent’s bill covers')
  await onState({label:'consolidated-issued',parent,invoice,children})
  // The portal shows no group bill, so its evidence and answers show none either.
  await api('portal.configure',{hosts:[h.origin],parents:[]})
  const portal=(await api('portal.session.issue',{customer:parent,origin:h.origin,audience:'hosted'})).token,line=(await api(`invoices/${invoice}`)).lines[0].id
  for(const path of [`/portal/invoices/${invoice}?`,`/portal/evidence/invoices/${invoice}?`,`/portal/evidence/invoices/${invoice}/lines/${line}?`,`/portal/answer?invoice=${invoice}&question=total&`])assert.equal((await h.raw(`${path}session=${encodeURIComponent(portal)}`)).status,404,path)
  await link({customer:children[2],parent,billing_mode:'separate',revision:1,consent:true})
  await api('usage.submit',{events:children.map((_,i)=>({event_id:`synthetic-nectar-hierarchy-next-${i}`,customer:`synthetic-nectar-hierarchy-${i+1}`,meter:'synthetic-nectar-hierarchy-calls',quantity:'10',occurred_at:'2026-10-15T12:00:00Z'}))})
  await h.advanceClock('2026-11-02T10:00:00Z');edge.capturedAt('2026-11-02T10:00:00Z')
  const next=await api('billrun.prepare',{period:'2026-10'}),separate=(await api(`runs/${next.id}`)).invoices.find(i=>i.customer_id===children[2])
  await api('invoice.approve',{invoice:separate.id,acknowledge:true});await api('invoice.finalise',{invoice:separate.id,issue_date:'2026-11-01'})
  await api('collection.customer.bind',{customer:parent,account_ref:'synthetic-nectar-native-account-1',stripe_customer_ref:'synthetic-nectar-native-customer-1',confirm:true})
  const collection=await api('collection.prepare',{invoice:separate.id})
  assert.equal(collection.review.customerId,children[2]);assert.equal(collection.review.payerCustomerId,parent)
  assert.equal(collection.review.customerRef,'synthetic-nectar-native-customer-1')
  await onState({label:'parent-card-review',parent,invoice:separate.id,children})
  // The parent says it sent a transfer. Its card waits until a person finds that the money never came.
  const waiting=async id=>(await api(`invoices/${id}`)).heldMoney
  const advice=(await api('remittance.upload',{file:file('parent.csv','receipt_id,received_on,currency,amount,customer,invoice_reference,allocation_amount\nsynthetic-nectar-parent-transfer,2026-11-02,USD,110.00,synthetic-nectar-hierarchy-0,,\n')})).id
  assert.deepEqual((await waiting(separate.id)).sources.map(s=>[s.id,s.kind,s.whose,s.cents]),[[advice,'staged','payer',11000]])
  assert.equal((await api('collection.confirm',collection.instructions.confirm,409)).error,'invoice_money_held')
  await h.api('remittance.set_aside',agent,{receipt:advice,reason:'Not decided by an agent'},403)
  await h.api('remittance.set_aside',finance,{receipt:advice,reason:'The bank has no such transfer'})
  assert.equal(await waiting(separate.id),null)
  const confirmed=await api('collection.confirm',collection.instructions.confirm)
  assert.equal(confirmed.status,'collected')
  assert.equal((await api(`invoices/${separate.id}`)).balanceCents,0)
  assert.equal(edge.calls.filter(c=>c.method==='POST'&&c.path==='/payment_intents').length,1)
  assert.equal(edge.calls.find(c=>c.method==='POST'&&c.path==='/payment_intents').form.customer,'synthetic-nectar-native-customer-1')
  assert.equal((await api(`customers/${parent}`)).ledger.payments.length,0,'the parent card does not invent a second parent receivable')
  const updated=(await api('hierarchies')).commitments[0]
  assert.equal(updated.drawnCents,47000);assert.equal(updated.remainingCents,53000)
  const parentRecord=await api(`customers/${parent}`)
  assert.deepEqual(parentRecord.childAccounts.map(row=>row.record.id).sort(),[...children].sort())
  assert.equal(parentRecord.ledger.payments.length,0)
  for(const {record} of parentRecord.childAccounts){
    assert.deepEqual(record.ledger,(await api(`customers/${record.id}`)).ledger,'Each child retains its own exact ledger; parent payment is never counted twice')
    assert.ok(record.billingRecord.subscriptionHistory.every(s=>s.record.customer_id===record.id))
    assert.deepEqual(record.childAccounts,[])
  }
  assert.equal(parentRecord.childAccounts.find(row=>row.record.id===children[2]).record.ledger.paidCents,11000)
  assert.ok((await h.page(`/app/customers/${parent}`,owner)).includes(separate.id))
  await onState({label:'parent-card-collected',parent,invoice:separate.id,children})
  // Money the parent already sent waits on the division's next bill, and moves there when a person says that it is for it.
  const charge=(await api('charge.add',{customer:children[2],amount:'40',description:'Division setup',effective_date:'2026-11-02',taxable:false})).charge
  const setup=(await api('invoice.manual',{customer:children[2],charges:[charge],service_date:'2026-11-02'})).id
  const sent=(await api('payment.record',{customer:parent,amount:'40',received_on:'2026-11-02',method:'bank_transfer',reference:'Parent paid ahead'})).payment
  await api('invoice.approve',{invoice:setup,acknowledge:true});await api('invoice.finalise',{invoice:setup,issue_date:'2026-11-02'})
  assert.equal((await api('collection.prepare',{invoice:setup},409)).error,'invoice_money_held')
  assert.equal((await api('balance.apply',{invoice:setup,held:(await waiting(setup)).basis},409)).error,'no_balance_available','the parent’s money is not spent as the division’s credit')
  await api('payment.move',{payment:sent,from:'credit',invoice:setup,reason:'Paid for the division'})
  assert.equal((await api(`invoices/${setup}`)).balanceCents,0)
  assert.equal((await api(`customers/${parent}`)).ledger.payments.length,0)
  // Erasing one division removes its personal source text without losing the
  // parent's or other divisions' financial facts and saved revenue schedules.
  await api('erasure.request',{customer:children[0]})
  const message=h.mails.at(-1),href=`${message.text??''} ${message.html??''}`.match(/https?:\/\/[^\s"<]+\/erase\/[a-f0-9]{64}/)[0]
  assert.equal((await h.raw(new URL(href).pathname,{form:new URLSearchParams({confirm:'yes'})})).status,200)
  await api('erasure.approve',{request:(await api('erasures')).find(r=>r.customer_id===children[0]).id,confirm:true})
  const retained=await api(`invoices/${invoice}`)
  assert.equal(retained.total_cents,36000)
  assert.ok(!JSON.stringify(retained).includes('Division 1'))
  const afterErasure=await api(`revenue/${invoice}`)
  assert.equal(afterErasure.schedules.reduce((n,s)=>n+s.amountCents,0),36000)
  assert.ok(JSON.stringify(retained).includes('Division 2'),'another division keeps its own description')
  console.log('hierarchiesFlow: three-division frozen consolidation, once-only billing/revenue, separate parent-card collection and pooled spend passed')
  return {parent,children,invoice,separate:separate.id}
}

// Parent tax settings must never recalculate the divisions' once-rounded tax.
export async function hierarchyTaxFlow(h,owner,{onState=async()=>{}}={}) {
  const api=(path,body,status)=>h.api(path,owner,body,status)
  await h.advanceClock('2026-10-22T12:00:00Z')
  await api('business.configure',{...await api('business'),timezone:'UTC'})
  const {applyPolicy}=await import('./policy-helper.mjs')
  await applyPolicy(h,owner,'tax.declare',{tax_jurisdiction:'CA',tax_mode:'flat_rate',tax_rate:'6.25',tax_note:'Synthetic division rounding proof'})
  await api('tax.review',{revision:(await api('business')).revision})
  const make=async(n,exempt=false)=>(await api('customer.create',{external_id:`synthetic-nectar-hierarchy-tax-${n}`,name:n===0?'Exempt parent':`Tax division ${n}`,billing_email:`tax-division-${n}@example.test`,tax_exempt:exempt,tax_exempt_ref:exempt?'synthetic-nectar-exempt':''})).id
  const parent=await make(0,true),children=[]
  const product=(await api('product.create',{code:'synthetic-nectar-hierarchy-rounding',name:'Rounding-sensitive service'})).id
  const price=(await api('price.create',{product,kind:'flat',unit_amount:'0.08',taxable:true})).id
  for(let n=1;n<=3;n++){
    const child=await make(n,n===3);children.push(child)
    await api('hierarchy.configure',{customer:child,parent,billing_mode:'consolidated',revision:0,consent:true})
    await api('subscription.create',{customer:child,start_date:'2026-09-01',price:[price]})
  }
  const run=await api('billrun.prepare',{period:'2026-09'}),drafts=(await api(`runs/${run.id}`)).invoices
  assert.deepEqual(drafts.map(i=>i.tax_cents).sort(),[0,1,1],'each taxable division rounds its own half-cent once')
  const invoice=(await api('hierarchy.invoice.prepare',{parent,invoices:drafts.map(i=>i.id)})).id
  const saved=await api(`invoices/${invoice}`)
  assert.deepEqual([saved.subtotal_cents,saved.tax_cents,saved.total_cents],[24,2,26])
  assert.deepEqual(saved.calculation.inputs.consolidation.sections.map(s=>s.taxCents).sort(),[0,1,1])
  await api('invoice.approve',{invoice,acknowledge:true});await api('invoice.finalise',{invoice,issue_date:'2026-10-01'})
  assert.deepEqual([(await api(`invoices/${invoice}`)).total_cents,(await api(`revenue/${invoice}`)).schedules.reduce((n,s)=>n+s.amountCents,0)],[26,24],'tax remains outside revenue')
  await onState({label:'division-tax-custody',invoice,parent,children})
  console.log('hierarchyTaxFlow: exempt parent preserves each division\'s tax exemption and once-rounded cents, outside revenue')
}
