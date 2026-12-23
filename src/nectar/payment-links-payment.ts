// Stripe's page only places a hold on the buyer's card. Nectar takes the money
// once, after it has checked that the link was still on when the buyer paid and
// that the same buyer has not paid it already. Otherwise it releases the hold.
// A hold nobody takes lapses at the card network, normally after seven days.
import type { Bindings } from '../auth.server'
import { clockInstant } from './clock'
import { canonical, commit, guard, insist, NectarError, newId, one, parseJson, stmt, type Row } from './core'
import { customerText } from './locale'
import { liveLinks, modeOf, retireLiveLinks } from './live-payment-links'
import { frozenPaymentLinkTerms, linkTerms, paymentLinkCaptureGuard, type LinkTerms } from './payment-links'
import { closedInvoiceLink, invoicePageClaimed, invoicePageClaimGuards, linkInvoiceOwed } from './payment-links-invoice'
import { attemptGuard } from './payment-links-state'
import { capturedPayment, providerReference, verifyIntent, type StripeClient } from './payments/stripe'

/** Another payment of the same link by the same address within a day, not given back by Nectar since. The buyer
 * says so when they want a second one. `stage` narrows it to money already taken. */
export const paidTwinSql=(row:string,stage='')=>`(json_extract(${row}.consent_json,'$.repeat') IS NOT 1 AND EXISTS(SELECT 1 FROM nc_payment_link_attempts twin
  WHERE twin.link_id=${row}.link_id AND twin.billing_email=${row}.billing_email AND twin.id<>${row}.id AND twin.status<>'expired' AND twin.payment_intent_ref IS NOT NULL ${stage}
  AND COALESCE(twin.completed_at,${row}.created_at)>${row}.created_at-86400000
  AND COALESCE((SELECT SUM(amount_cents) FROM nc_credit_notes WHERE invoice_id=twin.invoice_id),0)<json_extract(twin.consent_json,'$.monthlyTotal')))`
const taken="AND twin.status<>'open'"
export const RELEASED='released-card-hold'
export type ReleaseReason='already_paid'|'link_off'|'released_at_stripe'|'existing_customer'|'invoice_changed'

export async function createPaymentLinkCheckout(stripe:StripeClient,link:Row,row:Row,returnUrl:string,expiresAt:number|null) {
  const terms=JSON.parse(link.terms_json),L=customerText(row.language)
  const body=new URLSearchParams({mode:'payment',customer:row.customer_ref,locale:L.tag.startsWith('es')?'es':'en',success_url:returnUrl,cancel_url:returnUrl,
    'payment_method_types[0]':'card','adaptive_pricing[enabled]':'false','metadata[nectar_payment_link_attempt]':row.id,
    'payment_intent_data[metadata][nectar_native_collection_key]':row.consent_hash,'payment_intent_data[metadata][nectar_native_collection_request]':row.id,
    'payment_intent_data[metadata][nectar_native_invoice]':row.invoice_id,'payment_intent_data[capture_method]':'manual',
    'line_items[0][price_data][currency]':'usd','line_items[0][price_data][unit_amount]':String(terms.subtotalCents),
    'line_items[0][price_data][product_data][name]':terms.oneTime.description,'line_items[0][quantity]':'1'})
  if(terms.taxCents){body.set('line_items[1][price_data][currency]','usd');body.set('line_items[1][price_data][unit_amount]',String(terms.taxCents));body.set('line_items[1][price_data][product_data][name]',L.t('paymentLink.oneTime.tax'));body.set('line_items[1][quantity]','1')}
  if(expiresAt)body.set('expires_at',String(expiresAt))
  const session=await stripe('/checkout/sessions',body,`nectar-payment-link-payment-${row.id}`)
  checkPaymentLinkSession(session,row,terms)
  return {sessionRef:providerReference(session.id),url:session.url as string}
}
export function checkPaymentLinkSession(session:Row,row:Row,terms:LinkTerms) {
  insist(session.object==='checkout.session'&&session.mode==='payment'&&session.livemode===(modeOf(terms)==='live')
    && providerReference(session.customer)===row.customer_ref&&session.metadata?.nectar_payment_link_attempt===row.id
    &&(!row.session_ref||session.id===row.session_ref)&&session.currency==='usd'&&session.amount_total===terms.totalCents,'payment_link_evidence_mismatch',409)
}
/** Null when the money may be taken: the claim is saved first, so two pages paid at once never both pass. */
async function claimCapture(env:Bindings,link:Row,row:Row,stripe:StripeClient,intent:Row):Promise<ReleaseReason|null> {
  const chargeRef=providerReference(intent.latest_charge),charge=await stripe(`/charges/${encodeURIComponent(chargeRef)}`)
  insist(charge.object==='charge'&&charge.id===chargeRef&&providerReference(charge.payment_intent)===intent.id&&Number.isSafeInteger(charge.created),'payment_link_evidence_mismatch',409)
  // A changed key or owner turns live links off now, not at the next minute's job.
  const live=modeOf(JSON.parse(link.terms_json))==='live'
  if(live)await retireLiveLinks(env)
  const current=(await one(env,'SELECT status,deactivated_at FROM nc_payment_links WHERE id=?',link.id))!
  if(current.deactivated_at!==null?charge.created*1000>current.deactivated_at:live&&!await liveLinks(env))return 'link_off'
  const terms=linkTerms(link)
  // A claim saved on an earlier try does not show the invoice still owes this: it can have been settled,
  // credited or part paid while the instruction to take the money never reached Stripe.
  if(row.payment_intent_ref===intent.id)return !terms.invoice||await linkInvoiceOwed(env,terms)?null:await closedInvoiceLink(env,terms)==='paid'?'already_paid':'invoice_changed'
  try {
    await commit(env,[attemptGuard(env,row),paymentLinkCaptureGuard(env,link,row),
      ...(terms.invoice?invoicePageClaimGuards(env,terms,row):[guard(env,'payment_link_already_paid',`EXISTS(SELECT 1 FROM nc_payment_link_attempts a WHERE a.id=? AND NOT ${paidTwinSql('a')})`,row.id)]),
      stmt(env,'UPDATE nc_payment_link_attempts SET payment_intent_ref=?,revision=? WHERE id=?',intent.id,newId(),row.id)],
      {actor:'customer:payment-link',action:'payment_link.payment.claim',subject:row.id,detail:{link:link.id,paymentIntentRef:intent.id}})
    return null
  } catch(error) {
    if(!(error instanceof NectarError))throw error
    if(terms.invoice) {
      insist(!await invoicePageClaimed(env,row),'payment_link_payment_pending',409)
      if(await linkInvoiceOwed(env,terms))throw error
      return await closedInvoiceLink(env,terms)==='paid'?'already_paid':'invoice_changed'
    }
    // The records say whether another page was first; a changed attempt is left to whoever changed it.
    const twin=(stage='')=>one(env,`SELECT 1 FROM nc_payment_link_attempts a WHERE a.id=? AND a.revision=? AND ${paidTwinSql('a',stage)}`,row.id,row.revision)
    if(!await twin())throw error
    // The other page holds the claim but its money is not confirmed yet. Keep this hold until it is.
    insist(await twin(taken),'payment_link_payment_pending',409)
    return 'already_paid'
  }
}
/** Ends an attempt that took no money, frees its place on the link, and keeps why until the attempt is removed. */
export async function releaseAttempt(env:Bindings,link:Row,row:Row,reason:ReleaseReason,intentRef:string|null=null) {
  await commit(env,[attemptGuard(env,row),guard(env,'payment_link_state_changed','EXISTS(SELECT 1 FROM nc_payment_links WHERE id=? AND reserved_count>0)',link.id),
    stmt(env,"UPDATE nc_payment_link_attempts SET status='expired',payment_intent_ref=NULL,proof_json=?,revision=? WHERE id=?",canonical({proof:RELEASED,reason,paymentIntentRef:intentRef}),newId(),row.id),
    stmt(env,'UPDATE nc_payment_links SET reserved_count=reserved_count-1 WHERE id=?',link.id)],
    {actor:'customer:payment-link',action:'payment_link.released',subject:row.id,detail:{link:link.id,reason,paymentIntentRef:intentRef,moneyTaken:false}})
  return (await one(env,'SELECT * FROM nc_payment_link_attempts WHERE id=?',row.id))!
}
export const releaseReason=(row:Row):ReleaseReason|null=>row.status==='expired'?parseJson<Row>(row.proof_json,{}).reason??null:null
export async function paymentLinkPaymentProof(env:Bindings,link:Row,row:Row,stripe:StripeClient) {
  const terms=await frozenPaymentLinkTerms(link,row),session=await stripe(`/checkout/sessions/${encodeURIComponent(row.session_ref)}`)
  checkPaymentLinkSession(session,row,terms)
  // A completed page proves a hold, not a payment. The intent and its charge decide.
  insist(session.status==='complete','payment_link_payment_pending',409)
  const intentRef=providerReference(session.payment_intent),path=`/payment_intents/${encodeURIComponent(intentRef)}`
  let intent=await stripe(path)
  insist(intent.id===intentRef&&providerReference(intent.customer)===row.customer_ref&&intent.metadata?.nectar_native_collection_request===row.id,'payment_link_evidence_mismatch',409)
  const identity={accountRef:link.account_ref,customerRef:row.customer_ref,paymentMethodRef:providerReference(intent.payment_method),livemode:modeOf(terms)==='live',
    invoiceId:row.invoice_id,requestId:row.id,key:row.consent_hash,amountCents:terms.totalCents,currency:'USD'}
  if(intent.status==='requires_capture') {
    verifyIntent(intent,identity)
    const reason=await claimCapture(env,link,row,stripe,intent)
    row=(await one(env,'SELECT * FROM nc_payment_link_attempts WHERE id=?',row.id))!
    // An intent can be captured or cancelled only once, so a lost answer is settled by reading it again.
    await stripe(`${path}/${reason?'cancel':'capture'}`,new URLSearchParams(reason?{cancellation_reason:reason==='already_paid'?'duplicate':'abandoned'}:{})).catch(()=>undefined)
    intent=await stripe(path)
    if(reason&&intent.status==='canceled')return releaseAttempt(env,link,row,reason,intentRef)
  }
  if(intent.status==='canceled')return releaseAttempt(env,link,row,'released_at_stripe',intentRef)
  insist(intent.status==='succeeded','payment_link_payment_pending',409)
  const proof=await capturedPayment(stripe,intent,identity,terms.timezone,{returned:true})
  insist(proof.capturedAt>=row.created_at-300000&&proof.capturedAt<=clockInstant(env),'payment_link_capture_date_invalid',409)
  const method=await stripe(`/payment_methods/${encodeURIComponent(identity.paymentMethodRef)}`)
  insist(method.object==='payment_method'&&method.id===identity.paymentMethodRef&&method.type==='card'&&method.livemode===identity.livemode
    &&(!method.customer||providerReference(method.customer)===row.customer_ref)&&method.card&&/^[a-z_]{1,30}$/.test(method.card.brand)
    &&/^\d{4}$/.test(method.card.last4)&&Number.isInteger(method.card.exp_month)&&method.card.exp_month>=1&&method.card.exp_month<=12
    &&Number.isInteger(method.card.exp_year)&&method.card.exp_year>=2000&&method.card.exp_year<=9999,'payment_link_evidence_mismatch',409)
  const safe=canonical({methodRef:method.id,type:'card',brand:method.card.brand,last4:method.card.last4,expMonth:method.card.exp_month,expYear:method.card.exp_year})
  await commit(env,[attemptGuard(env,row),paymentLinkCaptureGuard(env,link,row),stmt(env,"UPDATE nc_payment_link_attempts SET status='captured',proof_json=?,payment_intent_ref=?,charge_ref=?,method_json=?,revision=? WHERE id=?",canonical(proof),proof.paymentIntentRef,proof.chargeRef,safe,newId(),row.id)],{actor:'customer:payment-link',action:'payment_link.payment.captured',subject:row.id,detail:{link:link.id,mode:modeOf(terms),amountCents:proof.amountCents,paymentIntentRef:proof.paymentIntentRef,capturedAt:proof.capturedAt}})
  return (await one(env,'SELECT * FROM nc_payment_link_attempts WHERE id=?',row.id))!
}
export async function expiredPaymentLinkPayment(stripe:StripeClient,link:Row,row:Row) {
  const terms=JSON.parse(link.terms_json),session=await stripe(`/checkout/sessions/${encodeURIComponent(row.session_ref)}`)
  checkPaymentLinkSession(session,row,terms)
  if(session.status!=='expired'||session.payment_status==='paid')return false
  if(!session.payment_intent)return true
  const intent=await stripe(`/payment_intents/${encodeURIComponent(providerReference(session.payment_intent))}`)
  return intent.object==='payment_intent'&&intent.id===providerReference(session.payment_intent)&&intent.livemode===session.livemode
    &&providerReference(intent.customer)===row.customer_ref&&intent.metadata?.nectar_native_collection_request===row.id
    &&intent.status==='canceled'&&intent.amount_received===0&&!intent.latest_charge
}
