// Every external mutation has a durable claim. Recovery reads the original
// customer, session and default only; a missing search result never releases it.
import type { Bindings } from '../auth.server'
import { commit, guard, insist, NectarError, one, stmt, type Row } from './core'
import { currentLinkTerms, activeLinkGuard, frozenPaymentLinkTerms, linkOwnerGuard, linkTerms, requireActivePaymentLink } from './payment-links'
import { attemptGuard, changePaymentLinkAttempt, endAttempt, paymentLinkAttemptView } from './payment-links-state'
import { completePaymentLink } from './payment-links-complete'
import { createHostedSetup, expiredHostedSetup, readHostedSetup, setHostedDefault } from './payments/hosted-setup'
import { NativeStripeError, providerReference, type StripeClient } from './payments/stripe'
import { paymentLinkStripe } from './payment-links-stripe'
import { modeOf } from './live-payment-links'
import { checkPaymentLinkSession, createPaymentLinkCheckout, expiredPaymentLinkPayment, paymentLinkPaymentProof, releaseAttempt } from './payment-links-payment'
import { recordInvoiceLinkPayment } from './payment-links-invoice'
import { preparePaymentLinkInvoice, recordPaymentLinkCash } from './payment-links-one-time'

async function findOriginal(stripe: StripeClient, path: string, matches: (row: Row)=>boolean) {
  const rows: Row[]=[],seen=new Set<string>();let cursor=''
  for(let page=0;;page++) {
    insist(page<100,'payment_link_uncertain',409)
    const result=await stripe(`${path}${path.includes('?')?'&':'?'}limit=100${cursor?`&starting_after=${encodeURIComponent(cursor)}`:''}`)
    insist(result.object==='list'&&Array.isArray(result.data)&&typeof result.has_more==='boolean'&&(!result.has_more||result.data.length>0),'payment_link_uncertain',409)
    for(const row of result.data){const id=providerReference(row.id);insist(!seen.has(id),'payment_link_uncertain',409);seen.add(id);if(matches(row))rows.push(row)}
    if(!result.has_more)break
    cursor=providerReference(result.data.at(-1).id)
  }
  insist(rows.length===1,'payment_link_uncertain',409)
  return rows[0]
}
function checkedCustomer(customer: Row, attempt: Row, livemode: boolean) {
  insist(customer.object==='customer'&&!customer.deleted&&customer.livemode===livemode
    // An invoice page asks no address, and Stripe may store the one its own page asks for.
    && customer.metadata?.nectar_payment_link_attempt===attempt.id && (!attempt.billing_email||customer.email===attempt.billing_email)
    && (!attempt.customer_ref||customer.id===attempt.customer_ref),'payment_link_evidence_mismatch',409)
  return providerReference(customer.id)
}
function checkoutDestination(value: unknown) {
  let url:URL;try{url=new URL(String(value))}catch{insist(false,'payment_link_evidence_mismatch',409)}
  insist(url.protocol==='https:'&&url.hostname==='checkout.stripe.com'&&!url.username&&!url.password&&!url.port,'payment_link_evidence_mismatch',409)
  return url.href
}
export async function providerCustomer(stripe:StripeClient,row:Row,livemode:boolean) {
  const customer=await stripe(`/customers/${encodeURIComponent(row.customer_ref)}`)
  checkedCustomer(customer,row,livemode);return customer
}

export const CUSTOMER_REFUSED='payment_link_customer_refused'
/** First attempt only, after beginPaymentLink has durably claimed capacity. */
export async function createPaymentLinkCustomer(env: Bindings,link:Row,row:Row) {
  insist(row.status==='creating_customer','payment_link_state_changed',409)
  const terms=linkTerms(link),{stripe}=await paymentLinkStripe(env,link.account_ref,terms)
  await requireActivePaymentLink(env,link.id)
  let customer:Row
  try {
    customer=await stripe('/customers',new URLSearchParams({name:row.name,...(row.billing_email?{email:row.billing_email}:{}),
      'metadata[nectar_payment_link_attempt]':row.id,'metadata[nectar_payment_link]':link.id}),`nectar-payment-link-customer-${row.id}`)
  } catch(error) {
    if(!(error instanceof NativeStripeError&&error.refused))throw error
    // Stripe made no customer, so there is nothing to recover: the buyer can correct the details and start again.
    await commit(env,[attemptGuard(env,row),...endAttempt(env,row)],{actor:'customer:payment-link',action:'payment_link.customer.refused',subject:row.id,detail:{link:link.id}})
    throw new NectarError(CUSTOMER_REFUSED,400)
  }
  const ref=checkedCustomer(customer,row,modeOf(terms)==='live')
  return changePaymentLinkAttempt(env,link,row,{customer_ref:ref,status:'customer_ready'},'customer.created')
}

export async function operatePaymentLink(env:Bindings,link:Row,initial:Row,origin:string,operation:'continue'|'reconcile'|'finish') {
  let row=initial
  if(row.status==='complete')return paymentLinkAttemptView(row)
  const oneTime=linkTerms(link).kind==='one_time'
  const terms=oneTime?await frozenPaymentLinkTerms(link,row):await currentLinkTerms(env,link),{stripe}=await paymentLinkStripe(env,link.account_ref,terms),livemode=modeOf(terms)==='live'
  if(!oneTime||!['open','captured','recording_invoice'].includes(row.status))await requireActivePaymentLink(env,link.id)
  if(operation==='continue')await requireActivePaymentLink(env,link.id)
  if(row.status==='creating_customer') {
    insist(operation==='reconcile','payment_link_uncertain',409)
    const from=Math.floor(row.created_at/1000)
    const customer=await findOriginal(stripe,row.billing_email?`/customers?email=${encodeURIComponent(row.billing_email)}`:`/customers?created[gte]=${from-300}&created[lte]=${from+300}`,value=>value.metadata?.nectar_payment_link_attempt===row.id)
    row=await changePaymentLinkAttempt(env,link,row,{customer_ref:checkedCustomer(customer,row,livemode),status:'customer_ready'},'customer.reconciled')
  }
  if(row.status==='customer_ready') {
    await providerCustomer(stripe,row,livemode)
    row=await changePaymentLinkAttempt(env,link,row,{status:'creating_checkout'},'checkout.claim',terms)
    const returnUrl=`${origin}/pay-links/attempts/${row.id}`
    const created=oneTime?await createPaymentLinkCheckout(stripe,link,row,returnUrl):await createHostedSetup(stripe,{id:row.id,customerRef:row.customer_ref,method:'card',livemode,language:row.language,currency:terms.currency,returnUrl})
    row=await changePaymentLinkAttempt(env,link,row,{session_ref:created.sessionRef,status:'open'},'checkout.open')
    return {...paymentLinkAttemptView(row),url:checkoutDestination(created.url)}
  }
  if(row.status==='creating_checkout') {
    insist(operation==='reconcile','payment_link_uncertain',409)
    const session=await findOriginal(stripe,`/checkout/sessions?customer=${encodeURIComponent(row.customer_ref)}`,value=>oneTime?value.metadata?.nectar_payment_link_attempt===row.id:value.metadata?.nectar_setup_id===row.id)
    if(oneTime)checkPaymentLinkSession(session,row,terms)
    else insist(session.object==='checkout.session'&&session.mode==='setup'&&session.livemode===livemode&&providerReference(session.customer)===row.customer_ref,'payment_link_evidence_mismatch',409)
    row=await changePaymentLinkAttempt(env,link,row,{session_ref:providerReference(session.id),status:'open'},'checkout.reconciled')
    if(session.status==='open')return {...paymentLinkAttemptView(row),url:checkoutDestination(session.url)}
  }
  insist(['open','updating_default','captured','recording_invoice','expired'].includes(row.status),'payment_link_state_changed',409)
  if(row.status==='expired')return paymentLinkAttemptView(row)
  const identity={id:row.id,customerRef:row.customer_ref,method:'card' as const,livemode,sessionRef:row.session_ref}
  if(operation==='continue'&&row.status==='open') {
    const session=await stripe(`/checkout/sessions/${encodeURIComponent(row.session_ref)}`)
    if(oneTime)checkPaymentLinkSession(session,row,terms)
    else insist(session.object==='checkout.session'&&session.id===row.session_ref&&session.metadata?.nectar_setup_id===row.id
      && session.mode==='setup'&&session.livemode===livemode&&providerReference(session.customer)===row.customer_ref,'payment_link_unavailable',409)
    insist(session.status==='open','payment_link_unavailable',409)
    return {...paymentLinkAttemptView(row),url:checkoutDestination(session.url)}
  }
  if(row.status==='open'&&(oneTime?await expiredPaymentLinkPayment(stripe,link,row):await expiredHostedSetup(stripe,identity))) {
    await commit(env,[activeLinkGuard(env,link),linkOwnerGuard(env,link),attemptGuard(env,row),
      guard(env,'payment_link_state_changed','EXISTS(SELECT 1 FROM nc_payment_links WHERE id=? AND reserved_count>0)',link.id),
      stmt(env,"UPDATE nc_payment_link_attempts SET status='expired',revision=? WHERE id=?",crypto.randomUUID(),row.id),
      stmt(env,'UPDATE nc_payment_links SET reserved_count=reserved_count-1 WHERE id=?',link.id)],
      {actor:'customer:payment-link',action:'payment_link.expired',subject:row.id,detail:{link:link.id}})
    return paymentLinkAttemptView((await one(env,'SELECT * FROM nc_payment_link_attempts WHERE id=?',row.id))!)
  }
  if(oneTime) {
    if(row.status==='open')row=await paymentLinkPaymentProof(env,link,row,stripe)
    if(row.status==='expired')return paymentLinkAttemptView(row)
    if(terms.invoice)return recordInvoiceLinkPayment(env,link,row)
    row=await preparePaymentLinkInvoice(env,link,row)
    const {issueAuthorizedPaymentLinkInvoice}=await import('./billruns')
    await issueAuthorizedPaymentLinkInvoice(env,row.id)
    return recordPaymentLinkCash(env,link,row)
  }
  const method=await readHostedSetup(stripe,identity)
  // Only a buyer who saved a card learns this, never someone who only typed an address.
  if(await one(env,'SELECT 1 FROM nc_customers WHERE lower(billing_email)=?',row.billing_email)) {
    await releaseAttempt(env,link,row,'existing_customer');insist(false,'payment_link_existing_customer',409)
  }
  const customer=await providerCustomer(stripe,row,livemode)
  if(row.default_choice) {
    if(row.status==='updating_default') {
      insist(operation==='reconcile'&&providerReference(customer.invoice_settings?.default_payment_method)===method.methodRef,'payment_link_uncertain',409)
    } else {
      insist(!customer.invoice_settings?.default_payment_method,'payment_link_default_changed',409)
      row=await changePaymentLinkAttempt(env,link,row,{status:'updating_default'},'default.claim',terms)
      await setHostedDefault(stripe,row.customer_ref,method.methodRef,row.id,livemode)
    }
  } else insist(!customer.invoice_settings?.default_payment_method,'payment_link_default_changed',409)
  return completePaymentLink(env,link,row,method)
}
