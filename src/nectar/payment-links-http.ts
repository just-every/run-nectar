import { issuePaymentLinkCancellation } from './payment-links-renewals'
import { currentActor } from './actor'
import type { Bindings } from '../auth.server'
import { NectarError, one, parseJson } from './core'
import { Input } from './input'
import { customerText, languages } from './locale'
import { portalHeaders, portalPage } from './portal-page'
import { h, hidden } from './ui/html'
import { modeOf } from './live-payment-links'
import { linkTerms, paymentLinkHasCapacity, requireActivePaymentLink } from './payment-links'
import { attemptCookie, beginPaymentLink, JOIN_SOURCE_FIELDS, newPaymentLinkToken, paymentLinkAttempt, paymentLinkAttemptView, paymentLinkOffer } from './payment-links-state'
import { COMPANY_REFUSED, createPaymentLinkCustomer, CUSTOMER_REFUSED, operatePaymentLink } from './payment-links-provider'
import { releaseReason } from './payment-links-payment'
import { allowLaterCharges, laterCharges, laterChargesPart } from './payment-links-allow'
import { startChooser } from './payment-links-start'
import { pricingTablePath, pricingTableResponse } from './pricing-table-http'
import { standingState, withdrawSignupStanding } from './standing-collection'
import { standingSection } from './standing-page'

export async function paymentLinksResponse(request: Request, env: Bindings): Promise<Response|null> {
  const url=new URL(request.url)
  if(!url.pathname.startsWith('/pay-links/'))return null
  if(url.pathname===pricingTablePath)return pricingTableResponse(request,env,url)
  const headers:Record<string,string>={...portalHeaders,'referrer-policy':'strict-origin',
    'content-security-policy':"default-src 'none'; style-src 'self'; font-src 'self'; form-action 'self' https://checkout.stripe.com; frame-ancestors 'none'; base-uri 'none'"}
  let language: string|null=null
  const json=request.headers.get('accept')?.includes('application/json')||request.headers.get('content-type')?.startsWith('application/json')
  try {
    const origin=new URL(env.AUTH_ORIGIN).origin
    if(url.origin!==origin)throw new NectarError('forbidden',403)
    if(!['GET','HEAD','POST'].includes(request.method))return new Response(null,{status:405,headers:{...headers,allow:'GET, HEAD, POST'}})
    if(request.method==='POST'&&request.headers.get('origin')!==origin)throw new NectarError('forbidden',403)
    const attemptPath=url.pathname.match(/^\/pay-links\/attempts\/([\w-]+)(?:\/(continue|reconcile|finish|cancellation|stop-charges|allow))?$/)
    if(attemptPath) {
      const [,id,operation]=attemptPath
      const row=await paymentLinkAttempt(env,request,id);language=row.language
      if(request.method==='POST') {
        if(!operation)throw new NectarError('not_found',404)
        const input=await Input.from(request);input.only(['confirm']);if(!input.flag('confirm'))throw new NectarError('payment_link_confirmation_required')
        const source=await one(env,'SELECT * FROM nc_payment_links WHERE id=?',row.link_id)
        if(!source)throw new NectarError('payment_link_unavailable',404)
        if(operation==='cancellation'){
          const result=await issuePaymentLinkCancellation(env,source,row)
          return json?Response.json(result,{headers}):new Response(null,{status:303,headers:{...headers,location:result.cancelUrl}})
        }
        if(operation==='stop-charges'){
          const result=await withdrawSignupStanding(env,row)
          return json?Response.json(result,{headers}):new Response(null,{status:303,headers:{...headers,location:`/pay-links/attempts/${id}`}})
        }
        if(operation==='allow'){
          const result=await allowLaterCharges(env,source,row)
          return json?Response.json(result,{headers}):new Response(null,{status:303,headers:{...headers,location:`/pay-links/attempts/${id}`}})
        }
        const link=linkTerms(source).kind==='one_time'&&['open','captured','recording_invoice','complete'].includes(row.status)&&operation!=='continue'?source:await requireActivePaymentLink(env,row.link_id)
        const result=await operatePaymentLink(env,link,row,origin,operation as 'continue'|'reconcile'|'finish')
        if(json)return Response.json(result,{headers})
        return new Response(null,{status:303,headers:{...headers,location:'url' in result?String(result.url):`/pay-links/attempts/${id}`}})
      }
      if(operation)throw new NectarError('not_found',404)
      if(json)return Response.json(paymentLinkAttemptView(row),{headers})
      const L=customerText(language),link=await one(env,'SELECT * FROM nc_payment_links WHERE id=?',row.link_id),oneTime=link&&linkTerms(link).kind==='one_time'
      const complete=row.status==='complete',expired=row.status==='expired',released=releaseReason(row),notCharged=released&&released!=='existing_customer',consent=parseJson<Record<string,any>>(row.consent_json,{})
      const receipt=row.payment_id?await one(env,'SELECT r.number,p.amount_cents,p.received_on FROM nc_payment_receipts r JOIN nc_payments p ON p.id=r.payment_id JOIN nc_payment_link_attributions n ON n.payment_id=p.id AND n.customer_id=p.customer_id WHERE p.id=? AND n.id=?',row.payment_id,row.id):null
      const standing=complete&&row.subscription_id?await standingState(env,row.subscription_id):null
      const action=row.status==='customer_ready'?'continue':['creating_customer','creating_checkout','updating_default'].includes(row.status)?'reconcile':'finish'
      const response=portalPage(L.t(oneTime?'paymentLink.oneTime.heading':'paymentLink.heading'),h`<header><h1>${L.t(oneTime?'paymentLink.oneTime.heading':'paymentLink.heading')}</h1><p>${link?.name}</p>${link&&modeOf(linkTerms(link))==='test'?h`<p><strong>${L.t('paymentLink.testMode')}</strong></p>`:''}</header><section class="card"${complete&&row.order_id?h` data-order-id="${row.order_id}"`:null}><h2>${L.t(complete?(oneTime?'paymentLink.oneTime.complete':'paymentLink.complete'):oneTime&&row.payment_id?'paymentLink.oneTime.recording':notCharged?'paymentLink.oneTime.notCharged':released?'paymentLink.known':expired?'paymentLink.expired':oneTime?'paymentLink.oneTime.pending':'paymentLink.pending')}</h2>${released?h`<p>${L.t(released==='existing_customer'?'paymentLink.knownBody':released==='invoice_changed'||released==='already_paid'&&linkTerms(link!).invoice?'paymentLink.invoice.closed':released==='already_paid'?'paymentLink.oneTime.alreadyPaid':'paymentLink.oneTime.released')}</p>`:''}${complete||receipt?h`<dl><dt>${L.t(oneTime?'paymentLink.oneTime.total':consent.yearly?'paymentLink.yearlyTotal':'paymentLink.monthlyTotal')}</dt><dd>${L.money(consent.monthlyTotal)}</dd>${receipt?h`<dt>${L.t('paymentLink.receipt')}</dt><dd>${receipt.number}</dd><dt>${L.t('portal.payment')}</dt><dd>${L.money(receipt.amount_cents)} · ${L.day(receipt.received_on)}</dd>`:''}${complete&&!oneTime?h`<dt>${L.t('paymentLink.starts')}</dt><dd>${L.day(row.start_date)}</dd>`:''}${!oneTime&&consent.termEnd?h`<dt>${L.t('paymentLink.termEnd')}</dt><dd>${L.day(consent.termEnd)}</dd>`:''}${row.trial_end?h`<dt>${L.t('paymentLink.trialEnds')}</dt><dd>${L.day(row.trial_end)}</dd>`:''}</dl>`:''}${standing?standingSection(standing,L,`/pay-links/attempts/${id}/stop-charges`):h`<p>${L.t(oneTime?'paymentLink.oneTime.noRecurring':consent.charges?'paymentLink.standing.noDebit':'paymentLink.noDebit')}</p>`}
        ${!complete&&!expired?h`<form method="post" action="/pay-links/attempts/${id}/${action}">${hidden('confirm','true')}<button>${L.t(action==='reconcile'?'paymentLink.reconcile':action==='continue'?'paymentLink.continue':'paymentLink.finish')}</button></form>${row.status==='open'?h`<form method="post" action="/pay-links/attempts/${id}/continue">${hidden('confirm','true')}<button>${L.t('paymentLink.continue')}</button></form>`:''}`:''}
      ${standing||consent.charges?'':laterChargesPart(L,row,await laterCharges(env,row))}
      ${complete&&!oneTime?h`<form method="post" action="/pay-links/attempts/${id}/cancellation">${hidden('confirm','true')}<button>${L.t('paymentLink.manage')}</button></form>`:''}</section>`,{lang:L.tag,style:'/portal/theme.css'})
      return new Response(request.method==='HEAD'?null:response.body,{headers:{...Object.fromEntries(response.headers),...headers}})
    }
    const match=url.pathname.match(/^\/pay-links\/([\w-]+)(?:\/(start))?$/)
    if(!match)throw new NectarError('not_found',404)
    const link=await requireActivePaymentLink(env,match[1])
    if(request.method==='POST') {
      if(!match[2])throw new NectarError('not_found',404)
      const input=await Input.from(request)
      const actor=request.headers.has('authorization')?await currentActor(env,request):null
      const created=await beginPaymentLink(env,link,input,actor);language=created.row.language
      // Cookie custody survives either lost provider response. Only this initial
      // invocation creates the provider customer; recovery is always GET-only.
      let result:Record<string,unknown>=paymentLinkAttemptView(created.row)
      try {
        if(!created.replayed) {
          const ready=await createPaymentLinkCustomer(env,link,created.row)
          result=await operatePaymentLink(env,link,ready,origin,'continue')
        }
      } catch(error) {
        // A refused customer leaves no attempt to return to.
        if(error instanceof NectarError&&[CUSTOMER_REFUSED,COMPANY_REFUSED].includes(error.code))throw error
        result={...result,status:'uncertain',error:error instanceof NectarError?error.code:'payment_link_uncertain'}
      }
      headers['set-cookie']=attemptCookie(created.row.id,created.token,url.protocol==='https:')
      if(json)return Response.json({...result,returnPath:`/pay-links/attempts/${created.row.id}`},{status:201,headers})
      return new Response(null,{status:303,headers:{...headers,location:typeof result.url==='string'?result.url:`/pay-links/attempts/${created.row.id}`}})
    }
    if(match[2])throw new NectarError('not_found',404)
    language=url.searchParams.get('language')??'en'
    const offer=await paymentLinkOffer(env,link,language,{quantity:Input.of({quantity:url.searchParams.get('quantity')}).integer('quantity',{min:1,max:1000000,optional:true}),start:url.searchParams.get('start'),renews:url.searchParams.get('renews')}),seats=offer.terms.seats,quantity=offer.terms.items[0]?.quantity,L=customerText(offer.language),oneTime=offer.terms.kind==='one_time',invoice=offer.terms.invoice,charges=offer.wording.charges
    if(!paymentLinkHasCapacity(link))throw new NectarError('payment_link_exhausted',409)
    const attemptToken=newPaymentLinkToken()
    // The source the join link carried goes forward with the visitor's start; nothing else from the query does.
    const carried=h`${JOIN_SOURCE_FIELDS.map(field=>url.searchParams.get(field)?hidden(field,url.searchParams.get(field)!.slice(0,100)):'')}`
    const within=offer.terms.startWithinDays,started=h`${carried}${within?hidden('start',offer.start):''}`,seated=seats?hidden('quantity',String(quantity)):''
    if(json)return Response.json({id:link.id,name:link.name,mode:modeOf(offer.terms),terms:offer.terms,start:offer.start,...(within?{startWithinDays:within}:{}),trialEnd:offer.trialEnd,...(offer.wording.charges?{automaticCharges:offer.wording.charges.text}:{}),language:offer.language,offerHash:offer.hash,attemptToken},{headers})
    const response=portalPage(L.t(invoice?'paymentLink.oneTime.heading':'paymentLink.heading'),h`<header><h1>${link.name}</h1><p>${offer.terms.merchant}</p>${modeOf(offer.terms)==='test'?h`<p><strong>${L.t('paymentLink.testMode')}</strong></p>`:''}</header>
      <form method="get"><label>${L.t('paymentLink.language')}<select name="language">${languages().map(locale=>h`<option value="${locale.value}"${locale.value===L.tag?' selected':''}>${locale.label}</option>`)}</select></label>${started}${seated}<button>${L.t('paymentLink.chooseLanguage')}</button></form>
      <section class="card"><h2>${L.t('paymentLink.termsHeading')}</h2>${oneTime?h`<p>${offer.terms.oneTime!.description}</p>`:h`<ul>${offer.terms.items.map(item=>h`<li>${item.description} · ${item.quantity} × ${L.amount(item.unitAmount)} · ${L.t(item.timing==='advance'?'paymentLink.advance':'paymentLink.arrears')}</li>`)}</ul>`}
      ${seats?h`<form method="get">${hidden('language',L.tag)}${started}<p><label>${L.t('paymentLink.seats',{min:seats.min,max:seats.max})}<input name="quantity" type="number" required min="${seats.min}" max="${seats.max}" value="${quantity}"></label></p><button>${L.t('paymentLink.updateSeats')}</button></form>`:''}
      ${invoice?h`<dl><dt>${L.t('paymentLink.oneTime.total')}</dt><dd>${L.money(offer.terms.totalCents)}</dd></dl>`:h`<dl><dt>${L.t(oneTime?'paymentLink.oneTime.subtotal':offer.terms.yearly?'paymentLink.yearlySubtotal':'paymentLink.monthlySubtotal')}</dt><dd>${L.money(offer.terms.subtotalCents)}</dd><dt>${L.t(oneTime?'paymentLink.oneTime.tax':offer.terms.yearly?'paymentLink.yearlyTax':'paymentLink.tax')}</dt><dd>${L.money(offer.terms.taxCents)}</dd><dt>${L.t(oneTime?'paymentLink.oneTime.total':offer.terms.yearly?'paymentLink.yearlyTotal':'paymentLink.monthlyTotal')}</dt><dd>${L.money(offer.terms.totalCents)}</dd><dt>${L.t(charges?'paymentLink.standing.today':'paymentLink.today')}</dt><dd>${L.money(oneTime?offer.terms.totalCents:0)}</dd><dt>${L.t('paymentLink.starts')}</dt><dd>${L.day(offer.start)}</dd>${offer.termEnd?h`<dt>${L.t('paymentLink.termEnd')}</dt><dd>${L.day(offer.termEnd)}</dd><dt>${L.t('paymentLink.renewal')}</dt><dd>${L.t(offer.terms.renewal?.auto_renew?'paymentLink.renews':'paymentLink.ends',{months:offer.terms.renewal?.months,percent:L.percent(offer.terms.renewal?.uplift_percent??'0'),days:offer.terms.renewal?.notice_days})}</dd>`:''}${offer.trialEnd?h`<dt>${L.t('paymentLink.trialEnds')}</dt><dd>${L.day(offer.trialEnd)}. ${L.t('paymentLink.trialCancel',{date:L.day(offer.trialEnd)})}</dd>`:''}</dl><p>${L.t('paymentLink.taxPolicy',{jurisdiction:offer.terms.tax.jurisdiction,rate:L.percent(offer.terms.tax.rate)})}</p>`}
      ${offer.terms.promotion?h`<p>${L.t('paymentLink.promotion',{code:offer.terms.promotion.code,value:offer.terms.promotion.kind==='percent'?`${L.percent(offer.terms.promotion.value)}%`:L.amount(offer.terms.promotion.value),duration:L.t(`paymentLink.promotion.${offer.terms.promotion.duration}`,{months:offer.terms.promotion.months}),products:offer.terms.items.filter(item=>!parseJson<string[]>(offer.terms.promotion!.products_json,[]).length||parseJson<string[]>(offer.terms.promotion!.products_json,[]).includes(item.product)).map(item=>item.description).join(', ')})}</p>`:''}
      ${startChooser(L,{within,today:offer.today,start:offer.start},h`${carried}${seated}`)}
      <p>${offer.wording.terms}</p><p>${offer.wording.noDebit}</p>
      <form method="post" action="/pay-links/${link.id}/start">${hidden('language',L.tag)}${hidden('offer_hash',offer.hash)}${hidden('attempt_token',attemptToken)}${seats?h`${hidden('quantity',String(quantity))}<p><strong>${L.t('paymentLink.seatsChosen',{quantity,total:L.money(offer.terms.totalCents)})}</strong></p>`:''}${invoice?carried:h`${started}<p><label>${L.t('paymentLink.name')}<input name="name" required maxlength="160" autocomplete="name"></label></p><p><label>${L.t('paymentLink.email')}<input name="billing_email" type="email" required maxlength="200" autocomplete="email"></label></p><p><label>${L.t('paymentLink.address')}<textarea name="address" required maxlength="400" autocomplete="street-address"></textarea></label></p>`}
      <p><label><input type="checkbox" name="confirm" required> ${L.t(oneTime?'paymentLink.oneTime.pay':'paymentLink.save')}</label></p>${invoice?'':oneTime?h`<p><label><input type="checkbox" name="repeat"> ${L.t('paymentLink.oneTime.repeat')}</label></p>`:charges?h`<p><strong>${L.t('paymentLink.standing.heading')}</strong></p><p><label><input type="checkbox" name="automatic_charges" required> ${charges.text}</label></p>`:h`<p><label><input type="checkbox" name="make_default"> ${L.t('paymentLink.default')}</label></p>`}<button>${L.t('paymentLink.continue')}</button></form></section>`,{lang:L.tag,name:offer.terms.merchant,style:'/portal/theme.css'})
    return new Response(request.method==='HEAD'?null:response.body,{headers:{...Object.fromEntries(response.headers),...headers}})
  } catch(error) {
    const known=error instanceof NectarError
    const status=known?error.status:503
    if(json)return Response.json({error:known?error.code:'payment_link_uncertain'},{status,headers})
    // The buyer's own page says what became of a second signup.
    if(known&&error.code==='payment_link_existing_customer')return new Response(null,{status:303,headers:{...headers,location:url.pathname.replace(/\/\w+$/,'')}})
    const L=customerText([401,403,404].includes(status)?null:language)
    const [title,body]=(known&&error.code===CUSTOMER_REFUSED?['paymentLink.refused','paymentLink.refusedBody']:['paymentLink.unavailable','paymentLink.unavailableBody']).map(key=>L.t(key))
    const response=portalPage(title!,h`<h1>${title}</h1><p>${body}</p>`,{lang:L.tag,status,style:'/portal/theme.css'})
    return new Response(request.method==='HEAD'?null:response.body,{status,headers:{...Object.fromEntries(response.headers),...headers}})
  }
}
