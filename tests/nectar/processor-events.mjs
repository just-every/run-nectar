import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { harness } from './harness.mjs'
import { processorEdge } from './processor-edge.mjs'
import { applyPolicy } from './policy-helper.mjs'
import { csvRows } from './financial-reports.mjs'
import { processorRecoveryEdge, processorRecoveryFlow } from './processor-recovery.mjs'
import { processorReturnFlow } from './processor-returns.mjs'
import { refundCreditFlow } from './refund-credits.mjs'
import { ownChargeFlow } from './own-charge.mjs'
import { returnedMoneyFlow } from './returned-money.mjs'
export const webhookSecret='synthetic-nectar-webhook'
export async function processorSetup(edge=processorRecoveryEdge(processorEdge()),{timezone='UTC',...options}={}) {
 const h=await harness({assets:true,localTime:'2026-10-22T12:00:00Z',stripeFetch:edge.fetch,stripeSecret:'synthetic-nectar-1',stripeWebhookSecret:webhookSecret,...options})
 await h.raw('/auth/bootstrap',{body:{token:h.vars.SETUP_TOKEN,displayName:'Nectar Owner'}})
 const owner=await h.signIn(h.vars.OWNER_EMAIL)
 await h.raw('/setup',{cookie:owner,form:new URLSearchParams({confirm:'yes'})})
 await h.api('business.configure',owner,{legal_name:'Cedar Finance',timezone,invoice_prefix:'PAY-',payment_terms_days:30})
 await applyPolicy(h,owner,'tax.declare',{tax_jurisdiction:'CA',tax_mode:'no_tax',tax_note:'Synthetic processor reconciliation'})
 await h.api('tax.review',owner,{revision:(await h.api('business',owner)).revision})
 return {h,owner,edge}
}
export async function deliverProcessorEvent(h,event,{signature=true,delta=0,status=200}={}) {
 const timestamp=Date.parse('2026-10-22T12:00:00Z')/1000+delta,body=JSON.stringify(event)
 const sig=createHmac('sha256',webhookSecret).update(`${timestamp}.${body}`).digest('hex')
 const response=await h.raw('/api/nectar/stripe/payment-events',{body:event,headers:{'stripe-signature':`t=${timestamp},v1=${signature?sig:'0'.repeat(64)}`}})
 const result=await response.json();assert.equal(response.status,status,JSON.stringify(result));return result
}
export async function processorEventFlow(h,owner,edge,{onState=async()=>{}}={}) {
 const api=(path,body,status)=>h.api(path,owner,body,status)
 const customer=(await api('customer.create',{external_id:'synthetic-nectar-pay004',name:'Cedar Finance',billing_email:'finance@cedar.example'})).id
 const manual=async(amount,tag,payer=customer)=>{
  const charge=(await api('charge.add',{customer:payer,amount,description:tag,taxable:false,effective_date:'2026-10-22'})).charge
  const invoice=(await api('invoice.manual',{customer:payer,charges:[charge],service_date:'2026-10-22'})).id
  await api('invoice.approve',{invoice,acknowledge:true});await api('invoice.finalise',{invoice,issue_date:'2026-10-22'});return invoice
 }
 const invoice=await manual('100','October platform service')
 await api('collection.customer.bind',{customer,account_ref:edge.account,stripe_customer_ref:edge.customerRef,confirm:true})
 const source=edge.seed(invoice)
 const paid=edge.event('synthetic-nectar-event-paid','payment_intent.succeeded',source.intent)
 const failed=edge.event('synthetic-nectar-event-failed','payment_intent.payment_failed',{...source.intent,status:'requires_payment_method',amount_received:0,last_payment_error:{code:'card_declined',decline_code:'insufficient_funds'}},edge.at-60)
 const refund={object:'refund',id:'synthetic-nectar-refund',charge:source.charge.id,payment_intent:source.intent.id,status:'succeeded',amount:2500,currency:'usd',created:edge.at+2,livemode:false,balance_transaction:'synthetic-nectar-txn-refund'}
 edge.objects.set(refund.id,refund);edge.transactions.set(refund.balance_transaction,{object:'balance_transaction',id:refund.balance_transaction,type:'refund',source:refund.id,amount:-2500,fee:0,net:-2500,currency:'usd',status:'available',created:edge.at+2,available_on:edge.at+2})
 const refunded=edge.event('synthetic-nectar-event-refund','refund.created',refund,edge.at+2)
 const deliver=(event,options)=>deliverProcessorEvent(h,event,options)
 await deliver(paid,{signature:false,status:401});await deliver(paid,{delta:-301,status:401})
 assert.equal((await api(`invoices/${invoice}`)).balanceCents,10000)
 // First arrival is the refund; current charge and immutable invoice metadata
 // independently establish the gross cash without trusting the stale envelope.
 await deliver(refunded)
 const payment=(await api('payments')).find(row=>row.customer_id===customer)
 assert.equal(payment.amount_cents,10000)
 assert.equal((await api(`invoices/${invoice}`)).balanceCents,0)
 const duplicate=await deliver(refunded);assert.equal(duplicate.replayed,true)
 const parallel=await Promise.all([deliver(paid),deliver(paid)]);assert.equal(parallel.filter(row=>!row.replayed).length,1)
 await deliver(failed);await deliver(failed)
 const state=await api(`processor-events?customer=${customer}`)
 assert.deepEqual(state.events.map(row=>row.event_type).sort(),['payment_intent.payment_failed','payment_intent.succeeded','refund.created'])
 assert.deepEqual(state.transactions.map(row=>[row.type,row.amount_cents,row.fee_cents,row.net_cents]).sort(),[['charge',10000,320,9680],['refund',-2500,0,-2500]])
 assert.equal((await api('payments')).filter(row=>row.customer_id===customer).length,1)
 const recovery=await api('recovery'),cohort=recovery.invoices.find(row=>row.invoice===invoice)
 assert.equal(cohort.firstFailedAt,(edge.at-60)*1000);assert.equal(cohort.failedAmountCents,10000);assert.equal(cohort.recoveredAmountCents,10000)
 assert.equal(cohort.recoveries.length,1);assert.equal(cohort.recoveries[0].payment,payment.id)
 assert.equal(cohort.recoveries[0].attempt,1,'Actual payment identity attributes the recovered cash to the recorded processor attempt')
 const oldest=edge.event('synthetic-nectar-event-oldest','payment_intent.payment_failed',{...source.intent,amount:4000,status:'requires_payment_method',amount_received:0,last_payment_error:{code:'processing_error'}},edge.at-120)
 await deliver(oldest);await deliver(oldest)
 const capped=await api('recovery'),earliest=capped.invoices.find(row=>row.invoice===invoice)
 assert.deepEqual([earliest.firstFailedAt,earliest.failedAmountCents,earliest.recoveredAmountCents,earliest.declineCode],[(edge.at-120)*1000,4000,4000,'processing_error'])
 assert.deepEqual([capped.totals.failedInvoices,capped.totals.recoveredInvoices,capped.totals.failedAmountCents,capped.totals.recoveredAmountCents,capped.totals.recoveryRate,capped.totals.amountRecoveryRate],[1,1,4000,4000,1,1])
 assert.deepEqual(capped.byDecline.map(row=>[row.key,row.recoveredInvoices,row.recoveredAmountCents,row.recoveryRate]),[['processing_error',1,4000,1]])
 assert.deepEqual(capped.byAttempt.map(row=>[row.key,row.recoveredInvoices,row.recoveredAmountCents,row.recoveryRate]),[['1',1,4000,1]])
 assert.deepEqual(capped.byDunningStep.map(row=>[row.key,row.recoveredInvoices,row.recoveredAmountCents,row.recoveryRate]),[['unrecorded',1,4000,1]])
 for(const [metric,total] of [['collections',10000],['settlements',9680],['refunds',-2500]]) {
  const report=await api(`reports/${metric}?period=2026-10&customer=${customer}`)
  assert.equal(report.totalCents,total);assert.equal(report.entries.length,1)
  const source=await api(report.entries[0].href.replace('/app/',''))
  assert.equal(source.totalCents,total);assert.equal(source.components.reduce((sum,row)=>sum+row.amountCents,0),total)
  assert.ok(source.processor||report.entries[0].processor)
  const csv=csvRows(await (await h.raw(`/app/exports/reports/${metric}.csv?period=2026-10&customer=${customer}`,{cookie:owner})).text())
  assert.equal(csv.find(row=>row.source==='TOTAL').amount,`${total<0?"'":''}${(total/100).toFixed(2)}`);assert.equal(csv.filter(row=>row.source!=='TOTAL').length,1)
 }
 const dispute={object:'dispute',id:'synthetic-nectar-dispute',charge:source.charge.id,status:'needs_response',amount:2000,currency:'usd',reason:'fraudulent',livemode:false,balance_transactions:[{id:'synthetic-nectar-txn-dispute'}]}
 edge.objects.set(dispute.id,dispute)
 edge.transactions.set('synthetic-nectar-txn-dispute',{object:'balance_transaction',id:'synthetic-nectar-txn-dispute',type:'adjustment',source:dispute.id,amount:-2000,fee:1500,net:-3500,currency:'usd',status:'available',created:edge.at+3,available_on:edge.at+3})
 const disputed=edge.event('synthetic-nectar-event-dispute','charge.dispute.created',dispute,edge.at+3)
 await deliver(disputed);await deliver(disputed)
 assert.equal((await api(`processor-events?customer=${customer}`)).objects.find(row=>row.object_ref===dispute.id).status,'needs_response')
 const bankInvoice=await manual('40','Bank debit service'),bank=edge.seed(bankInvoice,4000,'bank')
 Object.assign(bank.charge.payment_method_details,{type:'us_bank_account'})
 Object.assign(bank.transaction,{fee:10,net:3990})
 const bankPaid=edge.event('synthetic-nectar-event-bank-paid','charge.succeeded',bank.charge,edge.at+4)
 await deliver(bankPaid)
 assert.equal((await api(`invoices/${bankInvoice}`)).balanceCents,0)
 // An earlier attempt of the same payment that failed, announced late, takes nothing back.
 const attempt={...bank.charge,id:'synthetic-nectar-charge-bank-first-attempt',status:'failed',paid:false,captured:false,amount_captured:0,failure_code:'insufficient_funds',outcome:{network_decline_code:'R01'},balance_transaction:null}
 edge.objects.set(attempt.id,attempt)
 await deliver(edge.event('synthetic-nectar-event-bank-first-attempt','charge.failed',attempt,edge.at+4))
 const stillPaid=await api(`invoices/${bankInvoice}`)
 assert.deepEqual([stillPaid.balanceCents,stillPaid.processorReversals.length],[0,0],'A bill paid by a later attempt stays paid')
 Object.assign(bank.charge,{status:'failed',paid:false,failure_code:'insufficient_funds',outcome:{network_decline_code:'R01'},failure_balance_transaction:'synthetic-nectar-txn-return'})
 edge.transactions.set(bank.charge.failure_balance_transaction,{object:'balance_transaction',id:bank.charge.failure_balance_transaction,type:'payment_failure_refund',source:bank.charge.id,amount:-4000,fee:0,net:-4000,currency:'usd',status:'available',created:edge.at+5,available_on:edge.at+5})
 const bankReturn=edge.event('synthetic-nectar-event-bank-return','charge.failed',bank.charge,edge.at+5)
 await deliver(bankReturn);await deliver(bankReturn);await deliver(bankPaid)
 const returned=await api(`invoices/${bankInvoice}`)
 assert.deepEqual([returned.balanceCents,returned.paidCents,returned.processorReversals.length],[4000,0,1])
 edge.transactions.set('synthetic-nectar-prior-payout-debit',{object:'balance_transaction',id:'synthetic-nectar-prior-payout-debit',type:'payout',source:'synthetic-nectar-prior-payout',amount:-1000,fee:0,net:-1000,currency:'usd',status:'available',created:edge.at+5,available_on:edge.at+5})
 const payoutAmount=Array.from(edge.transactions.values()).reduce((sum,row)=>sum+row.net,0)
 assert.equal(payoutAmount,2670)
 const payout={object:'payout',id:'synthetic-nectar-payout',status:'paid',amount:payoutAmount,currency:'usd',automatic:true,livemode:false,balance_transaction:'synthetic-nectar-txn-payout'}
 edge.objects.set(payout.id,payout);edge.transactions.set(payout.balance_transaction,{object:'balance_transaction',id:payout.balance_transaction,type:'payout',source:payout.id,amount:-payoutAmount,fee:0,net:-payoutAmount,currency:'usd',status:'available',created:edge.at+6,available_on:edge.at+6})
 const payoutEvent=edge.event('synthetic-nectar-event-payout','payout.paid',payout,edge.at+6)
 await deliver(payoutEvent)
 const closePacket=()=>api('close-tieout?period=2026-10')
 const beforeReplay=await closePacket(), automatic=beforeReplay.sources.payouts.find(row=>row.payoutRef===payout.id)
 assert.equal(automatic.status,'tied_out')
 assert.deepEqual(automatic.reviewReasons,[])
 assert.equal(automatic.netDepositCents,2670)
 assert.deepEqual(automatic.itemization,{grossCents:14000,feeCents:1830,refundCents:2500,otherCents:-7000,computedNetCents:2670,differenceCents:0})
 assert.equal((await deliver(payoutEvent)).replayed,true)
 const replayed=await closePacket()
 assert.deepEqual(replayed.sources.payouts,beforeReplay.sources.payouts)
 assert.equal(replayed.basis,beforeReplay.basis)
 const manualPayout={...payout,id:'synthetic-nectar-manual-payout',amount:1234,automatic:false,balance_transaction:'synthetic-nectar-txn-manual-payout'}
 edge.objects.set(manualPayout.id,manualPayout)
 const firstOfMonth=Date.parse('2026-10-01T00:00:00Z')/1000
 edge.transactions.set(manualPayout.balance_transaction,{...edge.transactions.get(payout.balance_transaction),id:manualPayout.balance_transaction,source:manualPayout.id,amount:-1234,fee:23,net:-1257,created:firstOfMonth,available_on:firstOfMonth})
 await deliver(edge.event('synthetic-nectar-event-manual-payout','payout.paid',manualPayout,edge.at+6))
 const recorded=await closePacket(), unitemized=recorded.sources.payouts.find(row=>row.payoutRef===manualPayout.id)
 assert.equal(recorded.sources.payouts.length,2)
 assert.notEqual(recorded.basis,beforeReplay.basis)
 assert.equal(unitemized.status,'needs_review')
 assert.match(unitemized.reviewReasons[0],/manual payout/)
 assert.equal(unitemized.date,'2026-10-01')
 assert.equal(unitemized.netDepositCents,1234)
 assert.equal(unitemized.debit.feeCents,23)
 assert.equal(unitemized.itemization,null)
 assert.deepEqual(unitemized.transactions,[])
 assert.deepEqual((await api('close-tieout?period=2026-09')).sources.payouts,[])
 assert.deepEqual((await api('close-tieout?period=2026-11')).sources.payouts,[])
 const sourcePage=await h.page('/app/processor-events',owner)
 for(const evidence of [automatic,automatic.debit,...automatic.transactions,unitemized,unitemized.debit]) {
  assert.ok(sourcePage.includes(`id="${new URL(evidence.href,h.origin).hash.slice(1)}"`),`Payout evidence has an exact source anchor for ${evidence.href}`)
 }
 const priorDebit=edge.transactions.get('synthetic-nectar-prior-payout-debit')
 const priorPayout={...manualPayout,id:priorDebit.source,amount:1000,balance_transaction:priorDebit.id}
 edge.objects.set(priorPayout.id,priorPayout)
 await deliver(edge.event('synthetic-nectar-event-prior-payout','payout.paid',priorPayout))
 const afterPrior=await closePacket()
 assert.equal(afterPrior.sources.payouts.find(row=>row.payoutRef===priorPayout.id).debit?.transactionRef,priorDebit.id)
 assert.deepEqual(afterPrior.sources.payouts.find(row=>row.payoutRef===payout.id),automatic)
 const reconciliation=await api('processor-events'),members=reconciliation.transactions.filter(row=>row.payout_ref===payout.id&&row.transaction_ref!==payout.balance_transaction)
 assert.deepEqual(members.map(row=>row.transaction_ref).sort(),[source.transaction.id,refund.balance_transaction,'synthetic-nectar-txn-dispute',bank.transaction.id,bank.charge.failure_balance_transaction,'synthetic-nectar-prior-payout-debit'].sort())
 assert.equal(members.reduce((sum,row)=>sum+row.net_cents,0),payout.amount)
 assert.equal(reconciliation.transactions.find(row=>row.transaction_ref===payout.balance_transaction).amount_cents,-2670)
 await api('report.schedule',{enabled:true,day:1})
 await h.advanceClock('2026-11-01T12:00:00Z')
 const tick=await h.raw(`/cdn-cgi/local/scheduled?time=${Date.parse('2026-11-01T12:00:00Z')}&cron=${encodeURIComponent('0 14 * * *')}`)
 assert.equal(tick.status,200,await tick.text())
 const frozen=(await api('report-schedule')).deliveries
 assert.equal(frozen.length,1)
 const snapshot=await api(`report-deliveries/${frozen[0].id}`)
 assert.deepEqual(snapshot.reports.filter(row=>['collections','settlements','refunds'].includes(row.metric)).map(row=>[row.metric,row.totalCents]),[['collections',14000],['settlements',13670],['refunds',-2500]])
 const frozenSettlements=snapshot.sourceEvidence.filter(row=>row.metric==='settlements')
 assert.equal(frozenSettlements.length,2);assert.equal(frozenSettlements.reduce((sum,row)=>sum+row.detail.totalCents,0),13670)
 await h.advanceClock('2026-10-22T12:00:00Z')
 await onState({label:'reconciled',customer,invoice,bankInvoice,delivery:frozen[0].id})
 manualPayout.status='failed'
 await deliver(edge.event('synthetic-nectar-event-manual-payout-failed','payout.failed',manualPayout,edge.at+7))
 // An earlier state saved after the final one replaces nothing: the payout stays failed, a decided dispute stays decided.
 for(const [object,type,final,earlier] of [[manualPayout,'payout.updated','failed','paid'],[dispute,'charge.dispute.updated','won','needs_response']]) {
  object.status=final;await deliver(edge.event(`${object.id}-final`,type,object,edge.at+8))
  object.status=earlier;await deliver(edge.event(`${object.id}-overtaken`,type,object,edge.at+8))
  object.status=final
  assert.equal((await api('processor-events')).objects.find(row=>row.object_ref===object.id).status,final)
 }
 const failedPayout=(await closePacket()).sources.payouts.find(row=>row.payoutRef===manualPayout.id)
 assert.equal(failedPayout.status,'needs_review')
 assert.equal(failedPayout.payoutCents,1234)
 assert.equal(failedPayout.netDepositCents,null)
 assert.ok(failedPayout.reviewReasons.some(reason=>reason.includes('failed')))
 // Failure notifications honour existing per-member choices and action authority.
 const people={}
 for(const [name,role,subscribed] of [['finance','finance',true],['quiet','finance',false],['accountant','accountant',true],['developer','developer',true]]) {
  const email=`synthetic-nectar-${name}@example.test`
  await api('access.give',{email,name,role});const who=await h.signIn(email,{requested:true});people[name]={email,who}
  await h.api('notification.preferences',who,Object.fromEntries(['mentions','payment_mismatch','billrun_exceptions','proposals','webhook_failure'].map(key=>[key,key==='webhook_failure'&&subscribed])))
 }
 const another=await manual('80','Second service'),second=edge.seed(another,8000,'2'),bad=edge.event('synthetic-nectar-event-unavailable','charge.succeeded',second.charge)
 edge.setFailure(true);const mailAt=h.mails.length
 await deliver(bad,{status:502});await deliver(bad,{status:502})
 const messages=h.mails.slice(mailAt)
 assert.equal(messages.length,1);assert.deepEqual(messages.flatMap(mail=>[mail.to].flat()),[people.finance.email])
 const notice=(await h.api('notifications',people.finance.who)).deliveries.find(row=>row.event==='webhook_failure')
 assert.equal(notice.status,'accepted');assert.ok(notice.provider_ref);assert.equal(new URL(notice.href,h.origin).hash,`#${notice.subject}`)
 const linked=await h.page(notice.href,people.finance.who);assert.ok(linked.includes(`id="${notice.subject}"`));assert.equal((await h.raw(notice.href)).status,303)
 const out=await h.api('processor.event.consume',people.accountant.who,{account_ref:edge.account,event_ref:bad.id},403);assert.equal(out.error,'forbidden')
 assert.deepEqual((await h.api('close-tieout?period=2026-10',people.accountant.who)).sources.payouts,(await closePacket()).sources.payouts)
 await h.api('close-tieout?period=2026-10',null,undefined,401)
 const agent={bearer:(await api('credential.issue',{name:'Synthetic observer',scopes:['prepare']})).key}
 await h.api('processor.event.consume',agent,{account_ref:edge.account,event_ref:bad.id},403)
 edge.setFailure(false);await h.api('processor.event.consume',people.finance.who,{account_ref:edge.account,event_ref:bad.id})
 assert.equal((await api(`invoices/${another}`)).balanceCents,0)
 assert.equal((await h.api('notifications',people.finance.who)).deliveries.length,1)
 await onState({label:'failure-resolved',customer,invoice:another})
 const personal=(await api(`customers/${customer}`)).billing_email
 const beforeErasure=h.mails.length,request=await api('erasure.request',{customer})
 const verification=h.mails.slice(beforeErasure).find(mail=>[mail.to].flat().includes(personal))
 assert.ok(verification)
 const path=new URL(`${verification.text??''} ${verification.html??''}`.match(/https?:\/\/[^\s"<]+\/erase\/[a-f0-9]{64}/)[0]).pathname
 assert.equal((await h.raw(path,{form:new URLSearchParams({confirm:'yes'})})).status,200)
 const erased=await api('erasure.approve',{request:request.id,confirm:true})
 assert.ok(erased.receipt.retained.until)
 const hidden=await api(`processor-events?customer=${customer}`)
 assert.deepEqual([hidden.events.length,hidden.transactions.length,hidden.objects.length,hidden.reversals.length],[0,0,0,0])
 assert.equal((await api('customers?search='+encodeURIComponent(refund.id))).length,0)
 const withdrawn=(await closePacket()).sources.payouts.find(row=>row.payoutRef===payout.id)
 assert.equal(withdrawn.status,'needs_review')
 assert.equal(withdrawn.itemization,null)
 assert.equal(JSON.stringify(withdrawn).includes(refund.balance_transaction),false,'The packet withdraws erased transaction citations')
 const retained=await api(`reports/settlements?period=2026-10&customer=${customer}`)
 assert.equal(retained.totalCents,21350)
 assert.deepEqual([...new Set(retained.entries.map(row=>row.customerName))],['Erased customer'])
 const refused=await api('processor.event.consume',{account_ref:edge.account,event_ref:bad.id})
 assert.equal(refused.replayed,true)
 assert.equal((await api(`processor-events?customer=${customer}`)).events.length,0)
 await onState({label:'erased',customer,invoice})
 const recovering=await processorRecoveryFlow(h,owner,edge,{deliver,finance:people.finance.who})
 await ownChargeFlow(h,owner,edge,{deliver,customer:recovering.customer})
 await payoutArrivalFlow(api,edge,deliver,manual)
 await processorReturnFlow(h,owner,edge)
 return {customer,invoice,source,deliver,manual,people}
}
async function payoutArrivalFlow(api,edge,deliver,manual) {
 const customer=(await api('customer.create',{external_id:'synthetic-nectar-payout-order',name:'Payout attribution',billing_email:'payout@example.test'})).id
 const remote='synthetic-nectar-payout-customer'
 edge.objects.set(remote,{object:'customer',id:remote,livemode:false,invoice_settings:{default_payment_method:null}})
 await api('collection.customer.bind',{customer,account_ref:edge.account,stripe_customer_ref:remote,confirm:true})
 const firstInvoice=await manual('73','Payout before capture observation',customer),secondInvoice=await manual('120','Capture before payout observation',customer)
 const seed=(invoice,amount,suffix,fee)=>{
  const value=edge.seed(invoice,amount,suffix)
  value.charge.customer=remote;value.intent.customer=remote
  Object.assign(value.transaction,{fee,net:amount-fee})
  return value
 }
 const first=seed(firstInvoice,7300,'payout-first',219),second=seed(secondInvoice,12000,'charge-first',410),unknown=seed(null,2300,'unrelated-charge',84)
 unknown.intent.metadata={}
 second.charge.metadata={nectar_native_invoice:secondInvoice};second.intent.metadata={}
 await deliver(edge.event('synthetic-nectar-charge-first-observed','charge.succeeded',second.charge))
 // Once native cash exists, its allocation remains sufficient even if provider metadata is absent.
 second.charge.metadata={}
 const transaction=(id,type,source,amount,fee)=>({object:'balance_transaction',id,type,source,amount,fee,net:amount-fee,currency:'usd',status:'available',created:edge.at+7,available_on:edge.at+8})
 const refund=(suffix,amount)=>{
  const value={object:'refund',id:`synthetic-nectar-order-refund-${suffix}`,charge:first.charge.id,payment_intent:first.intent.id,status:'succeeded',amount,currency:'usd',created:edge.at+7,livemode:false,balance_transaction:`synthetic-nectar-order-refund-transaction-${suffix}`}
  edge.objects.set(value.id,value);edge.transactions.set(value.balance_transaction,transaction(value.balance_transaction,'refund',value.id,-amount,0));return value
 }
 const refundFirst=refund('first',1100),refundSecond=refund('second',700)
 const dispute={object:'dispute',id:'synthetic-nectar-order-dispute',charge:first.charge.id,status:'needs_response',amount:1700,currency:'usd',reason:'fraudulent',livemode:false,balance_transactions:['synthetic-nectar-order-dispute-transaction']}
 edge.objects.set(dispute.id,dispute);edge.transactions.set(dispute.balance_transactions[0],transaction(dispute.balance_transactions[0],'adjustment',dispute.id,-1700,900))
 const unrelated=transaction('synthetic-nectar-unrelated-adjustment','adjustment',null,447,11)
 edge.transactions.set(unrelated.id,unrelated)
 const payout=(suffix,amount,members)=>{
  const value={object:'payout',id:`synthetic-nectar-order-payout-${suffix}`,status:'paid',amount,currency:'usd',automatic:true,livemode:false,balance_transaction:`synthetic-nectar-order-payout-debit-${suffix}`}
  edge.objects.set(value.id,value);edge.transactions.set(value.balance_transaction,transaction(value.balance_transaction,'payout',value.id,-amount,0))
  edge.payoutMembers.set(value.id,[...members,value.balance_transaction]);return value
 }
 const firstPayout=payout('first',6033,[first.transaction.id,refundFirst.balance_transaction,dispute.balance_transactions[0],unknown.transaction.id,unrelated.id])
 const secondPayout=payout('second',10890,[second.transaction.id,refundSecond.balance_transaction])
 const earlier=payout('earlier',1000,[])
 earlier.automatic=false
 const later=payout('later',300,[earlier.balance_transaction,'synthetic-nectar-payout-adjustment'])
 const adjustment=transaction('synthetic-nectar-payout-adjustment','adjustment',null,1300,0)
 edge.transactions.set(adjustment.id,adjustment)
 for(const value of [earlier,later])await deliver(edge.event(`${value.id}-observed`,'payout.paid',value))
 const packet=(await api('close-tieout?period=2026-10')).sources.payouts
 assert.equal(packet.find(row=>row.payoutRef===earlier.id).debit?.transactionRef,earlier.balance_transaction)
 const laterPacket=packet.find(row=>row.payoutRef===later.id)
 assert.equal(laterPacket.status,'tied_out')
 assert.equal(laterPacket.itemization.computedNetCents,300)
 assert.ok(laterPacket.transactions.some(row=>row.transactionRef===earlier.balance_transaction))
 const invoicesBefore=(await api(`invoices?customer=${customer}`)).data.map(row=>row.id).sort()
 for(const value of [secondPayout,firstPayout])await deliver(edge.event(`${value.id}-observed`,'payout.paid',value))
 let observed=await api(`processor-events?customer=${customer}`)
 for(const id of [first.transaction.id,refundFirst.balance_transaction,refundSecond.balance_transaction,dispute.balance_transactions[0]]) {
  const row=observed.transactions.find(row=>row.transaction_ref===id)
  assert.equal(row.invoice_id,firstInvoice);assert.equal(row.payment_id,null)
 }
 assert.equal(observed.transactions.find(row=>row.transaction_ref===second.transaction.id).invoice_id,secondInvoice)
 assert.ok(observed.transactions.find(row=>row.transaction_ref===second.transaction.id).payment_id)
 assert.equal((await api(`invoices/${firstInvoice}`)).balanceCents,7300,'Payout attribution does not fabricate a payment')
 for(const [kind,value] of [['charge.succeeded',first.charge],['refund.created',refundFirst],['charge.dispute.created',dispute],['refund.created',refundSecond]]) {
  const event=edge.event(`${value.id}-late-observed`,kind,value);await deliver(event);await deliver(event)
 }
 // Distinct subsequent payout updates may revisit both sets after the charge enriched its own transaction.
 for(const value of [firstPayout,secondPayout])await deliver(edge.event(`${value.id}-updated`,'payout.updated',value))
 observed=await api('processor-events')
 for(const [value,expected] of [[firstPayout,[[first.transaction.id,7300,219,7081,firstInvoice],[refundFirst.balance_transaction,-1100,0,-1100,firstInvoice],[dispute.balance_transactions[0],-1700,900,-2600,firstInvoice],[unknown.transaction.id,2300,84,2216,null],[unrelated.id,447,11,436,null]]],[secondPayout,[[second.transaction.id,12000,410,11590,secondInvoice],[refundSecond.balance_transaction,-700,0,-700,firstInvoice]]]]) {
  const members=observed.transactions.filter(row=>row.payout_ref===value.id&&row.transaction_ref!==value.balance_transaction)
  assert.deepEqual(members.map(row=>[row.transaction_ref,row.amount_cents,row.fee_cents,row.net_cents,row.invoice_id]).sort(),expected.sort())
  assert.equal(members.reduce((sum,row)=>sum+row.net_cents,0),value.amount)
  for(const row of members)if(row.invoice_id){assert.equal(row.customer_id,customer);assert.ok(row.payment_id)}else assert.deepEqual([row.customer_id,row.payment_id],[null,null])
 }
 assert.deepEqual((await api(`invoices?customer=${customer}`)).data.map(row=>row.id).sort(),invoicesBefore)
 assert.equal(observed.transactions.find(row=>row.transaction_ref===unrelated.id).source_ref,'')
 assert.deepEqual((await api('payments')).filter(row=>row.customer_id===customer).map(row=>row.amount_cents).sort((a,b)=>a-b),[7300,12000])
}
async function payoutAccountScopeFlow() {
 const stripeSecondarySecret='synthetic-nectar-2'
 const primary=processorEdge(),secondary=processorEdge({account:'synthetic-nectar-account-secondary',secret:stripeSecondarySecret})
 const {h,owner}=await processorSetup(primary,{timezone:'America/Los_Angeles',stripeSecondarySecret,
  stripeFetch:request=>request.headers.get('authorization')===`Bearer ${stripeSecondarySecret}`?secondary.fetch(request):primary.fetch(request)})
 try {
  // References intentionally collide. Only the account identifies each payout and its transactions.
  for(const [edge,instant,amount,fee] of [
   [primary,'2026-11-01T00:15:00Z',1100,20],
   [secondary,'2026-11-01T07:00:00Z',2200,40],
  ]) {
   const created=Date.parse(instant)/1000
   const payout={object:'payout',id:'synthetic-shared-payout',status:'paid',amount,currency:'usd',automatic:true,livemode:false,balance_transaction:'synthetic-shared-debit'}
   const member={object:'balance_transaction',id:'synthetic-shared-member',type:'charge',source:null,amount:amount+fee,fee,net:amount,currency:'usd',status:'available',created,available_on:created}
   edge.objects.set(payout.id,payout)
   edge.transactions.set(member.id,member)
   edge.transactions.set(payout.balance_transaction,{...member,id:payout.balance_transaction,type:'payout',source:payout.id,amount:-amount,fee:0,net:-amount})
   edge.payoutMembers.set(payout.id,[member.id,payout.balance_transaction])
   const event=edge.event('synthetic-shared-payout-event','payout.paid',payout)
   event.account=edge.account
   await deliverProcessorEvent(h,event)
  }
  for(const [period,edge,date,amount,fee] of [
   ['2026-10',primary,'2026-10-31',1100,20],
   ['2026-11',secondary,'2026-11-01',2200,40],
  ]) {
   const {sources:{payouts}}=await h.api(`close-tieout?period=${period}`,owner)
   assert.equal(payouts.length,1)
   const [payout]=payouts
   assert.deepEqual([payout.accountRef,payout.date,payout.netDepositCents,payout.status],[edge.account,date,amount,'tied_out'])
   assert.equal(payout.itemization.feeCents,fee)
   assert.equal(payout.transactions.length,1)
   assert.ok(payout.href.endsWith(`#payout-${edge.account}/synthetic-shared-payout`))
  }
 }finally{await h.close()}
}
if(process.argv[1]===new URL(import.meta.url).pathname){
 if(process.argv[2]!=='--payout-account-scope'){
  const {h,owner,edge}=await processorSetup()
  try{await processorEventFlow(h,owner,edge);console.log('Processor events: signed intake, out-of-order refund and recovery, exactly-once cash, fees, reports, CSV and authorized failure alerts passed')}finally{await h.close()}
 }
 await payoutAccountScopeFlow()
 console.log('Processor payouts: same-reference accounts remain distinct across the billing timezone month boundary')
 const back=await processorSetup(processorEdge())
 try{await returnedMoneyFlow(back.h,back.owner,back.edge,deliverProcessorEvent);console.log('Returned money: a lost dispute or a Stripe refund waits for one decision, charges nobody and ends no access by itself')}finally{await back.h.close()}
 const {h,owner,edge}=await processorSetup(processorEdge())
 try{await refundCreditFlow(h,owner,edge,deliverProcessorEvent);console.log('Processor refunds: credited once by a person, tax apart, unconfirmed and closed months unchanged')}finally{await h.close()}
}
