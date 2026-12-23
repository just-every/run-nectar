// Bounded housekeeping reads the provider. Its one write there closes a
// checkout page after its link is turned off, or after its buyer paid the same link. Settling a completed page
// takes or releases the hold on its card. Anonymous data is removed after
// a definitively expired checkout, never by assuming an unknown payment failed.
// A buyer who pays and never comes back is settled here from the same evidence.
// Unresolved claims keep capacity and the evidence needed to reconcile.
import type { Bindings } from '../auth.server'
import { clockInstant } from './clock'
import { all, commit, guard, NectarError, one, stmt, type Row } from './core'
import { currentLinkMode, linkModeSql, modeOf, retireLiveLinks } from './live-payment-links'
import { linkTerms } from './payment-links'
import { linkInvoiceOwedSql } from './payment-links-invoice'
import { expiredPaymentLinkPayment, paidTwinSql, RELEASED } from './payment-links-payment'
import { endAttempt, LIMITED_PAGE_LIFE } from './payment-links-state'
import { paymentLinkStripe } from './payment-links-stripe'
import { expiredHostedSetup } from './payments/hosted-setup'
import { ref } from './processor-source'

/** Records a one-time payment without its buyer, by the same checks the buyer's return makes. */
async function settle(env:Bindings,row:Row) {
  const link=await one(env,'SELECT * FROM nc_payment_links WHERE id=?',row.link_id)
  if(!link||linkTerms(link).kind!=='one_time')return
  const {operatePaymentLink}=await import('./payment-links-provider')
  await operatePaymentLink(env,link,row,new URL(env.AUTH_ORIGIN).origin,'finish')
}
/** The owner deactivated the link, or no live switch covers it. */
const closedLink=(link:string)=>`(${link}.status<>'active' OR NOT ${linkModeSql(link)})`
/** The link pays an invoice that was already issued. */
const invoiceLink=(link:string)=>`json_extract(${link}.terms_json,'$.invoice.id') IS NOT NULL`
const unsettled=`status IN ('open','captured','recording_invoice') AND invoice_id IS NOT NULL AND session_ref IS NOT NULL
  AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=nc_payment_link_attempts.id)`
async function settleCurrent(env:Bindings,where:string,...values:string[]) {
  for(let tries=0;tries<3;tries++) {
    const row=await one(env,`SELECT * FROM nc_payment_link_attempts WHERE ${where} AND ${unsettled}`,...values)
    if(!row)return
    try{return await settle(env,row)}catch(error){
      // The buyer's own return can record the same payment first. Read again.
      if(!(error instanceof NectarError&&error.code==='payment_link_state_changed'&&tries<2))throw error
    }
  }
}

/** Before a payment event is applied: the buyer may have paid and never returned. */
export async function settlePaymentLinkCustomer(env:Bindings,account:string,customer:string) {
  if(customer)await settleCurrent(env,'customer_ref=? AND EXISTS(SELECT 1 FROM nc_payment_links l WHERE l.id=link_id AND l.account_ref=?)',customer,account)
}
/** A card declined on a checkout page takes no money and the page stays open for another card. */
export async function paymentLinkDecline(env:Bindings,account:string,object:Row) {
  return !!await one(env,`SELECT 1 FROM nc_payment_link_attempts a JOIN nc_payment_links l ON l.id=a.link_id
    WHERE a.invoice_id IS NOT NULL AND l.account_ref=? AND (a.id=? OR a.customer_ref=?)`,
    account,String(object.metadata?.nectar_native_collection_request??''),ref(object.customer))
}

/** Live checkouts that Stripe may still take money on, or whose money is not recorded yet. */
export async function unfinishedLiveCheckouts(env:Bindings) {
  // A page whose address Stripe never returned to the buyer cannot be paid.
  return (await one<{n:number}>(env,`SELECT COUNT(*) AS n FROM nc_payment_link_attempts a JOIN nc_payment_links l ON l.id=a.link_id
    WHERE json_extract(l.terms_json,'$.livemode')=1 AND a.status IN ('open','captured','recording_invoice')`))!.n
}

/** Customers whose real card a live subscription link saved. The switch does not remove those cards. */
export async function liveSavedCards(env:Bindings) {
  return (await one<{n:number}>(env,`SELECT COUNT(DISTINCT a.customer_id) AS n FROM nc_payment_link_attributions a
    JOIN nc_payment_links l ON l.id=a.link_id JOIN nc_customers c ON c.id=a.customer_id AND c.erased_at IS NULL
    WHERE json_extract(l.terms_json,'$.livemode')=1 AND a.subscription_id IS NOT NULL`))!.n
}

/** Closes the open pages of links that are off, and a page left open by a buyer who has paid the same link, before the slower reads that account for them. */
async function closePages(env:Bindings,at:number) {
  const open=await all(env,`SELECT a.session_ref,l.* FROM nc_payment_link_attempts a JOIN nc_payment_links l ON l.id=a.link_id WHERE a.status='open' AND a.expires_at>? AND a.session_ref IS NOT NULL
    AND (${closedLink('l')} OR a.invoice_id IS NOT NULL AND ${paidTwinSql('a')} OR ${invoiceLink('l')} AND NOT ${linkInvoiceOwedSql('l')})
    ORDER BY random() LIMIT 200`,at)
  const origin=(row:Row)=>`${row.account_ref} ${modeOf(linkTerms(row))}`
  for(const key of new Set(open.map(origin))) {
    const pages=open.filter(row=>origin(row)===key),account=pages[0]!.account_ref
    // An unreadable provider leaves the pages for the next run.
    const client=await paymentLinkStripe(env,account,linkTerms(pages[0]!)).catch(()=>null)
    // Already paid or expired pages refuse this; the read of each attempt decides.
    while(client&&pages.length)await Promise.all(pages.splice(0,6).map(row=>client.stripe(`/checkout/sessions/${encodeURIComponent(row.session_ref)}/expire`,new URLSearchParams()).catch(()=>undefined)))
  }
}

const noMoney=(row:string)=>`(${row}.proof_json IS NULL OR json_extract(${row}.proof_json,'$.proof')='${RELEASED}')`
/** After a link is switched off: closes its pages and says how many Stripe has not confirmed closed. */
export async function closeLinkCheckouts(env:Bindings,link:string) {
  await expirePaymentLinkAttempts(env)
  return (await one<{n:number}>(env,"SELECT COUNT(*) AS n FROM nc_payment_link_attempts WHERE link_id=? AND status IN ('open','captured','recording_invoice')",link))!.n
}

export async function expirePaymentLinkAttempts(env:Bindings) {
  await retireLiveLinks(env)
  const at=clockInstant(env),expired:string[]=[],settled:string[]=[],removed:string[]=[]
  await closePages(env,at)
  // No checkout page was asked for yet and, past this time, none can be, so no money can follow and Stripe need not be read.
  const unopened="status IN ('creating_customer','customer_ready') AND expires_at<=?"
  for(const row of await all(env,`SELECT * FROM nc_payment_link_attempts WHERE ${unopened} ORDER BY expires_at,id LIMIT 100`,at)) {
    try {
      await commit(env,[guard(env,'payment_link_state_changed',`EXISTS(SELECT 1 FROM nc_payment_link_attempts WHERE id=? AND revision=? AND ${unopened})`,row.id,row.revision,at),...endAttempt(env,row)],
        {actor:'system:payment-links',action:'payment_link.expired',subject:row.id,detail:{link:row.link_id}})
      expired.push(row.id)
    } catch(error) {
      // A refused write changed nothing: the next run looks again, and the payments below are still settled now.
      if(!(error instanceof NectarError))throw error
    }
  }
  // A link with limited uses gets its place back when the page's hour is over, inside the buyer's day.
  const over=`(expires_at<=? OR EXISTS(SELECT 1 FROM nc_payment_links l WHERE l.id=link_id AND ${closedLink('l')}))`
  const candidates=await all(env,`SELECT *,NOT ${over} AS returnable FROM nc_payment_link_attempts WHERE (${over} OR created_at<=? AND EXISTS(SELECT 1 FROM nc_payment_links l WHERE l.id=link_id AND l.max_uses IS NOT NULL)) AND status='open'
    AND customer_id IS NULL AND payment_id IS NULL AND proof_json IS NULL AND session_ref IS NOT NULL ORDER BY random() LIMIT 20`,at,at,at-LIMITED_PAGE_LIFE)
  for(const row of candidates) {
    const link=await one(env,'SELECT * FROM nc_payment_links WHERE id=?',row.link_id)
    if(!link)continue
    try {
      const terms=linkTerms(link),livemode=modeOf(terms)==='live',{stripe}=await paymentLinkStripe(env,link.account_ref,terms)
      const definitive=terms.kind==='one_time'?await expiredPaymentLinkPayment(stripe,link,row):await expiredHostedSetup(stripe,{id:row.id,customerRef:row.customer_ref,sessionRef:row.session_ref,method:'card',livemode})
      if(!definitive)continue
      await commit(env,[guard(env,'payment_link_state_changed',"EXISTS(SELECT 1 FROM nc_payment_link_attempts WHERE id=? AND revision=? AND status='open' AND customer_id IS NULL AND payment_id IS NULL AND proof_json IS NULL)",row.id,row.revision),
        ...endAttempt(env,row,!!row.returnable)],
        {actor:'system:payment-links',action:'payment_link.expired',subject:row.id,detail:{link:link.id,providerConfirmed:true}})
      expired.push(row.id)
    } catch {
      // A read failure or concurrent financial write leaves the original claim.
    }
  }
  // The saved key reads one mode only, so checkouts of the other mode never crowd out a payment it can read.
  const {mode}=await currentLinkMode(env)
  for(const row of await all(env,`SELECT * FROM nc_payment_link_attempts WHERE ${unsettled}
    ORDER BY (SELECT json_extract(l.terms_json,'$.livemode') IS ? FROM nc_payment_links l WHERE l.id=link_id) DESC,random() LIMIT 10`,mode==='live'?1:null)) {
    // Still unpaid, or unreadable just now: the next run asks again.
    try{await settle(env,row);settled.push(row.id)}catch{ /* keeps the original claim */ }
  }
  const terminal=await all(env,`SELECT a.id FROM nc_payment_link_attempts a WHERE a.status='expired' AND a.expires_at<=?
    AND a.customer_id IS NULL AND a.subscription_id IS NULL AND a.payment_id IS NULL AND ${noMoney('a')}
    AND (NOT EXISTS(SELECT 1 FROM nc_invoices WHERE id=a.invoice_id) OR EXISTS(SELECT 1 FROM nc_payment_links l WHERE l.id=a.link_id AND ${invoiceLink('l')})) ORDER BY a.expires_at,a.id LIMIT 100`,at)
  for(const row of terminal) {
    await commit(env,[stmt(env,`DELETE FROM nc_payment_link_attempts WHERE id=? AND status='expired' AND customer_id IS NULL AND payment_id IS NULL AND ${noMoney('nc_payment_link_attempts')}`,row.id)],
      {actor:'system:payment-links',action:'payment_link.expired.remove',subject:row.id})
    removed.push(row.id)
  }
  return {expired,settled,removed}
}
