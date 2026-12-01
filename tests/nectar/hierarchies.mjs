import assert from 'node:assert/strict'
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
  await onState({label:'consolidated-issued',parent,invoice,children})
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

// CAT-009: the two financial facts have independent retention and one approval.
export async function hierarchyGoodwillFlow(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  const { applyPolicy } = await import('./policy-helper.mjs')
  await h.advanceClock('2026-11-03T20:00:00Z')
  const customer = async (code, currency = 'USD') => (await api('customer.create', {
    external_id: `hierarchy-goodwill-${code}`, name: `Goodwill ${code}`, billing_email: `${code}@example.test`, currency,
  })).id
  const parent = await customer('parent')
  const division = await customer('division')
  const other = await customer('unlinked')
  const link = (customer, revision = 0) => api('hierarchy.configure', {customer,parent,billing_mode:'separate',revision,consent:true})
  await link(division)
  await api('access.give', {email:'goodwill-finance@example.test',name:'Goodwill Finance',role:'finance'})
  await api('access.give', {email:'goodwill-accountant@example.test',name:'Goodwill Accountant',role:'accountant'})
  const finance = await h.signIn('goodwill-finance@example.test', {requested:true})
  const accountant = await h.signIn('goodwill-accountant@example.test', {requested:true})
  const agent = {bearer:(await api('credential.issue', {name:'Goodwill observer',scopes:['prepare']})).key}
  const issue = async (customer, amount, date = '2026-11-03') => {
    const charge = (await api('charge.add', {customer,amount,description:'Division service',effective_date:date,taxable:false})).charge
    const invoice = (await api('invoice.manual', {customer,charges:[charge],service_date:date})).id
    await api('invoice.approve', {invoice,acknowledge:true})
    await api('invoice.finalise', {invoice,issue_date:date})
    return invoice
  }
  const invoice = await issue(division,'1500')
  const unlinked = await issue(other,'1500')
  await api('balance.goodwill', {customer:parent,amount:'2000',reason:'Parent service adjustment'})
  await api('balance.goodwill', {customer:other,amount:'2000',reason:'An unrelated grant'})
  const balance = who => api(`customers/${who}/balance`)
  const grant = (await balance(parent)).grants[0].id
  const prepare = 'hierarchy.goodwill.prepare', approve = 'hierarchy.goodwill.approve'
  const payload = {invoice,grant,amount:'1500'}
  const page = '/app/hierarchies'
  for (const who of [accountant,agent]) {
    await h.api(prepare,who,payload,403)
    await h.api(approve,who,{request:'missing'},403)
  }
  await h.page(page,accountant,403)
  await h.api(approve,undefined,{request:'missing'},401)
  await api(prepare,{...payload,invoice:unlinked},409)
  await api(prepare,{...payload,grant:(await balance(other)).grants[0].id},409)
  await api(prepare,{...payload,amount:'1500.01'},409)

  const crossEntity = await customer('different-entity')
  await link(crossEntity)
  const entity = (await api('entity.create', {revision:(await api('business')).revision,
    legal_name:'Goodwill Entity',address:'1 Synthetic Way, CA, US',ein:'12-3456789',invoice_prefix:'GOODWILL',
    invoice_number_width:4,payment_terms_days:30,processor_account_ref:'synthetic-goodwill-processor',
    ledger_company_ref:'synthetic-goodwill-ledger',tax_registration:'synthetic-goodwill-tax'})).id
  await api('customer.entity',{revision:(await api('business')).revision,customer:crossEntity,entity,confirm:true})
  const differentEntity = await issue(crossEntity,'1500')
  await api(prepare,{...payload,invoice:differentEntity},409)
  assert.equal((await api('customer.entity',{revision:(await api('business')).revision,customer:parent,entity,confirm:true},409)).error,'customer_entity_fixed_after_goodwill')

  // An ordinary form creates the request. Even the owner needs a second
  // person above the limit, and a stale hierarchy decision cannot spend.
  await api('webhook.register',{url:'https://receiver.nectar-app.com/webhooks',consent:true})
  await applyPolicy(h,owner,'credit.policy',{two_person_above:'1000'})
  const stale = (await api(prepare,payload)).request
  await link(division,1)
  assert.equal((await h.api(approve,finance,{request:stale},409)).error,'hierarchy_goodwill_stale')
  assert.equal((await balance(parent)).goodwillCents,200000)
  const prepareScreen = await h.page(page,owner)
  assert.ok(prepareScreen.includes(`action="/app/do/${prepare}"`) && prepareScreen.includes(grant))
  const submitted = await h.submit(prepare,owner,payload,`${page}#parent-goodwill`)
  assert.equal(submitted.pathname,page)
  assert.match(await h.page(page,owner),/Another approver is required/)
  const financeScreen = await h.page(page,finance)
  assert.match(financeScreen,/Approve and apply goodwill/)
  assert.doesNotMatch(financeScreen,/Save billing relationship/)
  const request = financeScreen.match(/name="request" value="([^"]+)"/)[1]
  assert.notEqual(request,stale)
  assert.equal((await api(approve,{request},409)).error,'second_approver_required')

  // The invoice was issued yesterday. Approval is a later financial event.
  await h.advanceClock('2026-11-04T20:00:00Z')
  await h.rejectAudit(approve)
  try {
    const refused = await h.raw(`/api/nectar/${approve}`,{cookie:finance,body:{request}})
    assert.equal(refused.status,500)
    await refused.text()
    assert.equal((await balance(parent)).goodwillCents,200000)
    assert.equal((await api(`invoices/${invoice}`)).balanceCents,150000)
    assert.equal((await api('webhooks')).deliveries.filter(row=>row.type==='invoice.paid' && row.subject===invoice).length,0)
  } finally {
    await h.rejectAudit()
  }

  // Race the page form against the JSON API. Exactly one approval is audited.
  const results = await Promise.all([
    h.submit(approve,finance,{request},`${page}#parent-goodwill`),
    h.raw(`/api/nectar/${approve}`,{cookie:finance,body:{request}}),
  ])
  const formWon = !results[0].searchParams.has('error')
  assert.equal(results[1].status,formWon ? 409 : 200)
  await h.api(approve,finance,{request},409)
  const issued = await api(`invoices/${invoice}`)
  assert.deepEqual([issued.total_cents,issued.creditedCents,issued.paidCents,issued.balanceCents],[150000,150000,0,0])
  assert.deepEqual(issued.balanceApplications.map(row=>[row.mode,row.amount_cents]),[['parent-goodwill',150000]])
  const parentAfter = await balance(parent)
  assert.equal(parentAfter.goodwillCents,50000)
  assert.deepEqual(parentAfter.ledger.filter(row=>row.kind==='hierarchy-debit').map(row=>row.amountCents),[150000])
  assert.equal((await balance(division)).goodwillCents,0)
  const paid = (await api('webhooks')).deliveries.filter(row=>row.type==='invoice.paid' && row.subject===invoice)
  assert.equal(paid.length,1)
  const event = JSON.parse((await api(`webhooks/${paid[0].id}`)).event.payload_json)
  assert.equal(event.data.cash_allocated_cents,0)
  assert.equal((await api('audit')).filter(row=>row.action===approve && row.subject===request).length,1)
  assert.match(await h.page(page,finance),/Applied by Goodwill Finance/)

  const erase = async customer => {
    const request = (await api('erasure.request',{customer})).id
    const message = h.mails.at(-1)
    const href = `${message.text??''} ${message.html??''}`.match(/https?:\/\/[^\s"<]+\/erase\/[a-f0-9]{64}/)[0]
    assert.equal((await h.raw(new URL(href).pathname,{form:new URLSearchParams({confirm:'yes'})})).status,200)
    return await api('erasure.approve',{request,confirm:true})
  }
  const erased = await erase(division)
  assert.equal(erased.receipt.retained.until,'2033-11-04','retention starts from the latest approved credit, even on an older invoice')
  assert.equal((await api(`invoices/${invoice}`)).balanceCents,0,'the division receipt survives while its invoice is retained')
  assert.equal((await balance(parent)).goodwillCents,50000)
  await h.advanceClock('2033-11-03T20:00:00Z')
  assert.ok(!(await api('erasure.purge',{})).removed.includes(erased.id))
  await h.advanceClock(`${erased.receipt.retained.until}T20:00:00Z`)
  assert.ok((await api('erasure.purge',{})).removed.includes(erased.id))
  await api(`invoices/${invoice}`,undefined,404)
  await api(approve,{request},404)
  const surviving = await balance(parent)
  assert.equal(surviving.goodwillCents,50000,'financial expiry of the division cannot restore spent parent credit')
  assert.deepEqual(surviving.ledger.filter(row=>row.kind==='hierarchy-debit').map(row=>row.amountCents),[150000])
  const report = await api(`reports/credit-balances?customer=${parent}`)
  assert.equal(report.totalCents,50000)
  const source = await api(`reports/credit-balances/goodwill-${grant}?customer=${parent}`)
  assert.deepEqual(source.components.map(row=>row.amountCents),[200000,-150000])
  assert.equal((await api('close-tieout')).totals.credit.differenceCents,0)

  // The ordinary application path cannot spend the purged division receipt
  // again, even though only the parent's own grant and debit still exist.
  const parentInvoice = await issue(parent,'2000',erased.receipt.retained.until)
  await api('balance.apply',{invoice:parentInvoice})
  assert.equal((await api(`invoices/${parentInvoice}`)).balanceCents,150000)
  assert.equal((await balance(parent)).goodwillCents,0)

  // The inverse retention order also preserves the receiving invoice.
  const laterDivision = await customer('later-division')
  await link(laterDivision)
  await api('balance.goodwill',{customer:parent,amount:'25',reason:'Second parent service adjustment'})
  const laterGrant = (await balance(parent)).grants[0].id
  const laterInvoice = await issue(laterDivision,'35',erased.receipt.retained.until)
  const laterRequest = (await h.api(prepare,finance,{invoice:laterInvoice,grant:laterGrant,amount:'25'})).request
  await h.api(approve,finance,{request:laterRequest})
  assert.equal((await api(`invoices/${laterInvoice}`)).balanceCents,1000)
  const payment = (await api('payment.record',{customer:laterDivision,amount:'10',received_on:erased.receipt.retained.until,
    method:'bank_transfer',reference:'Goodwill and cash'})).payment
  await api('payment.allocate',{payment,invoice:laterInvoice,amount:'10'})
  assert.equal((await api('webhooks')).deliveries.filter(row=>row.type==='invoice.paid' && row.subject===laterInvoice).length,1)
  const crossCurrency = await customer('different-currency','CAD')
  await api('hierarchy.configure',{customer:crossCurrency,parent,billing_mode:'separate',revision:0,consent:true},409)
  const differentCurrency = await issue(crossCurrency,'1500')
  await api(prepare,{...payload,invoice:differentCurrency},409)
  const erasedParent = await erase(parent)
  await h.advanceClock(`${erasedParent.receipt.retained.until}T20:00:00Z`)
  assert.ok((await api('erasure.purge',{})).removed.includes(erasedParent.id))
  const survivingInvoice = await api(`invoices/${laterInvoice}`)
  assert.deepEqual([survivingInvoice.creditedCents,survivingInvoice.paidCents,survivingInvoice.balanceCents],[2500,1000,0])
  assert.match(await h.page(`/app/invoices/${laterInvoice}`,finance),/Parent goodwill applied/)
  assert.doesNotMatch(await h.page(page,finance),/Goodwill parent/)

  console.log('hierarchyGoodwillFlow: finance approval once, scoped balances, and independent custody after division financial expiry passed')
}
