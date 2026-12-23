import type { Bindings } from '../auth.server'
import { createD1DevelopmentOutbox } from '../modules/mail/src/development/index.mjs'
import { actorLabel, requireOwner, type Actor } from './actor'
import { requireBillingEntity } from './billing-entities'
import { requireBusiness } from './business'
import { today, zonedStart } from './dates'
import { clockInstant } from './clock'
import { all, canonical, commit, fingerprint, guard, insist, NectarError, newId, one, stmt, type Row } from './core'
import { cadenceSourceGuard, cadenceSourceSequence } from './cadence-policy'
import { collectibleInvoice } from './cadence-holds'
import { setupOwner, setupOwnerFence } from './hosted-setup-basis'
import { customerText, languageInput } from './locale'
import { preparePolicyChange } from './policy-changes'
import { INVOICE_MAILBOX, invoiceDeliveryTransportAvailable, mailOnHold } from './invoice-delivery'
import { customerMail, mailRetryAt, type CustomerMail } from './mail-kinds'
import { STEP_UP_MS } from './mfa'
import type { Input } from './input'
import { esc } from './ui/html'

const kinds=['invoice_issued','trial_ending','upcoming_renewal','payment_receipt','payment_failed','payment_method_required','authentication_required']
const templateFacts=(kind:string)=>kind==='trial_ending'?['merchant','date']:['invoice','merchant','amount','date']
const knownPlaceholders=(text:string,facts:string[])=>!/[{}]/.test(text.replace(new RegExp(`\\{(${facts.join('|')})\\}`,'g'),''))
const expand=(text:string,values:Record<string,string>)=>text.replace(/\{(\w+)\}/g,(_,key:string)=>values[key])
const trialEvent=(subscription:string,date:string)=>`${subscription}:${date}`
const trialColumns="n.*, 'trial_ending' AS kind, NULL AS invoice_id, NULL AS amount_cents"

export const runningTrialForNotice=(sub:Row,day:string)=>sub.billing_mode==='live' && sub.start_date<=day &&
 !!sub.trial_end && sub.trial_end>day && !sub.trial_outcome && (!sub.end_date || sub.end_date>sub.trial_end)

async function noticeSetting(env:Bindings,kind:string) {
 return (await one(env,'SELECT * FROM nc_billing_notice_settings WHERE kind=?',kind))!
}

export async function billingNotices(env:Bindings,actor:Actor) {
 requireOwner(actor)
 const [settings,invoices,trials]=await Promise.all([
  all(env,'SELECT * FROM nc_billing_notice_settings ORDER BY kind'),
  all(env,`SELECT n.id,n.kind,n.invoice_id,n.customer_id,n.event_key,n.recipient,n.language,n.amount_cents,n.basis_hash,n.status,n.prepared_at,n.expires_at,n.claimed_at,n.finished_at,n.provider_ref,n.mail_provider,n.delivered_at,n.bounced_at,n.opened_at,n.next_attempt_at,COALESCE(json_extract(n.invoice_message_json,'$.subject'),a.subject) AS subject,COALESCE(json_extract(n.invoice_message_json,'$.body'),a.body) AS body FROM nc_billing_notices n JOIN nc_customers c ON c.id=n.customer_id LEFT JOIN nc_billing_notice_authority a ON a.id=n.id
   WHERE c.status='active' AND c.erased_at IS NULL AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN(n.id,n.customer_id,n.invoice_id))`),
  all(env,`SELECT ${trialColumns},a.subject,a.body FROM nc_trial_ending_notices n JOIN nc_customers c ON c.id=n.customer_id LEFT JOIN nc_trial_ending_notice_authority a ON a.id=n.id
   WHERE c.status='active' AND c.erased_at IS NULL AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN(n.id,n.customer_id,n.subscription_id))`),
 ])
 return {settings,deliveries:[...invoices,...trials].sort((a,b)=>a.prepared_at-b.prepared_at||a.id.localeCompare(b.id))}
}

export async function configureBillingNotice(env:Bindings,actor:Actor,input:Input) {
 await setupOwner(env,actor)
 input.only(['kind','sender','revision','language','subject','body','archive_email','confirm','returnTo'])
 insist(input.flag('confirm'),'notice_confirmation_required')
 const kind=input.text('kind'),sender=input.text('sender')
 insist(kinds.includes(kind),'invalid_notice_kind')
 insist(['off','nectar','processor'].includes(sender),'invalid_notice_sender')
 const archive=input.text('archive_email',{optional:true}).toLowerCase()
 insist(!archive||kind==='invoice_issued'&&INVOICE_MAILBOX.test(archive),'invalid_invoice_archive_email')
 if(kind==='invoice_issued'){
  languageInput(input.text('language',{optional:true}))
  insist(sender!=='processor'&&!input.has('subject')&&!input.has('body'),'invalid_invoice_delivery_settings')
  insist(sender==='off'||invoiceDeliveryTransportAvailable(env),'invoice_delivery_transport_unavailable',409)
  return preparePolicyChange(env,actor,'invoice_delivery',{sender,archiveEmail:archive},setupOwnerFence(env,actor),input.integer('revision',{max:Number.MAX_SAFE_INTEGER})!)
 }
 const subject=input.text('subject',{max:200,optional:true}),body=input.text('body',{max:6000,optional:true})
 const senderOnly=kind==='trial_ending'&&!input.has('language')&&!subject&&!body
 const language=senderOnly?null:languageInput(input.text('language'))
 const facts=templateFacts(kind)
 insist((!subject&&!body)||(subject&&body),'notice_template_pair_required')
 insist(!/[\r\n]/.test(subject),'invalid_notice_subject')
 insist([subject,body].every(text=>knownPlaceholders(text,facts)),'invalid_notice_placeholder')
 if(body)insist(facts.every(key=>body.includes(`{${key}}`)),'notice_facts_required')
 const row=await noticeSetting(env,kind)
 const revision=input.integer('revision',{max:Number.MAX_SAFE_INTEGER})
 insist(revision===row.revision,'notice_settings_changed',409)
 if(senderOnly && sender===row.sender)return {kind,sender,revision}
 const templates=JSON.parse(row.templates_json)
 if(language) {
  if(body)templates[language]={subject,body};else delete templates[language]
 }
 await commit(env,[...setupOwnerFence(env,actor),
  guard(env,'notice_settings_changed','EXISTS(SELECT 1 FROM nc_billing_notice_settings WHERE kind=? AND revision=?)',kind,revision),
  stmt(env,'UPDATE nc_billing_notice_settings SET sender=?,templates_json=?,revision=revision+1 WHERE kind=?',sender,JSON.stringify(templates),kind)],
  {actor:actorLabel(actor),action:'billing.notice.configure',subject:kind,detail:{sender,language,subject,body,revision:Number(revision)+1}})
 return {kind,sender,revision:Number(revision)+1}
}

async function trialSource(env:Bindings,subscription:string) {
 const business=await requireBusiness(env),sub=await one(env,'SELECT * FROM nc_subscriptions WHERE id=?',subscription)
 insist(sub&&runningTrialForNotice(sub,today(business.timezone,clockInstant(env))),'trial_not_running',409)
 return {subscription,key:trialEvent(subscription,sub.trial_end),customerId:sub.customer_id,date:sub.trial_end as string,
  amount:null,currency:business.currency,merchant:business.legal_name,sourceEvent:{revision:sub.revision,timezone:business.timezone}}
}

async function invoiceSource(env:Bindings,kind:string,invoice:Awaited<ReturnType<typeof collectibleInvoice>>,eventKey?:string) {
 const invoiceId=invoice.id
 let key='',date='',amount=0,sourceEvent:unknown=null
 if(kind==='payment_receipt') {
  const payment=await one(env,`SELECT a.id,a.amount_cents,p.received_on FROM nc_allocations a JOIN nc_payments p ON p.id=a.payment_id
   WHERE a.invoice_id=? AND (? IS NULL OR a.id=?) ORDER BY a.allocated_at DESC,a.id DESC LIMIT 1`,invoiceId,eventKey??null,eventKey??null)
  insist(payment&&payment.amount_cents>0,'notice_payment_required',409)
  key=payment.id;date=payment.received_on;amount=payment.amount_cents;sourceEvent=payment
 } else {
  const failure=await one(env,`SELECT * FROM nc_retry_attempts WHERE invoice_id=? AND outcome='failed' ORDER BY attempt DESC LIMIT 1`,invoiceId)
  insist(failure&&!invoice.hold&&!invoice.disputes.length,'notice_failure_unavailable',409)
  // One failure notice per invoice: a new attempt never bypasses an uncertain send.
  key=invoiceId;date=today(invoice.business.timezone,failure.attempted_at);amount=invoice.collectibleCents;sourceEvent=failure
 }
 return {invoice:invoiceId,customerId:invoice.customer_id,number:invoice.number,key,date,amount,currency:invoice.currency,merchant:invoice.business.legal_name,holdBasis:invoice.basis,sourceEvent}
}

async function basis(env:Bindings,kind:string,id:string,eventKey?:string) {
 insist(['trial_ending','payment_receipt','payment_failed'].includes(kind),'notice_door_not_implemented',409)
 const trial=kind==='trial_ending'?await trialSource(env,id):null
 const invoice=trial?null:await collectibleInvoice(env,id)
 const customer=await one(env,'SELECT * FROM nc_customers WHERE id=?',trial?trial.customerId:invoice!.customer_id)
 insist(customer?.status==='active'&&!customer.erased_at&&!await one(env,'SELECT 1 FROM nc_erased_records WHERE record_id IN(?,?)',id,customer.id),'notice_source_unavailable',409)
 const settings=await noticeSetting(env,kind)
 insist(settings.sender==='nectar','notice_sender_disabled',409)
 const event=trial??await invoiceSource(env,kind,invoice!,eventKey)
 insist(!eventKey||eventKey===event.key,'notice_event_changed',409)
 insist(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.billing_email),'notice_recipient_required',409)
 const entity=trial&&customer.billing_entity_id?await requireBillingEntity(env,customer.billing_entity_id):null
 const L=customerText(customer.language,event.currency)
 const values:Record<string,string>={merchant:entity?.legal_name??event.merchant,date:L.day(event.date)}
 if('invoice' in event)Object.assign(values,{invoice:event.number,amount:L.money(event.amount)})
 const savedTemplate=JSON.parse(settings.templates_json)[L.tag]
 // Reserved trial settings used to accept invoice placeholders. Keep that
 // stored configuration intact and use the locale defaults until it is updated.
 const template=savedTemplate&&(!trial||[savedTemplate.subject,savedTemplate.body].every(text=>knownPlaceholders(text,templateFacts(kind))))?savedTemplate:null
 const subject=template?expand(template.subject,values):L.t(`billing_notice.${kind}.subject`,values)
 const body=template?expand(template.body,values):L.t(`billing_notice.${kind}.body`,values)
 const source={kind,...('invoice' in event?{invoice:event.invoice,holdBasis:event.holdBasis}:{subscription:event.subscription}),
  key:event.key,customer:customer.id,revision:customer.revision,recipient:customer.billing_email,language:L.tag,
  sourceEvent:trial?{...trial.sourceEvent,entity:entity&&{id:entity.id,revision:entity.revision}}:event.sourceEvent,
  amount:event.amount,date:event.date,settingsRevision:settings.revision,subject,body,from:env.MAIL_FROM??'',provider:env.MAIL_PROVIDER??'',
  mailBinding:await fingerprint([env.MAIL_PROVIDER??'',env.MAIL_FROM??'',env.MAIL_API_KEY??'',
   ...(kind==='trial_ending'?[env.MAIL_RELAY_URL??'',env.MAIL_ACCOUNT_ID??'',env.RER_DEMO??'',env.AUTH_LOCAL??'']:[])])}
 const endsAt='subscription' in event?zonedStart(event.date,event.sourceEvent.timezone):Infinity
 const ownWords=subject!==L.t(`billing_notice.${kind}.subject`,values)||body!==L.t(`billing_notice.${kind}.body`,values)
 return {source,basis:canonical(source),endsAt,mailName:(ownWords?'own_words':kind) as CustomerMail}
}

export async function trialNoticeView(env:Bindings,actor:Actor,subscription:Row) {
 requireOwner(actor)
 const kind='trial_ending',setting=await noticeSetting(env,kind)
 if(setting.sender!=='nectar')return {setting}
 const row=await one(env,`SELECT n.*,a.owner_session_id,a.basis_json,a.subject,a.body
   FROM nc_trial_ending_notices n LEFT JOIN nc_trial_ending_notice_authority a ON a.id=n.id WHERE n.event_key=?`,
  trialEvent(subscription.id,subscription.trial_end))
 if(row && row.status!=='prepared')return {setting,status:row.status as string}
 try {
  const current=await basis(env,kind,subscription.id)
  if(!row)return {setting,canPreview:true}
  if(row.expires_at>clockInstant(env) && row.owner_session_id===actor.sessionId && row.basis_json===current.basis)return {setting,preview:row}
  return {setting,error:'notice_preview_unavailable'}
 } catch(error) {
  if(error instanceof NectarError)return {setting,error:error.code}
  throw error
 }
}

export async function prepareBillingNotice(env:Bindings,actor:Actor,input:Input) {
 const factor=await setupOwner(env,actor)
 const seq=await cadenceSourceSequence(env),kind=input.text('kind'),trial=kind==='trial_ending'
 input.only(trial?['kind','subscription','confirm','returnTo']:['kind','invoice','event','confirm','returnTo'])
 insist(input.flag('confirm'),'notice_confirmation_required')
 const idField=trial?'subscription':'invoice',sourceId=input.text(idField,{max:100})
 const current=await basis(env,kind,sourceId,input.text('event',{max:100,optional:true})||undefined)
 const s=current.source,id=newId(),at=clockInstant(env),expires=Math.min(at+STEP_UP_MS,factor.verifiedAt+STEP_UP_MS,current.endsAt),hash=await fingerprint(current.basis)
 const statements=[...setupOwnerFence(env,actor),cadenceSourceGuard(env,seq)]
 if(trial) {
  insist(expires>at,'notice_preparation_expired',409)
  insist(!await one(env,'SELECT 1 FROM nc_trial_ending_notices WHERE event_key=?',s.key),'notice_already_prepared',409)
  statements.push(guard(env,'notice_already_prepared','NOT EXISTS(SELECT 1 FROM nc_trial_ending_notices WHERE event_key=?)',s.key),
   stmt(env,`INSERT INTO nc_trial_ending_notices(id,subscription_id,customer_id,event_key,recipient,language,basis_hash,status,prepared_at,expires_at) VALUES(?,?,?,?,?,?,?,'prepared',?,?)`,
    id,sourceId,s.customer,s.key,s.recipient,s.language,hash,at,expires))
 } else {
  statements.push(guard(env,'notice_already_prepared','NOT EXISTS(SELECT 1 FROM nc_billing_notices WHERE kind=? AND event_key=?)',kind,s.key),
   stmt(env,`INSERT INTO nc_billing_notices(id,kind,invoice_id,customer_id,event_key,recipient,language,amount_cents,basis_hash,status,prepared_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,'prepared',?,?)`,
    id,kind,sourceId,s.customer,s.key,s.recipient,s.language,s.amount,hash,at,expires))
 }
 const authority=trial?'nc_trial_ending_notice_authority':'nc_billing_notice_authority'
 statements.push(stmt(env,`INSERT INTO ${authority}(id,customer_id,owner_session_id,basis_json,subject,body) VALUES(?,?,?,?,?,?)`,id,s.customer,actor.sessionId,current.basis,s.subject,s.body))
 await commit(env,statements,
  {actor:actorLabel(actor),action:'billing.notice.prepare',subject:id,detail:{kind,[idField]:sourceId,event:s.key,wordingVersion:'billing-notice-1',recipient:s.recipient,language:s.language,amountCents:s.amount,approvedWording:{subject:s.subject,body:s.body},basisHash:hash,factorReference:factor.reference,factorVerifiedAt:factor.verifiedAt,expiresAt:expires}})
 return {id,basis:hash,subject:s.subject,body:s.body,recipient:s.recipient,amountCents:s.amount,language:s.language}
}

export async function sendBillingNotice(env:Bindings,actor:Actor,input:Input) {
 await setupOwner(env,actor)
 input.only(['notice','basis_hash','confirm','returnTo']);insist(input.flag('confirm'),'notice_confirmation_required')
 const seq=await cadenceSourceSequence(env),id=input.text('notice',{max:100})
 const invoice=await one(env,`SELECT n.*,a.owner_session_id,a.basis_json,a.subject,a.body FROM nc_billing_notices n JOIN nc_billing_notice_authority a ON a.id=n.id WHERE n.id=?`,id)
 const row=invoice??await one(env,`SELECT ${trialColumns},a.owner_session_id,a.basis_json,a.subject,a.body FROM nc_trial_ending_notices n JOIN nc_trial_ending_notice_authority a ON a.id=n.id WHERE n.id=?`,id)
 insist(row&&row.status==='prepared'&&row.owner_session_id===actor.sessionId,'notice_already_claimed',409)
 insist(clockInstant(env)<row.expires_at,'notice_preparation_expired',409)
 const trial=!invoice,ledger=trial?'nc_trial_ending_notices':'nc_billing_notices',deliveryId=`${trial?'trial-ending-notice':'billing-notice'}-${row.id}`
 const current=await basis(env,row.kind,trial?row.subscription_id:row.invoice_id,row.event_key)
 insist(input.text('basis_hash')===row.basis_hash&&current.basis===row.basis_json&&await fingerprint(current.basis)===row.basis_hash,'notice_source_changed',409)
 try {
  await commit(env,[...setupOwnerFence(env,actor),cadenceSourceGuard(env,seq),
   guard(env,'notice_already_claimed',`EXISTS(SELECT 1 FROM ${ledger} WHERE id=? AND status='prepared' AND claimed_at IS NULL AND expires_at>?)`,row.id,clockInstant(env)),
   stmt(env,`UPDATE ${ledger} SET status='sending',claimed_at=? WHERE id=?`,clockInstant(env),row.id)],
   {actor:actorLabel(actor),action:'billing.notice.claim',subject:row.id,detail:{kind:row.kind,...(trial?{subscription:row.subscription_id}:{invoice:row.invoice_id}),basisHash:row.basis_hash,deliveryId}})
 } catch(error) {
  // The shared D1 guard can report a generic conflict when another send wins.
  if(trial && error instanceof NectarError && error.code==='precondition_failed' &&
   await one(env,'SELECT 1 FROM nc_trial_ending_notices WHERE id=? AND claimed_at IS NOT NULL',row.id))throw new NectarError('notice_already_claimed',409)
  throw error
 }
 return submitNotice(env,row,current.mailName,deliveryId,actorLabel(actor))
}

/** One provider call for a claimed notice, and the record of what came of it. A receipt or failed payment notice the relay
 * put off waits in its record. */
export async function submitNotice(env:Bindings,row:Row,mailName:CustomerMail,deliveryId:string,by:string) {
 const trial=row.kind==='trial_ending',ledger=trial?'nc_trial_ending_notices':'nc_billing_notices'
 let status='failed',provider:string|null=null,retryAt:number|null=null
 try {
  const mail=customerMail(env,mailName)
  if(mail&&env.MAIL_FROM) {
   status='uncertain'
   const message={deliveryId,from:env.MAIL_FROM,to:[row.recipient],subject:row.subject,text:row.body,
    html:`<html lang="${esc(row.language)}"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="font:16px/1.5 sans-serif;margin:24px;overflow-wrap:anywhere"><p style="white-space:pre-wrap">${esc(row.body)}</p></body></html>`,headers:{'Auto-Submitted':'auto-generated'}}
   const result=await mail.send(message)
   if(trial&&result.status==='development'&&env.AUTH_LOCAL==='true'&&env.MAIL_PROVIDER==='development'&&env.RER_DEMO!=='1') {
    await createD1DevelopmentOutbox({db:env.DB}).put(message)
   }
   if(!trial)retryAt=mailRetryAt(result,clockInstant(env))
   status=retryAt?'waiting':result.status==='development'?'suppressed':result.status;provider=result.providerMessageId??null
  }
 }catch { /* A lost provider response cannot authorize another send. */ }
 await commit(env,[guard(env,'notice_outcome_changed',`EXISTS(SELECT 1 FROM ${ledger} WHERE id=? AND status='sending')`,row.id),
  retryAt?stmt(env,"UPDATE nc_billing_notices SET status='waiting',next_attempt_at=? WHERE id=?",retryAt,row.id)
   :stmt(env,`UPDATE ${ledger} SET status=?,provider_ref=?,finished_at=? WHERE id=?`,status,provider,clockInstant(env),row.id)],
  {actor:by,action:'billing.notice.outcome',subject:row.id,detail:{kind:row.kind,status,provider}})
 return {id:row.id,status,provider}
}

/** Sends the notices the relay put off, once their time has come, in the words the owner approved. One whose facts, address
 * or setting changed meanwhile, or whose payment went back, is not sent, and the owner may prepare it again. A Business
 * Stop or mail turned off leaves them waiting. */
export async function runWaitingNotices(env:Bindings) {
 const rows=await all(env,`SELECT n.*,a.basis_json,a.subject,a.body FROM nc_billing_notices n JOIN nc_billing_notice_authority a ON a.id=n.id
  WHERE n.kind IN ('payment_receipt','payment_failed') AND n.status='waiting' AND n.next_attempt_at<=? ORDER BY n.next_attempt_at,n.id LIMIT 20`,clockInstant(env))
 if(!rows.length||await mailOnHold(env))return
 const owed=(holdBasis:string)=>Number(JSON.parse(holdBasis).balanceCents)
 for(const row of rows) {
  const seq=await cadenceSourceSequence(env),by='system:billing-notices',approved=JSON.parse(row.basis_json)
  const current=await basis(env,row.kind,row.invoice_id,row.event_key).catch(error=>{if(error instanceof NectarError)return null;throw error})
  const same=current&&owed((current.source as Row).holdBasis)<=owed(approved.holdBasis)&&['recipient','language','amount','date','subject','body'].every(key=>(current.source as Row)[key]===approved[key])
  try {
   await commit(env,[cadenceSourceGuard(env,seq),guard(env,'notice_already_claimed',"EXISTS(SELECT 1 FROM nc_billing_notices WHERE id=? AND status='waiting')",row.id),
    same?stmt(env,"UPDATE nc_billing_notices SET status='sending',claimed_at=?,next_attempt_at=NULL WHERE id=?",clockInstant(env),row.id)
     :stmt(env,"UPDATE nc_billing_notices SET status='superseded',event_key=event_key||':never-sent:'||id,finished_at=?,next_attempt_at=NULL WHERE id=?",clockInstant(env),row.id)],
    {actor:by,action:same?'billing.notice.claim':'billing.notice.ended',subject:row.id,detail:{kind:row.kind,invoice:row.invoice_id}})
  } catch(error) {
   if(error instanceof NectarError&&['cadence_source_changed','notice_already_claimed','precondition_failed'].includes(error.code))continue
   throw error
  }
  if(same)await submitNotice(env,row,current.mailName,`billing-notice-${row.id}`,by)
 }
}
