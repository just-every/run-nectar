// Real Worker, portal signatures, approval, purchase invoices, balances and
// receipts. Only Stripe's network boundary is synthetic.
import assert from 'node:assert/strict'
import { applyPolicy } from './policy-helper.mjs'
import { nativeCollectionEdge } from './native-collection.mjs'
import { totp } from './mfa.mjs'
const edge=nativeCollectionEdge()
const transferFields={bankName:'Synthetic Remittance Bank',accountHolderName:'Synthetic Merchant Treasury',accountNumber:'990000123456',routingNumber:'110000000',accountType:'checking',networks:['ach','domestic_wire_us'],currency:'USD',country:'US',testMode:true}
const stripeFetch=async request=>{
  const path=new URL(request.url).pathname
  if(path==='/v1/customers/synthetic-nectar-native-customer-1/cash_balance')return Response.json({object:'cash_balance',customer:'synthetic-nectar-native-customer-1',livemode:false,settings:{reconciliation_mode:'manual'}})
  if(path==='/v1/customers/synthetic-nectar-native-customer-1/funding_instructions'){
    assert.equal(request.method,'POST')
    assert.deepEqual(Object.fromEntries(new URLSearchParams(await request.text())),{funding_type:'bank_transfer',currency:'usd','bank_transfer[type]':'us_bank_transfer'})
    return Response.json({object:'funding_instructions',funding_type:'bank_transfer',currency:'usd',livemode:false,bank_transfer:{type:'us_bank_transfer',country:'US',financial_addresses:[{type:'aba',supported_networks:['ach','domestic_wire_us'],aba:{bank_name:'Synthetic Remittance Bank',account_holder_name:'Synthetic Merchant Treasury',account_number:'990000123456',routing_number:'110000000',account_type:'checking'}}]}})
  }
  return edge.fetch(request)
}
export const harnessOptions=()=>({stripeFetch,stripeSecret:'synthetic-nectar-1',stripeSecondarySecret:'synthetic-nectar-2'})
export async function prepaidTopupFlow(h,owner,{onState=async()=>{},acceptAuthorization,approveAuthorization,revokeAuthorization}={}){
  const api=(path,body,status)=>h.api(path,owner,body,status),posts=()=>edge.calls.filter(call=>call.method==='POST'&&call.path==='/payment_intents').length
  let instant='2026-11-02T18:00:00Z'
  await h.advanceClock(instant);edge.capturedAt(instant)
  await api('business.configure',{...await api('business'),timezone:'UTC'})
  await applyPolicy(h,owner,'tax.declare',{tax_jurisdiction:'CA',tax_mode:'no_tax',tax_note:'Synthetic customer-authorized prepaid topup'})
  await api('tax.review',{revision:(await api('business')).revision})
  await api('access.give',{email:'synthetic-nectar-501@example.test',name:'Synthetic independent finance',role:'finance'})
  const finance=await h.signIn('synthetic-nectar-501@example.test',{requested:true})
  await api('access.give',{email:'synthetic-nectar-504@example.test',name:'Synthetic topup support',role:'support'})
  const support=await h.signIn('synthetic-nectar-504@example.test',{requested:true}),agent={bearer:(await api('credential.issue',{name:'Synthetic topup observer',scopes:['prepare']})).key}
  const product=(await api('product.create',{code:'synthetic-nectar-502',name:'Synthetic daily service'})).id
  const meter=(await api('meter.create',{code:'synthetic-nectar-503',name:'Synthetic daily units',unit_label:'units'})).id
  const price=(await api('price.create',{product,meter,kind:'unit',unit_amount:'1',taxable:false,billing_interval:'daily',billing_timing:'arrears'})).id
  const rows=[]
  const submit=(row,id,amount,date)=>api('usage.submit',{events:[{event_id:`synthetic-nectar-${id}`,customer:row.external,meter:'synthetic-nectar-503',quantity:amount,occurred_at:`${date}T12:00:00Z`}]})
  const issue=async row=>{
    const run=await api('billrun.prepare',{period:'2026-11'}),invoices=(await api(`runs/${run.id}`)).invoices.filter(invoice=>invoice.subscription_id===row.subscription&&invoice.period_end<=instant.slice(0,10))
    assert.ok(invoices.length)
    for(const invoice of invoices){await api('invoice.approve',{invoice:invoice.id,acknowledge:true});await api('invoice.finalise',{invoice:invoice.id,issue_date:instant.slice(0,10)})}
  }
  edge.customers.set('synthetic-nectar-native-customer-5',{account:1,method:'synthetic-nectar-native-card-5'})
  for(let n=1;n<=5;n++){
    // Network-edge customer two belongs to the second configured account.
    const external=`synthetic-nectar-${510+n}`,customer=(await api('customer.create',{external_id:external,name:`Synthetic topup ${n}`,billing_email:`${external}@example.test`})).id
    const subscription=(await api('subscription.create',{customer,start_date:'2026-11-01',price:[price]})).id
    const row={customer,subscription,external,n};rows.push(row)
    const terms={subscription,mode:'grant',kind:'money',source:'purchase',amount:'10000',effective_date:'2026-11-01',expires_date:'2027-02-01',priority:10,expiry_consent:true}
    const grant=await api('prepaid.prepare',terms);await h.api('prepaid.decide',finance,{request:grant.request,decision:'approved'})
    const invoice=(await api('prepaid.purchase.prepare',{intent:grant.request,issue_date:'2026-11-01'})).invoice
    await api('invoice.approve',{invoice,acknowledge:true});await api('invoice.finalise',{invoice,issue_date:'2026-11-01'})
    const payment=await api('payment.record',{customer,amount:'10000',received_on:'2026-11-01',method:'bank_transfer',reference:`synthetic-nectar-${520+n}`})
    await api('payment.allocate',{payment:payment.payment,invoice,amount:'10000'});await api('prepaid.funding.confirm',{intent:grant.request,confirm:true})
    const consent=await api('prepaid.prepare',{...terms,mode:'consent',amount:'5000',threshold:'1000',funding_consent:true});await h.api('prepaid.decide',finance,{request:consent.request,decision:'approved'})
    row.consent=consent.request
    await submit(row,530+n,'9100','2026-11-01');await issue(row)
    row.account=`synthetic-nectar-native-account-${n===2?2:1}`
    await api('collection.customer.bind',{customer,account_ref:row.account,stripe_customer_ref:`synthetic-nectar-native-customer-${n}`,confirm:true})
    assert.equal((await api(`prepaid/${subscription}`)).balances[0].remainingN,90000)
  }
  assert.equal(posts(),0)
  await api('prepaid.topup.run',{authorization:rows[0].consent},404)
  assert.equal(posts(),0,'Merchant consent and a low balance alone never authorize a charge')
  await api('portal.configure',{hosts:[h.origin],parents:['https://app.example.com']})
  const factor=await api('mfa.totp.start',{})
  await api('mfa.totp.confirm',{factor:factor.factor,code:totp(factor.secret,Date.parse(instant))});await api('mfa.policy',{scope:'roles',roles:['owner']})
  const funding=await api('transfer.instructions.prepare',{customer:rows[0].customer,account_ref:rows[0].account})
  assert.deepEqual((await api('transfer.instructions.confirm',funding.confirm)).instructions,transferFields)
  const portal=async row=>api('portal.session.issue',{customer:row.customer,origin:h.origin,audience:'hosted'})
  const portalPost=async(path,session,body,status=200)=>{const response=await h.raw(`${path}?session=${encodeURIComponent(session.token)}`,{body});assert.equal(response.status,status);return response.status===200?response.json():null}
  for(const row of rows){
    row.authorization=await api('prepaid.topup.prepare',{consent:row.consent,period_cap:'5000',start_date:'2026-11-02',end_date:'2027-01-01',account_ref:row.account})
    await api('prepaid.topup.run',{authorization:row.authorization.id},409)
    await h.api('prepaid.topup.decide',finance,{authorization:row.authorization.id,basis_hash:row.authorization.basis,decision:'approved'},409)
    row.portal=await portal(row)
    const quote=await h.raw(`/portal/prepaid-topups/${row.authorization.id}?session=${encodeURIComponent(row.portal.token)}`)
    assert.equal(quote.status,200);const viewed=await quote.json()
    assert.deepEqual([viewed.quote.thresholdN,viewed.quote.amountCents,viewed.quote.periodCapCents],[100000,500000,500000])
    assert.equal(viewed.quote.period,'business_calendar_month');assert.equal(viewed.quote.timezone,'UTC')
    await portalPost('/portal/prepaid-topup.accept',row.portal,{authorization:row.authorization.id,basis_hash:'changed',accept:true},409)
    // Inside another site the customer reads the terms; accepting them takes the customer's own billing page.
    const framed=await api('portal.session.issue',{customer:row.customer,origin:h.origin,audience:'embedded',parent:'https://app.example.com'})
    await portalPost('/portal/prepaid-topup.accept',framed,{authorization:row.authorization.id,basis_hash:row.authorization.basis,accept:true},403)
    const inside=await h.page(`/portal/prepaid-topups/${row.authorization.id}?session=${encodeURIComponent(framed.token)}`)
    assert.doesNotMatch(inside,/prepaid-topup\.accept/);assert.match(inside,/prepaid-topup\.revoke/)
    if(acceptAuthorization)await acceptAuthorization({row,session:row.portal,owner,finance})
    else await portalPost('/portal/prepaid-topup.accept',row.portal,{authorization:row.authorization.id,basis_hash:row.authorization.basis,accept:true})
    await api('prepaid.topup.decide',{authorization:row.authorization.id,basis_hash:row.authorization.basis,decision:'approved'},409)
    if(approveAuthorization)await approveAuthorization({row,session:row.portal,owner,finance})
    else await h.api('prepaid.topup.decide',finance,{authorization:row.authorization.id,basis_hash:row.authorization.basis,decision:'approved'})
    await onState({label:'active',row,session:row.portal,owner,finance})
  }
  const readsBefore=edge.calls.length
  const financeQuotes=await h.api(`prepaid/topup-authorizations?subscription=${rows[0].subscription}`,finance)
  assert.equal(financeQuotes[0].basis,rows[0].authorization.basis);assert.equal(financeQuotes[0].quote.amountCents,500000)
  assert.equal(financeQuotes[0].acceptance.basis,rows[0].authorization.basis)
  for(const who of [support,agent])await h.api(`prepaid/topup-authorizations?subscription=${rows[0].subscription}`,who,undefined,403)
  assert.equal(edge.calls.length,readsBefore,'Reviewing the exact approved financial/card quote performs no provider request')
  const first=rows[0],before=posts()
  await h.api('prepaid.topup.run',finance,{authorization:first.authorization.id},403)
  await h.api('prepaid.topup.reconcile',finance,{claim:'synthetic-nectar-absent'},403)
  const foreignOrigin=await h.raw(`/portal/prepaid-topup.revoke?session=${encodeURIComponent(first.portal.token)}`,{body:{authorization:first.authorization.id},headers:{origin:'https://foreign.example'}})
  assert.equal(foreignOrigin.status,403)
  assert.equal((await h.raw('/portal/prepaid-topup.accept?session=forged',{body:{authorization:first.authorization.id,basis_hash:first.authorization.basis,accept:true}})).status,401)
  await portalPost('/portal/prepaid-topup.accept',rows[1].portal,{authorization:first.authorization.id,basis_hash:first.authorization.basis,accept:true},404)
  await h.api('prepaid.topup.prepare',finance,{consent:first.consent},403)
  const attempts=await Promise.all([1,2].map(()=>h.raw('/api/nectar/prepaid.topup.run',{cookie:owner,body:{authorization:first.authorization.id}})))
  assert.ok(attempts.every(response=>[200,409].includes(response.status)))
  assert.equal(posts(),before+1,'Concurrent jobs own one durable crossing and one off-session PaymentIntent')
  const claims=await api(`prepaid/topup-claims?subscription=${first.subscription}`),claim=claims[0]
  const topupInvoice=await api(`invoices/${claim.invoice_id}`)
  assert.deepEqual(JSON.parse(topupInvoice.transfer_instructions_json).fields,transferFields,'The automatic native top-up issue door freezes the same retained instructions')
  const topupSession=await portal(first)
  const topupHtml=await h.page(`/portal/invoices/${claim.invoice_id}?session=${encodeURIComponent(topupSession.token)}`)
  const topupPdf=await h.raw(`/portal/invoices/${claim.invoice_id}?session=${encodeURIComponent(topupSession.token)}&format=pdf`)
  assert.equal(topupPdf.status,200)
  const topupText=[...Buffer.from(await topupPdf.arrayBuffer()).toString('latin1').matchAll(/<([0-9a-f]+)> Tj/g)].map(match=>Buffer.from(match[1],'hex').toString('latin1')).join(' ')
  const topupOverview=await h.page(`/portal?session=${encodeURIComponent(topupSession.token)}`)
  // The card already paid it, so the portal and PDF say so and give no way to pay it again.
  for(const text of [topupHtml,topupOverview,topupText]){
    assert.ok(text.includes('Paid. Nothing is owed on this invoice.'))
    for(const value of ['Synthetic Remittance Bank','Synthetic Merchant Treasury','990000123456','110000000'])assert.ok(!text.includes(value))
  }

  assert.equal(claim.status,'collected');assert.equal(claim.amount_cents,500000);assert.ok(claim.payment_id)
  assert.equal((await api(`prepaid/${first.subscription}`)).balances[0].remainingN,590000)
  assert.equal((await api(`invoices/${claim.invoice_id}`)).balanceCents,0)
  const invoiceOriginal=(await api(`invoices/${claim.invoice_id}`)).calculation
  const ledger=await api(`prepaid/${first.subscription}`)
  assert.equal(ledger.fundingIntents.filter(intent=>intent.consent_id===first.consent&&intent.status==='pending').length,0,'Unissued manual requests cannot compete with the automatic funded purchase')
  const post=edge.calls.filter(call=>call.method==='POST').at(-1)
  assert.equal(post.form.off_session,'true');assert.equal(post.form['payment_method_types[0]'],'card');assert.equal(post.form.receipt_email,undefined)
  await api('prepaid.topup.run',{authorization:first.authorization.id});assert.equal(posts(),before+1)
  await onState({label:'funded',row:first,claim,owner,finance})
  instant='2026-11-03T18:00:00Z';await h.advanceClock(instant);edge.capturedAt(instant)
  const staleFactor=await api('prepaid.topup.prepare',{consent:first.consent,period_cap:'5000',start_date:'2026-11-03',end_date:'2027-01-01',account_ref:first.account},403)
  assert.equal(staleFactor.error,'mfa_step_up_required','A stale merchant factor cannot prepare new automatic charge authority')
  await submit(first,540,'5000','2026-11-02');await issue(first)
  assert.equal((await api(`prepaid/${first.subscription}`)).balances[0].remainingN,90000)
  const capped=await api('prepaid.topup.run',{authorization:first.authorization.id},409)
  assert.equal(capped.error,'topup_monthly_cap');assert.equal(posts(),before+1,'A second crossing in the same business calendar month stops at the exact signed cap')
  const unknown=rows[1];edge.loseBeforePayment()
  // The answer is lost, and saving that fails too: the claim made before the charge still answers, and stands.
  await h.rejectAudit('prepaid.topup.outcome')
  const lost=await api('prepaid.topup.run',{authorization:unknown.authorization.id})
  await h.rejectAudit(null)
  assert.equal(lost.status,'claimed');const afterUnknown=posts(),reads=edge.calls.length
  await api('prepaid.topup.run',{authorization:unknown.authorization.id})
  assert.equal((await api('prepaid.topup.reconcile',{claim:lost.id})).status,'uncertain')
  assert.equal(posts(),afterUnknown,'Unknown results never retry the provider write')
  assert.ok(edge.calls.slice(reads).some(call=>call.method==='GET'&&call.path==='/payment_intents/search'))
  assert.ok(edge.calls.slice(reads).some(call=>call.method==='GET'&&call.path==='/payment_intents'))
  await onState({label:'uncertain',row:unknown,claim:lost,owner,finance})
  await api('mfa.verify',{code:totp(factor.secret,Date.parse(instant))})
  const revoked=rows[2],session=await portal(revoked)
  if(revokeAuthorization)await revokeAuthorization({row:revoked,session,owner,finance})
  else await portalPost('/portal/prepaid-topup.revoke',session,{authorization:revoked.authorization.id})
  await onState({label:'revoked',row:revoked,session,owner,finance})
  await api('prepaid.topup.run',{authorization:revoked.authorization.id},409);assert.equal(posts(),afterUnknown)
  const replaced=rows[3],card=edge.customers.get('synthetic-nectar-native-customer-4'),originalMethod=card.method
  card.method='synthetic-nectar-native-replaced-card'
  await api('prepaid.topup.run',{authorization:replaced.authorization.id},409)
  card.method=originalMethod
  await api('prepaid.topup.run',{authorization:replaced.authorization.id},409);assert.equal(posts(),afterUnknown,'Card replacement permanently ends standing authorization')
  const authorizations=await api(`prepaid/topup-authorizations?subscription=${replaced.subscription}`)
  assert.equal(authorizations[0].status,'card_changed')
  assert.deepEqual((await api(`invoices/${claim.invoice_id}`)).calculation,invoiceOriginal)
  await onState({label:'refusals',rows,claim,lost,owner,finance})
  // A lost acknowledgement can settle on a later capture date. The original
  // purchase remains immutable while only the funded grant adopts that date.
  const delayed=rows[4];edge.losePayment()
  const tick=await h.raw(`/cdn-cgi/local/scheduled?time=${Date.parse(instant)}&cron=${encodeURIComponent('0 14 * * *')}`)
  assert.equal(tick.status,200,await tick.text())
  const waiting=(await api(`prepaid/topup-claims?subscription=${delayed.subscription}`))[0]
  assert.equal(waiting.status,'uncertain')
  const delayedInvoice=await api(`invoices/${waiting.invoice_id}`),delayedOriginal=delayedInvoice.calculation
  assert.equal(delayedOriginal.inputs.prepaidPurchase.terms.effectiveDate,'2026-11-03')
  const proofIntent=[...edge.intents.values()].find(row=>row.value.customer==='synthetic-nectar-native-customer-5').value
  const proofCharge=edge.charges.get(proofIntent.latest_charge).value
  proofIntent.status='processing';proofIntent.amount_received=0
  proofCharge.status='pending';proofCharge.paid=false;proofCharge.captured=false
  instant='2026-11-04T18:00:00Z';await h.advanceClock(instant)
  proofIntent.status='succeeded';proofIntent.amount_received=500000
  Object.assign(proofCharge,{status:'succeeded',paid:true,captured:true,created:Math.floor(Date.parse(instant)/1000)})
  const beforeRecovery=posts(),nextDay=await h.raw(`/cdn-cgi/local/scheduled?time=${Date.parse(instant)}&cron=${encodeURIComponent('0 14 * * *')}`)
  assert.equal(nextDay.status,200,await nextDay.text())
  assert.equal((await api(`prepaid/topup-claims?subscription=${delayed.subscription}`))[0].status,'collected','The next daily job gives the credit the customer paid for')
  const funded=await api('prepaid.topup.reconcile',{claim:waiting.id})
  assert.equal(funded.status,'collected');assert.equal(posts(),beforeRecovery)
  const delayedGrant=(await api(`prepaid/${delayed.subscription}`)).grants.find(grant=>grant.purchaseInvoice===waiting.invoice_id)
  assert.equal(delayedGrant.effectiveDate,'2026-11-04');assert.equal(delayedGrant.expiresDate,'2027-02-01')
  assert.deepEqual((await api(`invoices/${waiting.invoice_id}`)).calculation,delayedOriginal)
  await onState({label:'reconciled',row:delayed,claim:funded,owner,finance})
  await api('mfa.verify',{code:totp(factor.secret,Date.parse(instant))})
  const erasure=await api('erasure.request',{customer:first.customer})
  const link=h.mails.at(-1).text.match(/https?:\/\/[^\s"<]+\/erase\/[a-f0-9]{64}/)[0]
  assert.equal((await h.raw(new URL(link).pathname,{form:new URLSearchParams({confirm:'yes'})})).status,200)
  const erased=await api('erasure.approve',{request:erasure.id,confirm:true})
  for(const family of ['nc_prepaid_topup_authorizations','nc_prepaid_topup_claims'])assert.ok(erased.receipt.changed.some(change=>change.kind===family))
  await api('prepaid.topup.run',{authorization:first.authorization.id},404)
  assert.deepEqual(await api(`prepaid/topup-authorizations?subscription=${first.subscription}`),[])
  assert.deepEqual(await api(`prepaid/topup-claims?subscription=${first.subscription}`),[])
  assert.equal(posts(),beforeRecovery,'Erasure removes capability/source proof and cannot create another charge')
  console.log('CAT-010 signed portal acceptance, independent approval, one crossing, exact funded purchase, monthly cap, GET-only uncertainty, revocation, card replacement and erasure passed')
  return {rows,claim,lost}
}
