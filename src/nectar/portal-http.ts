import { invoicePartialResponse } from './invoice-partial-payment-http'
import { invoicePartialPage } from './invoice-partial-payment-page'
import { transferInstructionFacts } from './transfer-instruction-presentation'
import { confirmPortalUpgrade, portalChangePreview, portalChangePreviewPage } from './portal-change-preview'
import { portalWinbackData, portalWinbackPage, operatePortalWinback } from './portal-winback'
import { portalRenewalData, portalRenewalPage, operatePortalRenewal } from './portal-renewal'
import { portalChangesPage } from './portal-change-page'
import { portalChangeData, requestPortalChange } from './portal-change-requests'
import { customerPortalMethodActions, operatePortalMethodAction } from './portal-method-actions'
import { resolveSetupReturn, clearSetupReturnCookie } from './hosted-setup-return'
import { operateHostedSetup } from './hosted-setup'
import { hostedSetupPage } from './hosted-setup-page'
import { customerLineFacts } from './customer-invoice'
import { invoicePdf, invoiceReceiptPdf } from './invoice-pdf'
import { customerTaxLines } from './invoice-tax-facts'
import { readCustomerInvoiceReceipts } from './payment-receipts'
import { requestPortalPrepaidRefund } from './prepaid-refund-intake'
import { portalTopupPage } from './portal-prepaid-topups'
import { portalPrepaidTopupAuthorization, acceptPrepaidTopupAuthorization, revokePortalPrepaidTopupAuthorization } from './prepaid-topup-authorization'
import { portalPrepaidData, portalPrepaidSource, portalPrepaidPage, portalPrepaidSourcePage, portalPrepaidCsv } from './portal-prepaid'
import { operatorAuth, type Bindings } from '../auth.server'
import { admitted, baseOwnerClaim } from '../base/setup-state'
import branding from '../branding.json'
import { requireBusiness } from './business'
import { plainMoney } from './decimal'
import { insist, NectarError, one } from './core'
import { customerSession, portalSignInLink, redeemPortalSignIn, requestPortalSignIn } from './portal-session'
import { portalData } from './portal-data'
import { invoiceDisputesPage, requestInvoiceDispute } from './portal-disputes'
import { customerText } from './locale'
import { h, type Html } from './ui/html'
import { portalHeaders, portalPage, portalStyle } from './portal-page'
import { Input } from './input'
import { portalUpcomingPage, portalAdjustmentsPage, portalUsageCsv } from './portal-billing-views'
import { portalUpcoming, portalUpcomingSubscriptions } from './portal-upcoming'
import { portalCorrectionsData } from './portal-correction-data'
import { portalProposeCredit, portalCreditProposal, portalCreditProposalPage } from './portal-answer-proposals'
import { portalAnswer, portalAnswersPage } from './portal-answers'
import { customerAnswerInvoice, customerAnswerLine } from './portal-answer-data'
import { portalPrivacy, portalPrivacyRequest } from './portal-privacy'
import { portalUsageAlert, portalUsageAlerts, savePortalUsageAlert } from './usage-alerts'
import { portalUsageAlertsPage } from './portal-usage-alerts-page'

const signInPath = '/portal/sign-in'
const confirmPath = `${signInPath}/confirm`
const publicPortalText = () => customerText('locale' in branding ? branding.locale : undefined)

function portalMerchant(env: Bindings, origin: string) {
  return one<{ name: string; email: string }>(env, `SELECT COALESCE(NULLIF(p.brand_name, ''), b.legal_name) AS name, b.billing_email AS email
    FROM nc_business b JOIN nc_portal_policy p ON p.singleton = 1
    WHERE b.singleton = 1 AND EXISTS (SELECT 1 FROM json_each(p.hosts_json) WHERE value = ?)`, origin)
}

function portalSignInForm(L: ReturnType<typeof customerText>) {
  return h`<form class="card" method="post" action="${signInPath}">
    <p><label for="billing-email">${L.t('portal.signIn.email')}</label><br><input id="billing-email" name="email" type="email" autocomplete="email" maxlength="200" required></p>
    <button>${L.t('portal.signIn.send')}</button>
  </form>`
}

function portalSignInDocument(request: Request, L: ReturnType<typeof customerText>, title: string, body: Html, status: number, name?: string) {
  const response = portalPage(title, h`<header><h1>${title}</h1></header>${body}`, { lang: L.tag, status, name })
  // Native forms need an origin-only referrer to submit with an Origin header.
  response.headers.set('referrer-policy', 'strict-origin')
  response.headers.set('content-security-policy', "default-src 'none'; style-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
  return request.method === 'HEAD' ? new Response(null, { status, headers: response.headers }) : response
}

export async function billingHomeResponse(request: Request, env: Bindings, publicEmail: unknown): Promise<Response | null> {
  if (new URL(request.url).pathname !== '/' || !['GET', 'HEAD'].includes(request.method) || !admitted(request, env.AUTH_ORIGIN)) return null
  if (!await baseOwnerClaim(env.DB)) return null
  const merchant = await portalMerchant(env, env.AUTH_ORIGIN)
  if (!merchant) return null
  if (request.headers.has('cookie') && await operatorAuth(env).getSession(request)) {
    return new Response(null, { status: 303, headers: { ...portalHeaders, location: '/app' } })
  }
  const L = publicPortalText()
  return portalSignInDocument(request, L, L.t('portal.signIn.heading'), h`${portalSignInForm(L)}
    ${merchant.email && merchant.email === publicEmail ? h`<p><a href="mailto:${encodeURIComponent(merchant.email).replace('%40', '@')}">${L.t('portal.signIn.help', { email: merchant.email })}</a></p>` : ''}
    <p><a href="/signin?returnTo=%2Fapp">${L.t('portal.signIn.staff')}</a></p>`, 200, merchant.name)
}

async function portalSignInResponse(request: Request, env: Bindings, url: URL, execution: ExecutionContext) {
  let L = publicPortalText()
  const page = (title: string, body: Html, status = 200, name?: string) => portalSignInDocument(request, L, title, body, status, name)
  const allow = url.pathname === '/portal' ? 'GET, HEAD' : 'GET, HEAD, POST'
  if (!allow.split(', ').includes(request.method)) return new Response(null, { status: 405, headers: { ...portalHeaders, allow } })
  try {
    if (request.method === 'POST') insist(request.headers.get('origin') === url.origin, 'forbidden', 403)
    if (url.pathname === confirmPath) {
      if (request.method === 'POST') {
        insist(!url.search, 'unexpected_input')
        const input = await Input.from(request)
        input.only(['token'])
        const location = await redeemPortalSignIn(env, url.origin, input.text('token', { max: 43 }))
        return new Response(null, { status: 303, headers: { ...portalHeaders, location } })
      }
      const tokens = url.searchParams.getAll('token')
      insist(tokens.length === 1 && [...url.searchParams.keys()].length === 1, 'invalid_portal_sign_in', 401)
      const link = await portalSignInLink(env, url.origin, tokens[0])
      L = customerText(link.language)
      return page(L.t('portal.signIn.heading'), h`<form class="card" method="post" action="${confirmPath}">
        <input type="hidden" name="token" value="${tokens[0]}"><button>${L.t('portal.signIn.confirm')}</button>
      </form>`)
    }
    if (request.method === 'POST') {
      insist(!url.search, 'unexpected_input')
      const input = await Input.from(request)
      input.only(['email'])
      const email = input.text('email').toLowerCase()
      insist(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 'invalid_email')
      await requestPortalSignIn(env, url.origin, email, execution)
      return page(L.t('portal.signIn.sent'), h`<p role="status">${L.t('portal.signIn.sent.body')}</p>`, 202)
    }
    const merchant = admitted(request, url.origin) ? await portalMerchant(env, url.origin) : null
    return page(L.t('portal.signIn.heading'), portalSignInForm(L), url.pathname === '/portal' ? 401 : 200, merchant?.name)
  } catch (error) {
    if (!(error instanceof NectarError)) throw error
    const message = error.status === 401 ? 'portal.signIn.expired' : 'portal.signIn.unavailable'
    return page(L.t('portal.signIn.heading'), h`<p>${L.t(message)}</p><p><a href="${signInPath}">${L.t('portal.signIn.startOver')}</a></p>`, error.status)
  }
}

export async function portalResponse(request: Request, env: Bindings, execution: ExecutionContext): Promise<Response | null> {
  const url = new URL(request.url)
  if (url.pathname !== '/portal' && !url.pathname.startsWith('/portal/')) return null
  if (url.pathname === signInPath || url.pathname === confirmPath || (url.pathname === '/portal' && !url.search)) return portalSignInResponse(request, env, url, execution)
  const disputeInvoice = url.pathname.match(/^\/portal\/invoices\/([\w-]+)\/disputes$/)?.[1]
  const headers: Record<string,string> = {...portalHeaders}
  const changePost = ['/portal/change.preview', '/portal/change.request', '/portal/change.confirm'].includes(url.pathname)
  let language: string | null = null
  const usageAlerts = url.pathname.match(/^\/portal\/usage-alerts(?:\/([\w-]+))?$/)
  // Public stylesheet for refusal pages has no customer or merchant data.
  if (url.pathname === '/portal/theme.css' && !url.search) return ['GET','HEAD'].includes(request.method) ? portalStyle() : new Response(null, { status: 405, headers: { ...headers, allow: 'GET, HEAD' } })
  if (url.pathname === '/portal/change.confirm' && request.method !== 'POST') return new Response(null, { status: 405, headers: { ...headers, allow: 'POST' } })
  if (!['GET','HEAD'].includes(request.method) && !((usageAlerts || disputeInvoice || changePost || /^\/portal\/(?:renewal|return)\/[\w-]+$/.test(url.pathname) || ['/portal/invoice-payment/schedule','/portal/invoice-payment/withdraw','/portal/invoice-payment/start','/portal/invoice-payment/check','/portal/payment-methods/action','/portal/payment-methods/action/reconcile','/portal/payment-methods/start','/portal/payment-methods/finish','/portal/payment-methods/reconcile','/portal/prepaid-refund.request','/portal/privacy','/portal/answer-proposal','/portal/prepaid-topup.accept','/portal/prepaid-topup.revoke'].includes(url.pathname)) && request.method === 'POST')) {
    if (request.body) await request.arrayBuffer()
    return new Response(null, { status: 405, headers: { ...headers, allow: 'GET, HEAD' } })
  }
  try {
    if(url.pathname.startsWith('/portal/invoice-payment/'))return await invoicePartialResponse(request,env)
    const isSetup=url.pathname.startsWith('/portal/payment-methods')
    const returned=isSetup && (!url.searchParams.has('session') || url.pathname.endsWith('/finish') || url.pathname.endsWith('/reconcile'))?await resolveSetupReturn(env,request):null
    const session = url.searchParams.has('session')?await customerSession(env, request):returned?.session??await customerSession(env,request)
    language = session.language
    if (usageAlerts) {
      const id = usageAlerts[1], token = url.searchParams.get('session')!
      const link = (path: string) => `${path}?session=${encodeURIComponent(token)}`
      if (request.method === 'POST') {
        if (request.headers.get('origin') !== session.origin) throw new NectarError('forbidden', 403)
        const result = await savePortalUsageAlert(env, session, await Input.from(request), id)
        if (request.headers.get('content-type')?.startsWith('application/json')) return Response.json(result, { headers })
        return new Response(null, { status: 303, headers: { ...headers, location: link(`/portal/usage-alerts/${result.id}`) } })
      }
      if (request.headers.get('accept')?.includes('application/json')) {
        const data = id ? await portalUsageAlert(env, session, id) : await portalUsageAlerts(env, session)
        const response = Response.json(data, { headers })
        return request.method === 'HEAD' ? new Response(null, { headers: response.headers }) : response
      }
      const L = customerText(language, session.currency)
      const [business, brand] = await Promise.all([
        requireBusiness(env),
        one(env, 'SELECT brand_name FROM nc_portal_policy WHERE singleton=1'),
      ])
      const body = await portalUsageAlertsPage(env, session, link, business.timezone, id)
      const response = portalPage(L.t('portal.usageAlerts.heading'), body, {
        lang: L.tag, name: brand?.brand_name || business.legal_name, style: link('/portal/theme.css'),
      })
      return new Response(request.method === 'HEAD' ? null : response.body, { headers: { ...Object.fromEntries(response.headers), ...headers,
        'referrer-policy': 'strict-origin', 'content-security-policy': `default-src 'none'; style-src 'self'; form-action 'self'; frame-ancestors ${session.audience === 'embedded' ? session.parent : "'none'"}; base-uri 'none'`,
      } })
    }
    if (disputeInvoice && request.method === 'POST') {
      if (request.headers.get('origin') !== session.origin) throw new NectarError('forbidden',403)
      const result = await requestInvoiceDispute(env,session,disputeInvoice,await Input.from(request))
      if (request.headers.get('content-type')?.startsWith('application/json')) return Response.json(result,{headers})
      const token = encodeURIComponent(url.searchParams.get('session')!)
      return new Response(null,{status:303,headers:{...headers,location:`/portal/invoices/${disputeInvoice}?session=${token}`}})
    }
    const renewal = url.pathname.match(/^\/portal\/(renewal|return)\/([\w-]+)$/)
    if (renewal) {
      const returning=renewal[1]==='return',subscription=renewal[2],token=url.searchParams.get('session')!
      const link=(path:string)=>`${path}?session=${encodeURIComponent(token)}`
      if(request.method==='POST') {
        const result=await (returning?operatePortalWinback:operatePortalRenewal)(env,request,session,subscription,await Input.from(request))
        if(request.headers.get('content-type')?.startsWith('application/json'))return Response.json(result,{headers})
        return new Response(null,{status:303,headers:{...headers,location:link(returning?'/portal/changes':`/portal/renewal/${subscription}`)}})
      }
      if(request.headers.get('accept')?.includes('application/json'))return Response.json(await (returning?portalWinbackData:portalRenewalData)(env,session,subscription),{headers})
      const L=customerText(session.language,session.currency)
      const response=portalPage(L.t(returning?'return.offer.title':'renewal.manage.title'),await (returning?portalWinbackPage:portalRenewalPage)(env,session,subscription,link),{lang:L.tag,style:link('/portal/theme.css')})
      return new Response(request.method==='HEAD'?null:response.body,{headers:{...Object.fromEntries(response.headers),...headers,'referrer-policy':'strict-origin','content-security-policy':`default-src 'none'; style-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors ${session.audience==='embedded'?session.parent:"'none'"}; base-uri 'none'`}})
    }
    if(url.pathname==='/portal/change.preview'&&request.method==='POST') {
      const quote=await portalChangePreview(env,request,session,await Input.from(request))
      if(request.headers.get('content-type')?.startsWith('application/json'))return Response.json(quote,{headers})
      const token=url.searchParams.get('session')!,L=customerText(session.language,session.currency)
      const link = (path: string) => `${path}?session=${encodeURIComponent(token)}`
      const response=portalPage(L.t('portal.change.previewHeading'),portalChangePreviewPage(session,quote,link),{lang:L.tag,style:link('/portal/theme.css')})
      return new Response(response.body,{headers:{...Object.fromEntries(response.headers),
        'referrer-policy': quote.confirmation ? 'strict-origin' : 'no-referrer',
        'content-security-policy':`default-src 'none'; style-src 'self'; font-src 'self'; frame-ancestors ${session.audience==='embedded'?session.parent:"'none'"}; base-uri 'none'; form-action ${quote.confirmation ? "'self'" : "'none'"}`}})
    }
    if (changePost && request.method === 'POST') {
      const operation = url.pathname === '/portal/change.confirm' ? confirmPortalUpgrade : requestPortalChange
      const result = await operation(env, request, session, await Input.from(request))
      if (request.headers.get('content-type')?.startsWith('application/json')) return Response.json(result, { headers })
      return new Response(null, { status: 303, headers: { ...headers, location: `/portal/changes/${result.subscription}?session=${encodeURIComponent(url.searchParams.get('session')!)}` } })
    }
    const changes = url.pathname.match(/^\/portal\/changes(?:\/([\w-]+))?$/)
    if (changes) {
      if (request.headers.get('accept')?.includes('application/json')) return Response.json(await portalChangeData(env, session, changes[1]), { headers })
      const L = customerText(session.language, session.currency), token = url.searchParams.get('session')!
      const link = (path: string) => `${path}?session=${encodeURIComponent(token)}`
      const response = portalPage(L.t('portal.change.heading'), await portalChangesPage(env, session, changes[1], link), { lang: L.tag, style: link('/portal/theme.css') })
      return new Response(request.method === 'HEAD' ? null : response.body, { headers: { ...Object.fromEntries(response.headers), ...headers, 'referrer-policy': 'strict-origin', 'content-security-policy': `default-src 'none'; style-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors ${session.audience === 'embedded' ? session.parent : "'none'"}; base-uri 'none'` } })
    }
    if(url.pathname.startsWith('/portal/payment-methods')&&session.audience!=='hosted')throw new NectarError('forbidden',403)
    if (['/portal/payment-methods/action','/portal/payment-methods/action/reconcile'].includes(url.pathname) && request.method==='POST') {
      if(request.headers.get('origin')!==session.origin)throw new NectarError('forbidden',403)
      const result=await operatePortalMethodAction(env,session,await Input.from(request),url.pathname.endsWith('/reconcile')?'reconcile':'confirm')
      if(request.headers.get('content-type')?.startsWith('application/json'))return Response.json(result,{headers})
      return new Response(null,{status:303,headers:{...headers,location:`/portal/payment-methods?session=${encodeURIComponent(url.searchParams.get('session')!)}`}})
    }
    if(url.pathname==='/portal/payment-methods/actions')return Response.json(await customerPortalMethodActions(env,session),{headers})
    if (['/portal/payment-methods/start','/portal/payment-methods/finish','/portal/payment-methods/reconcile'].includes(url.pathname) && request.method==='POST') {
      if(request.headers.get('origin')!==session.origin)throw new NectarError('forbidden',403)
      const operation=url.pathname.endsWith('/start')?'start':url.pathname.endsWith('/reconcile')?'reconcile':'finish'
      const result=await operateHostedSetup(env,session,await Input.from(request),operation,returned,cookie=>{headers['set-cookie']=cookie})
      if(['complete','failed'].includes(result.status))headers['set-cookie']=clearSetupReturnCookie
      if(request.headers.get('content-type')?.startsWith('application/json'))return Response.json(result,{headers})
      if(['complete','failed'].includes(result.status)&&!url.searchParams.has('session')) {
        const L=customerText(session.language,session.currency)
        const response=portalPage(L.t('checkout.heading'),await hostedSetupPage(env,session,path=>path,result.id),{lang:L.tag,style:'/portal/theme.css'})
        return new Response(response.body,{headers:{...Object.fromEntries(response.headers),...headers,'content-security-policy':"default-src 'none'; style-src 'self'; font-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'"}})
      }
      const local=url.searchParams.has('session')?`/portal/payment-methods?session=${encodeURIComponent(url.searchParams.get('session')!)}`:'/portal/payment-methods'
      return new Response(null,{status:303,headers:{...headers,location:'url' in result?result.url!:local}})
    }
    if(['/portal/prepaid-topup.accept','/portal/prepaid-topup.revoke'].includes(url.pathname)&&request.method==='POST'){
      const input=await Input.from(request)
      const result=url.pathname==='/portal/prepaid-topup.accept'?await acceptPrepaidTopupAuthorization(env,request,input):await revokePortalPrepaidTopupAuthorization(env,request,input)
      if(request.headers.get('content-type')?.startsWith('application/json'))return Response.json(result,{headers})
      return new Response(null,{status:303,headers:{...headers,location:`/portal/prepaid-topups/${result.id}?session=${encodeURIComponent(url.searchParams.get('session')!)}`}})
    }
    if(url.pathname==='/portal/prepaid-refund.request'&&request.method==='POST'){
      const result=await requestPortalPrepaidRefund(env,request,await Input.from(request))
      if(request.headers.get('content-type')?.startsWith('application/json'))return Response.json(result,{headers})
      return new Response(null,{status:303,headers:{...headers,location:`/portal/prepaid?session=${encodeURIComponent(url.searchParams.get('session')!)}`}})
    }
    if(url.pathname==='/portal/payment-methods') {
      const L=customerText(session.language,session.currency),token=url.searchParams.get('session')
      const link=(path:string)=>token?`${path}?session=${encodeURIComponent(token)}`:path
      const body=await hostedSetupPage(env,session,link,returned?.setup??url.searchParams.get('setup')??undefined)
      const response=portalPage(L.t('checkout.heading'),body,{lang:L.tag,style:'/portal/theme.css'})
      return new Response(request.method==='HEAD'?null:response.body,{headers:{...Object.fromEntries(response.headers),...headers,'referrer-policy':'strict-origin','content-security-policy':"default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; form-action 'self' https://checkout.stripe.com; frame-ancestors 'none'; base-uri 'none'"}})
    }
    const topupAuthorization=url.pathname.match(/^\/portal\/prepaid-topups\/([\w-]+)$/)?.[1]
    if(topupAuthorization&&!request.headers.get('accept')?.includes('text/html'))return Response.json(await portalPrepaidTopupAuthorization(env,request,topupAuthorization),{headers})
    if (url.pathname === '/portal/answer-proposal' && request.method === 'POST') {
      if (request.headers.get('origin') !== session.origin) throw new NectarError('forbidden',403)
      const result=await portalProposeCredit(env,session,await Input.from(request))
      if (request.headers.get('content-type')?.startsWith('application/json')) return Response.json(result,{headers})
      return new Response(null,{status:303,headers:{...headers,location:`/portal/proposals/${result.id}?session=${encodeURIComponent(url.searchParams.get('session')!)}`}})
    }
    if (url.pathname === '/portal/privacy' && request.method === 'POST') {
      const response = await portalPrivacyRequest(request, env, session)
      return new Response(null, { status: response.status, headers: { ...Object.fromEntries(response.headers), ...headers } })
    }
    if (url.pathname === '/portal/theme.css') {
      const brand = await one(env, 'SELECT brand_color FROM nc_portal_policy WHERE singleton=1')
      const invoiceId=url.searchParams.get('invoice')
      if(invoiceId){const saved=await portalData(env,session,invoiceId);return portalStyle(saved.content!.branding.color)}
      return portalStyle(brand?.brand_color)
    }
    if(url.pathname==='/portal/prepaid/data')return Response.json(await portalPrepaidData(env,session),{headers})
    if(url.pathname==='/portal/prepaid.csv')return new Response(await portalPrepaidCsv(env,session),{headers:{...headers,'content-type':'text/csv; charset=utf-8','content-disposition':'attachment; filename=prepaid.csv'}})
    const prepaidSource=url.pathname.match(/^\/portal\/prepaid\/(prepaid-[\w-]+)$/)?.[1]
    if(prepaidSource&&request.headers.get('accept')?.includes('application/json'))return Response.json(await portalPrepaidSource(env,session,prepaidSource),{headers})
    if(url.pathname==='/portal/usage.csv') return new Response(await portalUsageCsv(env,session,url),{headers:{...headers,'content-type':'text/csv; charset=utf-8','content-disposition':'attachment; filename=usage.csv'}})
    const upcoming=url.pathname.match(/^\/portal\/subscriptions\/([\w-]+)\/upcoming$/)
    if (upcoming) return Response.json(await portalUpcoming(env,session,upcoming[1],url.searchParams.get('period')),{headers})
    const correction=url.pathname.match(/^\/portal\/corrections(?:\/([\w-]+))?$/)
    if(correction) return Response.json(await portalCorrectionsData(env,session,correction[1]),{headers})
    const evidence = url.pathname.match(/^\/portal\/evidence\/invoices\/([\w-]+)(?:\/lines\/([\w-]+))?$/)
    if (evidence) return Response.json(evidence[2] ? await customerAnswerLine(env, session, evidence[1], evidence[2]) : (await customerAnswerInvoice(env, session, evidence[1])).invoice, { headers })
    const input = Input.of(Object.fromEntries([...url.searchParams].filter(([key])=>key!=='session')))
    if (url.pathname === '/portal/answer') return Response.json(await portalAnswer(env,session,input), { headers })
    const proposal = url.pathname.match(/^\/portal\/proposals\/([\w-]+)$/)?.[1]
    const receiptDownload = url.pathname.match(/^\/portal\/invoices\/([\w-]+)\/receipts\/([\w-]+)\.pdf$/)
    if (receiptDownload) {
      const [, invoice, payment] = receiptDownload
      const [receipt] = await readCustomerInvoiceReceipts(env, session.customer, invoice, payment)
      if (!receipt) throw new NectarError('not_found', 404)
      return new Response(request.method === 'HEAD' ? null : invoiceReceiptPdf(receipt, session.language).buffer as ArrayBuffer, {
        headers: { ...headers, 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${receipt.number}.pdf"`,
          'content-security-policy': "default-src 'none'; frame-ancestors 'none'" },
      })
    }
    const invoice = url.pathname.match(/^\/portal\/invoices\/([\w-]+)$/)?.[1]
    if (!['/portal/payment-methods','/portal','/portal/data','/portal/privacy','/portal/answers','/portal/upcoming','/portal/adjustments','/portal/prepaid'].includes(url.pathname) && !invoice && !proposal && !prepaidSource && !topupAuthorization) throw new NectarError('not_found', 404)
    const data = await portalData(env, session, invoice), L = customerText(data.customer.language,data.customer.currency)
    if (url.pathname === '/portal/data') return Response.json(data, { headers: { ...headers, 'content-security-policy': "default-src 'none'; frame-ancestors 'none'" } })
    if(invoice&&url.searchParams.get('format')==='pdf')return new Response(request.method==='HEAD'?null:invoicePdf(data).buffer as ArrayBuffer,{headers:{...headers,'content-type':'application/pdf','content-disposition':'attachment; filename=invoice.pdf','content-security-policy':"default-src 'none'; frame-ancestors 'none'"}})
    if(invoice&&url.searchParams.get('format')==='logo')return new Response(request.method==='HEAD'?null:Uint8Array.from(atob(data.content!.branding.logo),c=>c.charCodeAt(0)),{headers:{...headers,'content-type':'image/jpeg'}})
    const token = url.searchParams.get('session')!
    const link = (path: string) => `${path}?session=${encodeURIComponent(token)}`
    const receipts = invoice ? await readCustomerInvoiceReceipts(env, session.customer, invoice) : []
    const receiptedPayments = new Set(receipts.map(receipt => receipt.payment))
    const body = topupAuthorization?await portalTopupPage(env,request,session,topupAuthorization,link):url.pathname==='/portal/prepaid'?await portalPrepaidPage(env,session,link):prepaidSource?await portalPrepaidSourcePage(env,session,prepaidSource,link):url.pathname==='/portal/upcoming' ? await portalUpcomingPage(env,session,url,link) : url.pathname==='/portal/adjustments' ? await portalAdjustmentsPage(env,session,link) : proposal ? portalCreditProposalPage(session,await portalCreditProposal(env,session,proposal),link) : url.pathname === '/portal/answers' ? await portalAnswersPage(env,session,input,link) : url.pathname === '/portal/privacy' ? await portalPrivacy(env, session, link) : h`<header><h1>${L.t('portal.heading')}</h1><p>${data.customer.name}</p><p>${L.t('portal.readonly')}</p><a href="${link('/portal/payment-methods')}">${L.t('checkout.heading')}</a> · <a href="${link('/portal/privacy')}">${L.t('portal.privacy.heading')}</a> · <a href="${link('/portal/upcoming')}">${L.t('portal.upcoming.heading')}</a> · <a href="${link('/portal/usage-alerts')}">${L.t('portal.usageAlerts.heading')}</a> · <a href="${link('/portal/adjustments')}">${L.t('portal.adjustments.heading')}</a> · <a href="${link('/portal/prepaid')}">${L.t('portal.prepaid.heading')}</a> · <a href="${link('/portal/changes')}">${L.t('portal.change.heading')}</a></header>
      ${invoice ? h`<p><a href="${link('/portal')}">${L.t('portal.back')}</a></p>` : ''}
      ${url.pathname === '/portal' && data.chargebeeHistory?.length ? h`<section aria-labelledby="chargebee-history"><h2 id="chargebee-history">${L.t('portal.chargebee.history')}</h2>
        ${data.chargebeeHistory.map(row => h`<article class="card"><h3>${L.t(row.document_kind === 'credit-note' ? 'portal.chargebee.credit' : 'portal.chargebee.invoice', { number: row.number })}</h3>
          <dl><dt>${L.t('portal.issued')}</dt><dd>${L.day(row.issue_date)}</dd>${row.due_date ? h`<dt>${L.t('portal.due')}</dt><dd>${L.day(row.due_date)}</dd>` : ''}
          <dt>${L.t('portal.tax')}</dt><dd>${L.amount(plainMoney(row.tax_cents), row.currency)}</dd><dt>${L.t('portal.total')}</dt><dd>${L.amount(plainMoney(row.total_cents), row.currency)}</dd>
          ${row.document_kind === 'invoice' ? h`<dt>${L.t('portal.paid')}</dt><dd>${L.amount(plainMoney(row.paid_cents), row.currency)}</dd><dt>${L.t('portal.owed')}</dt><dd>${L.amount(plainMoney(row.remaining_cents), row.currency)}</dd>` : ''}
          </dl>${row.status === 'void' ? h`<p>${L.t('portal.chargebee.void')}</p>` : ''}
        </article>`)}
      </section>` : ''}
      ${data.invoices.length ? await Promise.all(data.invoices.map(async row => h`<section class="card"><h2>${invoice ? row.number : h`<a href="${link(`/portal/invoices/${row.id}`)}">${row.number}</a>`}</h2>
        <dl><dt>${L.t('portal.issued')}</dt><dd>${L.day(row.issue_date)}</dd><dt>${L.t('portal.due')}</dt><dd>${L.day(row.due_date)}</dd>
        <dt>${L.t('portal.total')}</dt><dd>${L.money(row.total_cents)}</dd><dt>${L.t('portal.credited')}</dt><dd>${L.money(row.credited_cents)}</dd><dt>${L.t('portal.paid')}</dt><dd>${L.money(row.paid_cents)}</dd><dt>${L.t('portal.owed')}</dt><dd>${L.money(row.balance_cents)}</dd></dl>
        ${row.transferInstructions?h`<section aria-label="${L.t('transfer.heading')}"><h3>${L.t('transfer.heading')}</h3><p>${L.t('transfer.testMode')}</p><dl>${transferInstructionFacts(row.transferInstructions,L).map(([label,value])=>h`<dt>${label}</dt><dd>${value}</dd>`)}</dl></section>`:''}
        ${invoice ? h`${data.content!.branding.logo?h`<img src="${link(`/portal/invoices/${row.id}`)}&amp;format=logo" alt="${data.merchant?.legal_name}" width="96">`:''}<p><a href="${link(`/portal/invoices/${row.id}`)}&amp;format=pdf">${L.t('invoice.pdf')}</a></p><dl><dt>${L.t('invoice.terms')}</dt><dd>Net ${data.content!.paymentTermsDays??''}</dd><dt>${L.t('invoice.po')}</dt><dd>${data.content!.poNumber}</dd>${Object.entries(data.content!.customFields).map(([key,value])=>h`<dt>${key}</dt><dd>${String(value)}</dd>`)}</dl><p>${data.content!.memo}</p><p>${data.content!.branding.remitTo}</p>${!data.content!.hideUsageDetail?h`<p><a href="${link('/portal/answers')}&amp;invoice=${row.id}">${L.t('portal.answer.heading')}</a></p>`:''}<h3>${L.t('portal.lines')}</h3>${data.lines?.map(line => h`<article><p>${line.description} · ${L.money(line.amount_cents,row.currency)}</p>${line.quantity!==undefined?h`<details><summary>${L.t('invoice.calculation')}</summary>${customerLineFacts(line,L,row.currency).map(fact=>h`<p>${fact}</p>`)}</details>`:''}</article>`)}<p>${L.t('portal.subtotal')}: ${L.money(row.subtotal_cents)} · ${L.t('portal.tax')}: ${L.money(row.tax_cents)}</p>${customerTaxLines(data.tax,L.t).map(line=>h`<p>${line}</p>`)}
          ${data.credits?.map(credit => h`<p>${credit.number} · ${L.money(credit.amount_cents)} · ${credit.reason==='unused_paid_credit'?L.t('portal.prepaid.entry.refund'):credit.reason}</p>`)}
          ${receipts.map(receipt => h`<p>${L.t('portal.payment')} · ${L.day(receipt.receivedOn)} · ${L.money(receipt.amountCents, receipt.currency)} · <a href="${link(`/portal/invoices/${row.id}/receipts/${receipt.payment}.pdf`)}">${L.t('receipt.download', { number: receipt.number })}</a></p>`)}
          ${data.payments?.filter(payment => !receiptedPayments.has(payment.payment_id)).map(payment => h`<p>${L.t('portal.payment')} · ${L.day(payment.received_on)} · ${L.money(payment.amount_cents, row.currency)}</p>`)}
          ${await invoiceDisputesPage(env,session,row.id,row.currency,data.content!.hideUsageDetail,L,link(`/portal/invoices/${row.id}/disputes`))}
          ${await invoicePartialPage(env,session,row.id,link)}<footer>${data.content!.branding.footer}</footer>` : ''}</section>`)) : url.pathname === '/portal' && data.chargebeeHistory?.length ? '' : h`<p>${L.t('portal.empty')}</p>`}`
    const response = portalPage(L.t('portal.heading'), body, { lang: L.tag, name: data.brand?.brand_name || data.merchant?.legal_name || '', style: link('/portal/theme.css')+(invoice?`&invoice=${invoice}`:'') })
    const resultHeaders = new Headers(response.headers)
    Object.entries(headers).forEach(([key,value]) => resultHeaders.set(key,value))
    // Match the ordinary erasure confirmation page: origin-only referrers let
    // native POST forms supply Origin without ever disclosing the session URL.
    if (invoice||topupAuthorization||['/portal/payment-methods','/portal/prepaid','/portal/privacy','/portal/answers','/portal/upcoming','/portal/adjustments'].includes(url.pathname)) resultHeaders.set('referrer-policy', 'strict-origin')
    resultHeaders.set('content-security-policy', `default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; form-action 'self' ${invoice||url.pathname==='/portal/payment-methods'?'https://checkout.stripe.com':''}; frame-ancestors ${session.audience === 'embedded' ? session.parent : "'none'"}; base-uri 'none'`)
    return new Response(request.method === 'HEAD' ? null : response.body, { headers: resultHeaders })
  } catch (error) {
    if (!(error instanceof NectarError)) throw error
    if (usageAlerts && (request.headers.get('accept')?.includes('application/json') || request.headers.get('content-type')?.startsWith('application/json'))) {
      return request.method === 'HEAD' ? new Response(null, { status: error.status, headers }) : Response.json({ error: error.code }, { status: error.status, headers })
    }
    if((disputeInvoice || changePost || /^\/portal\/(?:renewal|return)\/[\w-]+$/.test(url.pathname)||['/portal/invoice-payment/schedule','/portal/invoice-payment/withdraw','/portal/invoice-payment/start','/portal/invoice-payment/check','/portal/payment-methods/action','/portal/payment-methods/action/reconcile','/portal/payment-methods/start','/portal/payment-methods/finish','/portal/payment-methods/reconcile','/portal/prepaid-refund.request','/portal/answer-proposal','/portal/prepaid-topup.accept','/portal/prepaid-topup.revoke'].includes(url.pathname)) && request.headers.get('content-type')?.startsWith('application/json')) return Response.json({error:error.code},{status:error.status,headers})
    const known = language !== null && ![401,403].includes(error.status)
    const L = customerText(known ? language : null)
    const title = L.t(known ? 'portal.request.unavailable' : 'portal.unavailable')
    const help = L.t(known ? 'portal.request.unavailable.body' : 'portal.unavailable.body')
    const signIn = error.status === 401 ? h`<p><a href="${signInPath}">${L.t('portal.signIn.startOver')}</a></p>` : h``
    const response = portalPage(title, h`<h1>${title}</h1><p>${help}</p>${signIn}`, { status: error.status, lang: L.tag })
    return new Response(request.method === 'HEAD' ? null : response.body, { status: response.status, headers: { ...Object.fromEntries(response.headers), ...headers, 'content-security-policy': "default-src 'none'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" } })
  }
}
