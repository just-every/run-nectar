// Bounded housekeeping reads the provider. Its one write there closes a live
// checkout page after live links are turned off. Anonymous data is removed after
// a definitively expired checkout, never by assuming an unknown payment failed.
// A buyer who pays and never comes back is settled here from the same evidence.
// Unresolved claims keep capacity and the evidence needed to reconcile.
import type { Bindings } from '../auth.server'
import { clockInstant } from './clock'
import { all, commit, guard, NectarError, newId, one, stmt, type Row } from './core'
import { linkModeSql, modeOf, retireLiveLinks } from './live-payment-links'
import { linkTerms } from './payment-links'
import { expiredPaymentLinkPayment } from './payment-links-payment'
import { paymentLinkStripe } from './payment-links-stripe'
import { expiredHostedSetup } from './payments/hosted-setup'

/** Records a one-time payment without its buyer, by the same checks the buyer's return makes. */
async function settle(env:Bindings,row:Row) {
  const link=await one(env,'SELECT * FROM nc_payment_links WHERE id=?',row.link_id)
  if(!link||linkTerms(link).kind!=='one_time')return
  const {operatePaymentLink}=await import('./payment-links-provider')
  await operatePaymentLink(env,link,row,new URL(env.AUTH_ORIGIN).origin,'finish')
}
const unsettled=`status IN ('open','captured','recording_invoice') AND invoice_id IS NOT NULL AND session_ref IS NOT NULL
  AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=nc_payment_link_attempts.id)`
/** Before a payment event is applied: the buyer may have paid and never returned. */
export async function settlePaymentLinkCustomer(env:Bindings,account:string,customer:string) {
  for(let tries=0;customer&&tries<3;tries++) {
    const row=await one(env,`SELECT * FROM nc_payment_link_attempts WHERE customer_ref=? AND ${unsettled}
      AND EXISTS(SELECT 1 FROM nc_payment_links l WHERE l.id=link_id AND l.account_ref=?)`,customer,account)
    if(!row)return
    try{return await settle(env,row)}catch(error){
      // The buyer's own return can record the same payment first. Read again.
      if(!(error instanceof NectarError&&error.code==='payment_link_state_changed'&&tries<2))throw error
    }
  }
}

/** Closes the open live pages no switch covers any more, before the slower reads that account for them. */
async function closePages(env:Bindings,at:number) {
  const open=await all(env,`SELECT a.session_ref,l.* FROM nc_payment_link_attempts a JOIN nc_payment_links l ON l.id=a.link_id WHERE a.status='open' AND a.expires_at>? AND a.session_ref IS NOT NULL
    AND NOT ${linkModeSql('l')} ORDER BY random() LIMIT 200`,at)
  for(const account of new Set(open.map(row=>row.account_ref))) {
    const pages=open.filter(row=>row.account_ref===account)
    // An unreadable provider leaves the pages for the next run.
    const client=await paymentLinkStripe(env,account,linkTerms(pages[0]!)).catch(()=>null)
    // Already paid or expired pages refuse this; the read of each attempt decides.
    while(client&&pages.length)await Promise.all(pages.splice(0,6).map(row=>client.stripe(`/checkout/sessions/${encodeURIComponent(row.session_ref)}/expire`,new URLSearchParams()).catch(()=>undefined)))
  }
}

export async function expirePaymentLinkAttempts(env:Bindings) {
  await retireLiveLinks(env)
  const at=clockInstant(env),expired:string[]=[],settled:string[]=[],removed:string[]=[]
  await closePages(env,at)
  const candidates=await all(env,`SELECT * FROM nc_payment_link_attempts WHERE (expires_at<=? OR EXISTS(SELECT 1 FROM nc_payment_links l WHERE l.id=link_id AND NOT ${linkModeSql('l')})) AND status='open'
    AND customer_id IS NULL AND payment_id IS NULL AND proof_json IS NULL AND session_ref IS NOT NULL ORDER BY random() LIMIT 20`,at)
  for(const row of candidates) {
    const link=await one(env,'SELECT * FROM nc_payment_links WHERE id=?',row.link_id)
    if(!link)continue
    try {
      const terms=linkTerms(link),livemode=modeOf(terms)==='live',{stripe}=await paymentLinkStripe(env,link.account_ref,terms)
      const definitive=terms.kind==='one_time'?await expiredPaymentLinkPayment(stripe,link,row):await expiredHostedSetup(stripe,{id:row.id,customerRef:row.customer_ref,sessionRef:row.session_ref,method:'card',livemode})
      if(!definitive)continue
      await commit(env,[guard(env,'payment_link_state_changed',"EXISTS(SELECT 1 FROM nc_payment_link_attempts WHERE id=? AND revision=? AND status='open' AND customer_id IS NULL AND payment_id IS NULL AND proof_json IS NULL)",row.id,row.revision),
        guard(env,'payment_link_state_changed','EXISTS(SELECT 1 FROM nc_payment_links WHERE id=? AND reserved_count>0)',link.id),
        stmt(env,"UPDATE nc_payment_link_attempts SET status='expired',name='',billing_email='',address='',consent_json='{}',token_hash=NULL,customer_ref=NULL,session_ref=NULL,method_json=NULL,revision=? WHERE id=?",newId(),row.id),
        stmt(env,'UPDATE nc_payment_links SET reserved_count=reserved_count-1 WHERE id=?',link.id)],
        {actor:'system:payment-links',action:'payment_link.expired',subject:row.id,detail:{link:link.id,providerConfirmed:true}})
      expired.push(row.id)
    } catch {
      // A read failure or concurrent financial write leaves the original claim.
    }
  }
  for(const row of await all(env,`SELECT * FROM nc_payment_link_attempts WHERE ${unsettled} ORDER BY random() LIMIT 10`)) {
    // Still unpaid, or unreadable just now: the next run asks again.
    try{await settle(env,row);settled.push(row.id)}catch{ /* keeps the original claim */ }
  }
  const terminal=await all(env,`SELECT a.id FROM nc_payment_link_attempts a WHERE a.status='expired' AND a.expires_at<=?
    AND a.customer_id IS NULL AND a.subscription_id IS NULL AND a.payment_id IS NULL AND a.proof_json IS NULL
    AND NOT EXISTS(SELECT 1 FROM nc_invoices WHERE id=a.invoice_id) ORDER BY a.expires_at,a.id LIMIT 100`,at)
  for(const row of terminal) {
    await commit(env,[stmt(env,"DELETE FROM nc_payment_link_attempts WHERE id=? AND status='expired' AND customer_id IS NULL AND payment_id IS NULL AND proof_json IS NULL",row.id)],
      {actor:'system:payment-links',action:'payment_link.expired.remove',subject:row.id})
    removed.push(row.id)
  }
  return {expired,settled,removed}
}
