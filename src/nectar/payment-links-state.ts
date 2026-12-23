import type { Bindings } from '../auth.server'
import { canRead, type Actor } from './actor'
import { clockInstant } from './clock'
import { all, canonical, commit, fingerprint, guard, insist, newId, one, parseJson, sha256Hex, stmt, type Row } from './core'
import { today } from './dates'
import { customerText, languageInput } from './locale'
import { activeLinkGuard, currentLinkTerms, linkOwnerGuard, linkTermsGuards, paymentLinkCheckoutDates, termsForSeats, type LinkTerms } from './payment-links'
import { checkoutAttribution, checkoutGuard } from './checkout-orders'
import type { Input } from './input'
import { modeOf } from './live-payment-links'
import type { StartChoice } from './payment-links-start'
import { releaseReason } from './payment-links-payment'
import { standingWording } from './standing-terms'

export async function paymentLinkOffer(env: Bindings, link: Row, language: string, choice: StartChoice&{quantity?:number|null}={}) {
  const terms=termsForSeats(await currentLinkTerms(env,link),choice.quantity??null),L=customerText(languageInput(language))
  const {start,trialEnd,termEnd}=paymentLinkCheckoutDates(terms,clockInstant(env),choice)
  const oneTime=terms.kind==='one_time',standing=terms.debitAuthority
  const card:{charges?:ReturnType<typeof standingWording>;default?:string}=standing?{charges:standingWording(terms,L)}:{default:L.t('paymentLink.default')}
  const wording={merchant:terms.merchant,kind:terms.kind,...(terms.invoice?{invoice:terms.invoice}:{}),oneTime:terms.oneTime,terms:L.t(terms.invoice?'paymentLink.invoice.terms':oneTime?'paymentLink.oneTime.terms':standing?'paymentLink.standing.terms':'paymentLink.terms'),save:L.t(oneTime?'paymentLink.oneTime.pay':'paymentLink.save'),...card,
    noDebit:L.t(oneTime?'paymentLink.oneTime.noRecurring':standing?'paymentLink.standing.noDebit':'paymentLink.noDebit'),currency:terms.currency,monthlyTotal:terms.totalCents,start,trialEnd,
    items:terms.items.map(item=>({price:item.price,quantity:item.quantity,unitAmount:item.unitAmount,taxable:item.taxable,timing:item.timing})),tax:terms.tax,promotion:terms.promotion,renewal:terms.renewal,...(terms.yearly?{yearly:true}:{}),termEnd,language:L.tag,link:link.id,basis:link.basis_hash,...(terms.livemode?{livemode:true}:{})}
  return {terms,today:today(terms.timezone,clockInstant(env)),start,trialEnd,termEnd,language:L.tag,wording,hash:await fingerprint(wording)}
}
// A join link may carry the source of the visit that led to it (utm_source, utm_medium, utm_campaign, as an analytics
// script or a campaign link writes them). It is a coarse label every visitor from that source shares; it grants
// nothing and is kept only to count joins, first paid starts and paid orders by source.
export const JOIN_SOURCE_FIELDS=['utm_source','utm_medium','utm_campaign']
export function joinSource(input: Input) {
  const [source,medium,campaign]=JOIN_SOURCE_FIELDS.map(field=>input.text(field,{max:100,optional:true}))
  return source?{source,medium:medium||null,campaign:campaign||null}:null
}
export function attemptCookie(id: string, token: string, secure: boolean) {
  return `nectar_payment_link=${token}; Path=/pay-links/attempts/${id}; HttpOnly; SameSite=Lax; Max-Age=86400${secure?'; Secure':''}`
}
export const newPaymentLinkToken=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),byte=>byte.toString(16).padStart(2,'0')).join('')
export async function paymentLinkAttempt(env: Bindings, request: Request, id: string) {
  const token=request.headers.get('cookie')?.split(';').map(value=>value.trim()).find(value=>value.startsWith('nectar_payment_link='))?.slice('nectar_payment_link='.length)
  insist(token&&/^[a-f0-9]{64}$/.test(token),'payment_link_return_required',401)
  const row=await one(env,`SELECT a.* FROM nc_payment_link_attempts a LEFT JOIN nc_customers c ON c.id=a.customer_id
    WHERE a.id=? AND a.token_hash=? AND a.expires_at>? AND (a.customer_id IS NULL OR (c.erased_at IS NULL AND c.status='active'))
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (a.id,a.customer_id,a.subscription_id))`,id,await sha256Hex(token),clockInstant(env))
  insist(row,'payment_link_return_required',401)
  return row
}
// Money already taken is recorded however late Stripe's answer arrives, so a one-time
// attempt past checkout outlives the buyer's one-day return.
export function attemptGuard(env: Bindings, row: Row) {
  return guard(env,'payment_link_state_changed',`EXISTS(SELECT 1 FROM nc_payment_link_attempts a LEFT JOIN nc_customers c ON c.id=a.customer_id
    WHERE a.id=? AND a.revision=? AND a.status=? AND a.token_hash=? AND (a.expires_at>? OR (a.invoice_id IS NOT NULL AND a.status IN ('open','captured','recording_invoice')))
    AND (a.customer_id IS NULL OR (c.erased_at IS NULL AND c.status='active'))
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN(a.id,a.customer_id,a.subscription_id)))`,row.id,row.revision,row.status,row.token_hash,clockInstant(env))
}
/** A signup on a link with limited uses holds one of them, so its Stripe page stays open for an hour, not Stripe's usual day. */
export const LIMITED_PAGE_LIFE=3600000
export const pageExpiry=(env: Bindings, link: Row)=>link.max_uses===null?null:Math.floor((clockInstant(env)+LIMITED_PAGE_LIFE)/1000)
/** Ends an attempt that can take no money: its place on the link opens again and what the buyer typed is removed.
 * `returnable` keeps the row until its day is over, so that the buyer's own page still says it expired. */
export const endAttempt=(env: Bindings, row: Row, returnable=false)=>[
  guard(env,'payment_link_state_changed','EXISTS(SELECT 1 FROM nc_payment_links WHERE id=? AND reserved_count>0)',row.link_id),
  stmt(env,`UPDATE nc_payment_link_attempts SET status='expired',${returnable?'':"name='',billing_email='',address='',consent_json='{}',token_hash=NULL,customer_ref=NULL,session_ref=NULL,method_json=NULL,"}revision=? WHERE id=?`,newId(),row.id),
  stmt(env,'UPDATE nc_payment_links SET reserved_count=reserved_count-1 WHERE id=?',row.link_id)]
export async function beginPaymentLink(env: Bindings, link: Row, input: Input, actor: Actor|null) {
  input.only(['name','billing_email','address','language','quantity','offer_hash','attempt_token','start','confirm','make_default','automatic_charges','repeat','attribution',...JOIN_SOURCE_FIELDS])
  insist(input.flag('confirm'),'payment_link_confirmation_required')
  const offer=await paymentLinkOffer(env,link,input.text('language',{max:35,optional:true}),{quantity:input.integer('quantity',{min:1,max:1000000,optional:true}),start:input.text('start',{max:10,optional:true})})
  insist(input.text('offer_hash',{max:100})===offer.hash,'payment_link_terms_changed',409)
  // The invoice already belongs to its customer, so whoever pays it is not asked who they are.
  const invoice=offer.terms.invoice
  if(invoice)input.only(['language','offer_hash','attempt_token','confirm',...JOIN_SOURCE_FIELDS])
  const name=invoice?offer.terms.oneTime!.description:input.text('name',{max:160}),email=invoice?'':input.text('billing_email',{max:200}).toLowerCase(),address=invoice?'':input.text('address',{max:400})
  insist(invoice||/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email),'invalid_billing_email')
  const token=input.text('attempt_token',{max:64});insist(/^[a-f0-9]{64}$/.test(token),'payment_link_return_required',401)
  // Automatic charges are part of the offer: the buyer agrees to them, or does not sign up here.
  const standing=offer.terms.debitAuthority,choice=standing||input.flag('make_default')
  insist(!standing||input.flag('automatic_charges'),'payment_link_charges_authorization_required')
  insist(standing?!input.flag('make_default'):!input.flag('automatic_charges'),standing?'payment_link_default_not_offered':'payment_link_charges_not_offered')
  const attribution=checkoutAttribution(actor,input,offer.terms.kind==='one_time')
  const tokenHash=await sha256Hex(token),existing=await one(env,'SELECT * FROM nc_payment_link_attempts WHERE token_hash=?',tokenHash)
  if(existing) {
    insist(existing.checkout_attribution_json===attribution&&existing.link_id===link.id&&existing.name===name&&existing.billing_email===email&&existing.address===address
      &&existing.language===offer.language&&canonical(parseJson<Row>(existing.consent_json,{}).items)===canonical(offer.wording.items)&&!!existing.default_choice===choice&&!!parseJson<Row>(existing.consent_json,{}).repeat===input.flag('repeat')&&existing.expires_at>clockInstant(env)
      && (!existing.customer_id||!!await one(env,"SELECT 1 FROM nc_customers WHERE id=? AND erased_at IS NULL AND status='active'",existing.customer_id)),'payment_link_state_changed',409)
    return {row:existing,token,replayed:true}
  }
  // An anonymous address proves nothing, so what Nectar knows about it changes no answer here. A second payment is
  // stopped when the card is held, a second signup when its card is saved.
  const id=newId(),at=clockInstant(env),source=joinSource(input)
  const repeat=input.flag('repeat'),consent={...offer.wording,defaultChoice:choice,...(repeat?{repeat:true}:{}),acceptedAt:at},hash=await fingerprint(consent)
  insist(offer.terms.kind!=='one_time'||!choice,'payment_link_default_not_offered')
  insist(offer.terms.kind==='one_time'||!repeat,'payment_link_repeat_not_offered')
  await commit(env,[...(attribution&&actor?[checkoutGuard(env,actor)]:[]),activeLinkGuard(env,link),linkOwnerGuard(env,link),...linkTermsGuards(env,offer.terms),
    guard(env,'payment_link_exhausted','EXISTS(SELECT 1 FROM nc_payment_links WHERE id=? AND (max_uses IS NULL OR used_count+reserved_count<max_uses))',link.id),
    stmt(env,'UPDATE nc_payment_links SET reserved_count=reserved_count+1 WHERE id=?',link.id),
    stmt(env,`INSERT INTO nc_payment_link_attempts(id,link_id,status,name,billing_email,address,language,consent_json,consent_hash,token_hash,expires_at,start_date,trial_end,default_choice,created_at,revision,invoice_id,join_source_json,checkout_attribution_json)
      VALUES(?,?,'creating_customer',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,id,link.id,name,email,address,offer.language,canonical(consent),hash,tokenHash,at+86400000,offer.start,offer.trialEnd,choice?1:0,at,newId(),invoice?.id??(offer.terms.kind==='one_time'?newId():null),source&&canonical(source),attribution)],
    {actor:'customer:payment-link',action:'payment_link.claim',subject:id,detail:{link:link.id,basis:link.basis_hash,consentHash:hash,defaultChoice:choice,noDebit:!standing,...(attribution?{attestedBy:actor?.id}:{})}})
  return {row:(await one(env,'SELECT * FROM nc_payment_link_attempts WHERE id=?',id))!,token,replayed:false}
}
export async function changePaymentLinkAttempt(env: Bindings, link: Row, row: Row, updates: Row, action: string, terms?: LinkTerms) {
  const values=Object.entries({...updates,revision:newId()})
  await commit(env,[activeLinkGuard(env,link),linkOwnerGuard(env,link),attemptGuard(env,row),...(terms?linkTermsGuards(env,terms):[]),
    stmt(env,`UPDATE nc_payment_link_attempts SET ${values.map(([key])=>`${key}=?`).join(',')} WHERE id=?`,...values.map(([,value])=>value),row.id)],
    {actor:'customer:payment-link',action:`payment_link.${action}`,subject:row.id,detail:{link:link.id,status:updates.status??row.status}})
  return (await one(env,'SELECT * FROM nc_payment_link_attempts WHERE id=?',row.id))!
}
/** A finished signup whose buyer authorized automatic charges and has not stopped them. */
const standingGiven=(row:Row)=>row.status==='complete'&&!!parseJson<Row>(row.consent_json,{}).charges&&!row.proof_json
/** The buyer's accepted terms name the mode. Expired attempts keep no terms, and took no money. */
const attemptMode=(row:Row)=>{const consent=parseJson<Row>(row.consent_json,{});return consent.basis?{mode:modeOf(consent)}:{}}
export const paymentLinkAttemptView=(row:Row)=>({id:row.id,...attemptMode(row),...(row.status==='complete'&&row.order_id?{orderId:row.order_id}:{}),status:row.status,...(releaseReason(row)?{notCharged:releaseReason(row)}:{}),language:row.language,customer:row.customer_id??null,subscription:row.subscription_id??null,invoice:row.invoice_id??null,payment:row.payment_id??null,defaultChoice:!!row.default_choice,method:row.method_json?parseJson(row.method_json,null):null,debitAuthority:standingGiven(row)})

/** Family-scoped closed projection; customer and child record callers compose this. */
export async function customerPaymentLinks(env: Bindings, actor: Actor, customer: string) {
  const subscriptions=canRead(actor,'subscriptions'),payments=canRead(actor,'payments')&&canRead(actor,'invoices')
  if(!subscriptions&&!payments)return null
  const rows=await all(env,`SELECT a.*,l.terms_json,t.consent_json,t.proof_json,t.status AS signup_status FROM nc_payment_link_attributions a JOIN nc_payment_links l ON l.id=a.link_id JOIN nc_customers c ON c.id=a.customer_id
    LEFT JOIN nc_payment_link_attempts t ON t.id=a.id WHERE a.customer_id=? AND c.erased_at IS NULL AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN(a.id,a.customer_id,a.subscription_id)) ORDER BY a.created_at,a.id`,customer)
  return rows.filter(row=>row.subscription_id?subscriptions:payments).map(row=>({id:row.id,link:row.link_id,mode:modeOf(parseJson(row.terms_json,null)),customer:row.customer_id,subscription:row.subscription_id,createdAt:row.created_at,
    kind:row.subscription_id?'subscription':'one_time',status:row.status,source:row.subscription_id?`/app/subscriptions/${row.subscription_id}`:row.invoice_id?`/app/invoices/${row.invoice_id}`:`/app/payments/${row.payment_id}/receipt`,debitAuthority:standingGiven({...row,status:row.signup_status}),
    ...(payments?{invoice:row.invoice_id,payment:row.payment_id,accountRef:row.account_ref,customerRef:row.customer_ref,sessionRef:row.session_ref,paymentIntentRef:row.payment_intent_ref,chargeRef:row.charge_ref,method:parseJson(row.method_json,null),defaultChoice:!!row.default_choice}:{})}))
}
