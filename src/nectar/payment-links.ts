import { linkApprovalSql,otherLinkApprover } from './payment-links-approval'
import { paymentLinkRenewalSettings } from './payment-links-renewals'
// Owner management freezes native catalog and reviewed tax terms. Hosted signup
// captures a card, never creates a second processor subscription or a debit.
import type { Bindings } from '../auth.server'
import { actorLabel, requireOwner,requireMember, type Actor } from './actor'
import { requireBusiness, taxReady, type Business } from './business'
import { clockInstant } from './clock'
import { all, canonical, commit, fingerprint, guard, insist, NectarError, newId, one, parseJson, stmt, type Row } from './core'
import { addDays, addMonthsClamped, today } from './dates'
import { cents, lineCents, micros, percentOf, SCALE } from './decimal'
import { setupOwner, setupOwnerFence } from './hosted-setup-basis'
import type { Input } from './input'
import { currentLinkMode, linkModeSql, modeOf, requireLinkMode } from './live-payment-links'
import { collectionAuthority } from './movein/collection-state'
import { linkInvoiceGuard, linkInvoiceOwed } from './payment-links-invoice'
import { firstServiceDay, START_WITHIN, startWithinDays, type StartChoice } from './payment-links-start'
import { paymentLinkStripe } from './payment-links-stripe'
import { paymentLinkPromotion, paymentLinkPromotionGuard } from './payment-links-promotions'
import { standingRetry, type StandingRetry } from './standing-terms'

export interface LinkItem { price: string; product: string; description: string; quantity: number; unitAmount: string; taxable: boolean; timing: 'advance'|'arrears'; amountCents: number }
export interface LinkTerms { v: 1; kind:'subscription'|'one_time'; /** Set when the link pays an invoice already issued. */ invoice?:{id:string;number:string}; merchant: string; timezone: string; currency: 'USD'; items: LinkItem[]; oneTime:{description:string;amountCents:number;taxable:boolean}|null; /** Set when every price is billed once a year; absent means monthly. */ yearly?: true; /** Set when the buyer chooses how many seats; the item then carries the number shown first. */ seats?: {min:number;max:number}; trialDays: number; /** Set when the buyer may choose a first service day up to this many days ahead. */ startWithinDays?: number; renewal:{months:number;auto_renew:number;notice_days:number;uplift_percent:string}|null; promotionCode: string|null; promotion:Row|null; tax: { mode: string; rate: string; jurisdiction: string; reviewedAt: number }; subtotalCents: number; taxCents: number; totalCents: number; /** True when the buyer must authorize automatic charges at signup; `retry` then limits them. */ debitAuthority: boolean; retry?: StandingRetry; /** Set when the approval page showed the words of the emails after signup. A link approved before that sends none. */ signupMail?: true; livemode?: true }

export async function paymentLinkPrices(env: Bindings) {
  return all(env, `SELECT p.*,pr.name AS product_name,b.interval_unit,b.interval_count,b.billing_timing
    FROM nc_prices p JOIN nc_products pr ON pr.id=p.product_id LEFT JOIN nc_price_intervals b ON b.price_id=p.id
    WHERE p.status='active' AND p.currency='USD' AND p.kind IN ('flat','seat') AND p.pricing_model='simple'
    AND (b.price_id IS NULL OR (b.interval_unit='month' AND b.interval_count IN (1,12))) ORDER BY pr.name,p.version`)
}
export const linkTerms = (row: Row) => parseJson<LinkTerms>(row.terms_json, null as never)
const itemCents = (unitAmount: string, quantity: number) => Number(lineCents(micros(unitAmount),BigInt(quantity)*SCALE))
function linkTotals(taxed: {mode:string;rate:string}, subtotalCents: number, taxableCents: number) {
  const taxCents=taxed.mode==='flat_rate'?Number(percentOf(BigInt(taxableCents),micros(taxed.rate))):0
  insist(Number.isSafeInteger(subtotalCents+taxCents)&&subtotalCents+taxCents<=99999999,'invalid_amount')
  return {subtotalCents,taxCents,totalCents:subtotalCents+taxCents}
}
/** The approved terms for the number of seats this buyer chose. */
export function termsForSeats(terms: LinkTerms, quantity: number|null): LinkTerms {
  if(!terms.seats) { insist(quantity===null,'payment_link_quantity_not_offered',400);return terms }
  const [item]=terms.items,seats=quantity??item.quantity
  insist(Number.isSafeInteger(seats)&&seats>=terms.seats.min&&seats<=terms.seats.max,'payment_link_quantity_out_of_range',400,{seats:terms.seats})
  const amountCents=itemCents(item.unitAmount,seats)
  return {...terms,items:[{...item,quantity:seats,amountCents}],...linkTotals(terms.tax,amountCents,item.taxable?amountCents:0)}
}
export async function frozenPaymentLinkTerms(row:Row,attempt:Row) {
  const terms=linkTerms(row),consent=parseJson<Row>(attempt.consent_json,{})
  insist(await fingerprint(terms)===row.basis_hash&&consent.basis===row.basis_hash&&consent.link===row.id,'payment_link_terms_changed',409)
  const accepted=termsForSeats(terms,terms.seats?consent.items?.[0]?.quantity:null)
  insist(consent.monthlyTotal===accepted.totalCents,'payment_link_terms_changed',409)
  return accepted
}
/** The buyer paid the tax and total they accepted. A later change to the business's policy never re-rates that sale. */
export const acceptedBusiness=(business:Business,terms:LinkTerms):Business=>({...business,timezone:terms.timezone,
  tax_mode:terms.tax.mode as Business['tax_mode'],tax_rate:terms.tax.rate,tax_jurisdiction:terms.tax.jurisdiction,tax_reviewed_at:terms.tax.reviewedAt})
export const paymentLinkCaptureGuard=(env:Bindings,link:Row,row:Row)=>guard(env,'payment_link_evidence_mismatch',`EXISTS(SELECT 1 FROM nc_payment_links l JOIN nc_payment_link_attempts a ON a.link_id=l.id
  WHERE l.id=? AND l.basis_hash=? AND a.id=? AND json_extract(a.consent_json,'$.basis')=l.basis_hash
  AND json_extract(a.consent_json,'$.monthlyTotal')=json_extract(l.terms_json,'$.totalCents'))`,link.id,link.basis_hash,row.id)
export const linkOwnerGuard = (env: Bindings, row: Row) => guard(env,'payment_link_owner_unavailable',
  `EXISTS(SELECT 1 FROM nc_payment_links l ${linkApprovalSql} JOIN nc_payment_link_activations a ON a.link_id=l.id JOIN nc_members m ON m.id=a.created_by JOIN oa_operators o ON lower(o.email)=m.email WHERE l.id=? AND l.approval_status='approved' AND m.role='owner' AND m.status='active' AND o.role='owner' AND o.status='active')`,row.id)
export const activeLinkGuard = (env: Bindings, row: Row) => guard(env,'payment_link_unavailable',
  `EXISTS(SELECT 1 FROM nc_payment_links l WHERE l.id=? AND l.status='active' AND l.revision=? AND ${linkModeSql('l')})`,row.id,row.revision)

const activePaymentLinks = `FROM nc_payment_links l ${linkApprovalSql}
  JOIN nc_payment_link_activations a ON a.link_id=l.id
  JOIN nc_members m ON m.id=a.created_by AND m.role='owner' AND m.status='active'
  JOIN oa_operators o ON lower(o.email)=m.email AND o.role='owner' AND o.status='active'
  WHERE l.status='active' AND l.approval_status='approved'`

export async function requireActivePaymentLink(env: Bindings, id: string) {
  const row = await one(env,`SELECT l.* ${activePaymentLinks} AND l.id=?`,id)
  insist(row,'payment_link_unavailable',404)
  await requireLinkMode(env,linkTerms(row),row.account_ref)
  return row
}
export async function currentLinkTerms(env: Bindings, row: Row, requireActivation=true) {
  if(requireActivation)await requireActivePaymentLink(env,row.id)
  return checkedLinkTerms(env,row,await requireBusiness(env),await paymentLinkPrices(env))
}

const yearly = (price: Row) => price.interval_count === 12
async function checkedLinkTerms(env: Bindings, row: Row, business: Business, prices: Row[]) {
  const saved=linkTerms(row)
  if(saved.invoice) {
    // The invoice already carries its reviewed tax, so a later tax policy does not close its page.
    insist(business.legal_name===saved.merchant&&business.timezone===saved.timezone&&await linkInvoiceOwed(env,saved)
      &&await fingerprint(saved)===row.basis_hash,'payment_link_terms_changed',409)
    return saved
  }
  insist(taxReady(business) && business.legal_name===saved.merchant && business.timezone===saved.timezone
    && business.tax_mode===saved.tax.mode && business.tax_rate===saved.tax.rate && business.tax_jurisdiction===saved.tax.jurisdiction
    && business.tax_reviewed_at===saved.tax.reviewedAt,'payment_link_terms_changed',409)
  for(const item of saved.items) {
    const price=prices.find(price=>price.id===item.price)
    insist(price && price.unit_amount===item.unitAmount && price.product_id===item.product && !!price.taxable===item.taxable
      && (price.billing_timing??'arrears')===item.timing && yearly(price)===!!saved.yearly,'payment_link_terms_changed',409)
  }
  const promotion=await paymentLinkPromotion(env,saved.promotionCode??'',saved.items,saved.timezone)
  insist(canonical(promotion)===canonical(saved.promotion),'payment_link_terms_changed',409)
  insist(await fingerprint(saved)===row.basis_hash,'payment_link_terms_changed',409)
  return saved
}

export function paymentLinkHasCapacity(link: Row) {
  return link.max_uses === null || link.used_count + link.reserved_count < link.max_uses
}

/** The paid term follows the free trial, so the first bill is for a whole period. */
export function paymentLinkCheckoutDates(terms: LinkTerms, at: number, choice: StartChoice = {}) {
  const start = firstServiceDay(terms.startWithinDays, choice, today(terms.timezone, at))
  const trialEnd = terms.trialDays ? addDays(start, terms.trialDays) : null
  const termEnd = terms.renewal ? addMonthsClamped(trialEnd ?? start, terms.renewal.months) : null
  return { start, trialEnd, termEnd }
}

export async function pricingTableOffers(env: Bindings) {
  const rows = await all(env, `SELECT l.* ${activePaymentLinks} AND a.pricing_published=1
    AND (l.max_uses IS NULL OR l.used_count+l.reserved_count<l.max_uses) ORDER BY l.name COLLATE NOCASE,l.id`)
  if (!rows.length) return []
  const [business, prices] = await Promise.all([requireBusiness(env), paymentLinkPrices(env)])
  const at = clockInstant(env)
  const offers = []
  for (const row of rows) {
    try {
      await requireLinkMode(env, linkTerms(row), row.account_ref)
      const terms = await checkedLinkTerms(env, row, business, prices)
      paymentLinkCheckoutDates(terms, at)
      offers.push({ id: row.id, name: row.name, mode: modeOf(terms), kind: terms.kind, yearly: !!terms.yearly, seats: terms.seats ? terms.items[0].unitAmount : null, currency: terms.currency,
        totalCents: terms.totalCents, hasPromotion: terms.promotion !== null })
    } catch (error) {
      if (!(error instanceof NectarError && [404, 409].includes(error.status))) throw error
    }
  }
  return offers
}
export function linkTermsGuards(env: Bindings, terms: LinkTerms) {
  if(terms.invoice)return [guard(env,'payment_link_terms_changed','EXISTS(SELECT 1 FROM nc_business WHERE singleton=1 AND legal_name=? AND timezone=?)',terms.merchant,terms.timezone),linkInvoiceGuard(env,terms)]
  return [guard(env,'payment_link_terms_changed',`EXISTS(SELECT 1 FROM nc_business WHERE singleton=1 AND legal_name=? AND timezone=? AND tax_mode=? AND tax_rate=? AND tax_jurisdiction=? AND tax_reviewed_at=?)`,terms.merchant,terms.timezone,terms.tax.mode,terms.tax.rate,terms.tax.jurisdiction,terms.tax.reviewedAt),
    ...terms.items.map(item=>guard(env,'payment_link_terms_changed',`EXISTS(SELECT 1 FROM nc_prices p LEFT JOIN nc_price_intervals b ON b.price_id=p.id WHERE p.id=? AND p.status='active' AND p.currency='USD' AND p.product_id=? AND p.unit_amount=? AND p.taxable=? AND COALESCE(b.billing_timing,'arrears')=? AND COALESCE(b.interval_unit,'month')='month' AND COALESCE(b.interval_count,1)=?)`,item.price,item.product,item.unitAmount,item.taxable?1:0,item.timing,terms.yearly?12:1)),
    ...(terms.promotion?[paymentLinkPromotionGuard(env,terms.promotion)]:[])]
}

/** What a person authorizes, or an agent prepares for them. Amounts and tax come
 * from the catalog and the reviewed policy, never from the caller's totals. The
 * mode is part of the terms: whoever approves them approves test or real cards. */
export async function newLinkTerms(env: Bindings, business: Business, input: Input, prices: Row[]): Promise<LinkTerms> {
  insist(taxReady(business),'tax_review_required',409)
  const kind=input.text('kind',{max:20,optional:true})||'subscription';insist(kind==='subscription'||kind==='one_time','invalid_payment_link_kind',400,{kinds:['subscription','one_time']})
  const selections=input.list('price',{keepEmpty:true}),quantities=input.list('quantity',{keepEmpty:true})
  const lines=selections.map((id,index)=>({id,quantity:quantities[index]})).filter(line=>line.id),ids=lines.map(line=>line.id)
  insist(kind==='one_time'?ids.length===0:ids.length>0 && ids.length<=20 && new Set(ids).size===ids.length,'items_required')
  const items: LinkItem[]=ids.map((id,index)=>{
    const price=prices.find(price=>price.id===id);insist(price,'payment_link_price_unsupported',409)
    const quantity=price.kind==='seat'?Number(lines[index].quantity??'1'):1
    insist(Number.isSafeInteger(quantity)&&quantity>=1&&quantity<=1000000,'invalid_quantity')
    return {price:id,product:price.product_id,description:`${price.product_name} · ${price.nickname}`,quantity,unitAmount:price.unit_amount,taxable:!!price.taxable,timing:price.billing_timing??'arrears',amountCents:itemCents(price.unit_amount,quantity)}
  })
  // One link bills on one rhythm: the buyer reads a single price per month or per year.
  const perYear=ids.filter(id=>yearly(prices.find(price=>price.id===id)!)).length
  insist(!perYear||perYear===ids.length,'payment_link_interval_mixed',409)
  const seatsMax=input.integer('seats_max',{min:1,max:1000000,optional:true}),seatsMin=input.integer('seats_min',{min:1,max:1000000,optional:true})
  insist(seatsMax!==null||seatsMin===null,'missing_seats_max')
  insist(seatsMax===null||ids.length===1&&prices.find(price=>price.id===ids[0])!.kind==='seat','payment_link_seats_need_one_seat_price',409)
  const seats=seatsMax===null?undefined:{min:seatsMin??1,max:seatsMax}
  insist(!seats||seats.min<=items[0].quantity&&items[0].quantity<=seats.max,'payment_link_quantity_out_of_range',400,{seats})
  const oneTime=kind==='one_time'?{description:input.text('description',{max:300}),amountCents:cents(input.text('amount',{max:20})),taxable:input.flag('taxable')}:null
  const subtotalCents=oneTime?.amountCents??items.reduce((sum,item)=>sum+item.amountCents,0)
  const taxable=oneTime?(oneTime.taxable?subtotalCents:0):items.filter(item=>item.taxable).reduce((sum,item)=>sum+item.amountCents,0)
  const totals=linkTotals({mode:business.tax_mode,rate:business.tax_rate},subtotalCents,taxable)
  // Promotion application remains the existing native redemption path; checkout
  // never independently discounts the same subscription at the processor.
  const promotion=await paymentLinkPromotion(env,input.text('promotion_code',{max:40,optional:true}),items,business.timezone)
  const promotionCode=promotion?.code??null
  const trialDays=input.integer('trial_days',{min:0,max:365,optional:true})??0
  const automatic=input.flag('automatic_charges')
  insist(kind==='subscription'||trialDays===0&&!promotionCode&&!automatic&&subtotalCents>=50,'payment_link_one_time_terms_invalid')
  const renewal=kind==='subscription'?paymentLinkRenewalSettings(input):null
  insist(!perYear||renewal!.months%12===0,'payment_link_yearly_term_required',409)
  return {v:1,kind,merchant:business.legal_name,timezone:business.timezone,currency:'USD',items,oneTime,...(perYear?{yearly:true as const}:{}),...(seats?{seats}:{}),
    trialDays,...(kind==='subscription'?startWithinDays(input):{}),renewal,promotionCode,promotion,
    tax:{mode:business.tax_mode,rate:business.tax_rate,jurisdiction:business.tax_jurisdiction,reviewedAt:business.tax_reviewed_at!},...totals,debitAuthority:automatic,...(automatic?{retry:await standingRetry(env)}:{}),...(renewal?{signupMail:true as const}:{}),...((await currentLinkMode(env)).mode==='live'?{livemode:true as const}:{})}
}

/** An owner with a fresh factor authorizes exact terms. Subscription terms still
 * wait for a second approver whenever the company has one. `catalog` installs
 * prices the terms name before their guards read them. */
export async function paymentLinkAuthorization(env: Bindings, actor: Actor, link: { name: string; terms: LinkTerms; maxUses: number|null; confirmSingle: boolean }, catalog: D1PreparedStatement[]=[]) {
  const factor=await setupOwner(env,actor),{terms}=link
  await requireLinkMode(env,terms,null)
  const selected=await paymentLinkStripe(env,null,terms),account=await selected.stripe('/account')
  insist(account.object==='account'&&account.id===selected.account,'stripe_account_evidence_invalid',409)
  await requireLinkMode(env,terms,selected.account)
  const id=newId(),at=clockInstant(env),revision=newId(),basis=await fingerprint(terms)
  const independent=terms.kind==='subscription'&&!!await one(env,otherLinkApprover,actor.id)
  if(terms.kind==='subscription'&&!independent)insist(link.confirmSingle,'single_confirmation_required',409)
  const approved=!independent
  const statements=[...setupOwnerFence(env,actor),...catalog,...linkTermsGuards(env,terms),
    ...(terms.kind==='subscription'?[guard(env,'payment_link_approvers_changed',`${independent?'EXISTS':'NOT EXISTS'}(${otherLinkApprover})`,actor.id)]:[]),
    stmt(env,`INSERT INTO nc_payment_links(id,name,status,terms_json,basis_hash,account_ref,max_uses,created_by,created_at,revision,approval_status,approved_by,approved_at,approval_mode) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,id,link.name,approved?'active':'inactive',canonical(terms),basis,selected.account,link.maxUses,actor.id,at,revision,approved?'approved':'pending',approved?actor.id:null,approved?at:null,approved?(terms.kind==='subscription'?'single-approver':'owner-policy'):null),
    ...(approved?[stmt(env,'INSERT INTO nc_payment_link_activations(id,link_id,created_by,factor_ref,created_at) VALUES(?,?,?,?,?)',newId(),id,actor.id,factor.reference,at)]:[]),
    guard(env,'payment_link_test_mode_required',`EXISTS(SELECT 1 FROM nc_payment_links l WHERE l.id=? AND ${linkModeSql('l')})`,id)]
  return {id,path:`/pay-links/${id}`,revision,approved,statements,
    audit:{actor:actorLabel(actor),action:'payment_link.create',subject:id,detail:{basis,account:selected.account,testMode:modeOf(terms)==='test',debitAuthority:terms.debitAuthority,approval:approved?'approved':'pending'}}}
}

export async function createPaymentLink(env: Bindings, actor: Actor, input: Input) {
  requireOwner(actor);await setupOwner(env,actor)
  input.only(['name','kind','price','quantity','seats_min','seats_max','amount','description','taxable','trial_days',START_WITHIN,'promotion_code','max_uses','confirm','confirm_single','months','auto_renew','notice_days','uplift_percent','automatic_charges','returnTo'])
  insist(input.flag('confirm'),'payment_link_confirmation_required')
  const terms=await newLinkTerms(env,await requireBusiness(env),input,await paymentLinkPrices(env))
  const {id,path,revision,statements,audit}=await paymentLinkAuthorization(env,actor,{name:input.text('name',{max:160}),terms,
    maxUses:input.integer('max_uses',{min:1,max:1000000,optional:true}),confirmSingle:input.flag('confirm_single')})
  await commit(env,statements,audit)
  return {id,path,revision}
}
export async function deactivatePaymentLink(env: Bindings, actor: Actor, input: Input) {
  requireOwner(actor)
  input.only(['link','revision','returnTo'])
  const id=input.text('link',{max:100}),revision=input.text('revision',{max:100})
  await commit(env,[guard(env,'owner_required',"EXISTS(SELECT 1 FROM nc_members WHERE id=? AND status='active' AND role='owner')",actor.id),guard(env,'stale',"EXISTS(SELECT 1 FROM nc_payment_links WHERE id=? AND revision=? AND status='active')",id,revision),stmt(env,"UPDATE nc_payment_links SET status='inactive',deactivated_at=?,revision=? WHERE id=?",clockInstant(env),newId(),id),stmt(env,'DELETE FROM nc_payment_link_activations WHERE link_id=?',id)],{actor:actorLabel(actor),action:'payment_link.deactivate',subject:id})
  // No new payment starts from here on. Pages already open at Stripe are closed next.
  const {closeLinkCheckouts}=await import('./payment-links-expiry')
  return {id,unfinishedCheckouts:await closeLinkCheckouts(env,id)}
}
export async function activatePaymentLink(env:Bindings,actor:Actor,input:Input) {
  requireOwner(actor);const factor=await setupOwner(env,actor)
  input.only(['link','revision','confirm','returnTo']);insist(input.flag('confirm'),'payment_link_confirmation_required')
  const id=input.text('link',{max:100}),row=await one(env,'SELECT * FROM nc_payment_links WHERE id=?',id)
  insist(row&&row.revision===input.text('revision',{max:100}),'stale',409)
  insist(row.approval_status==='approved'&&await one(env,`SELECT 1 FROM nc_payment_links l ${linkApprovalSql} WHERE l.id=?`,row.id),'payment_link_approval_required',409)
  const terms=await currentLinkTerms(env,row,false);await requireLinkMode(env,terms,row.account_ref);await paymentLinkStripe(env,row.account_ref,terms)
  await commit(env,[...setupOwnerFence(env,actor),...linkTermsGuards(env,terms),guard(env,'stale','EXISTS(SELECT 1 FROM nc_payment_links WHERE id=? AND revision=?)',row.id,row.revision),guard(env,'payment_link_test_mode_required',`EXISTS(SELECT 1 FROM nc_payment_links l WHERE l.id=? AND ${linkModeSql('l')})`,id),
    stmt(env,"UPDATE nc_payment_links SET status='active',deactivated_at=NULL,revision=? WHERE id=?",newId(),id),
    stmt(env,'INSERT INTO nc_payment_link_activations(id,link_id,created_by,factor_ref,created_at) VALUES(?,?,?,?,?) ON CONFLICT(link_id) DO UPDATE SET id=excluded.id,created_by=excluded.created_by,factor_ref=excluded.factor_ref,created_at=excluded.created_at,pricing_published=0,pricing_revision=NULL',newId(),id,actor.id,factor.reference,clockInstant(env))],
    {actor:actorLabel(actor),action:'payment_link.activate',subject:id,detail:{basis:row.basis_hash,testMode:modeOf(terms)==='test'}})
  return {id}
}
export async function setPaymentLinkPricing(env: Bindings, actor: Actor, input: Input) {
  requireOwner(actor)
  input.only(['link', 'revision', 'decision', 'returnTo'])
  const id = input.text('link', { max: 100 })
  const revision = input.text('revision', { max: 100 })
  const decision = input.text('decision', { max: 10 })
  insist(decision === 'publish' || decision === 'unpublish', 'invalid_pricing_decision')
  const publish = decision === 'publish'
  const statements: D1PreparedStatement[] = []
  if (publish) {
    await setupOwner(env, actor)
    const link = await requireActivePaymentLink(env, id)
    insist(paymentLinkHasCapacity(link), 'payment_link_exhausted', 409)
    insist(!linkTerms(link).invoice, 'payment_link_invoice_not_public', 409)
    const terms = await currentLinkTerms(env, link, false)
    paymentLinkCheckoutDates(terms, clockInstant(env))
    statements.push(...setupOwnerFence(env, actor), linkOwnerGuard(env, link), ...linkTermsGuards(env, terms),
      guard(env, 'payment_link_exhausted', `EXISTS(SELECT 1 FROM nc_payment_links WHERE id=?
        AND (max_uses IS NULL OR used_count+reserved_count<max_uses))`, id))
  } else statements.push(collectionAuthority(env, actor))
  const nextRevision = newId()
  await commit(env, [...statements,
    guard(env, 'stale', `EXISTS(SELECT 1 FROM nc_payment_links l JOIN nc_payment_link_activations a ON a.link_id=l.id
      WHERE l.id=? AND COALESCE(a.pricing_revision,a.id)=? AND l.status='active' AND a.pricing_published=?)`, id, revision, publish ? 0 : 1),
    stmt(env, 'UPDATE nc_payment_link_activations SET pricing_published=?,pricing_revision=? WHERE link_id=?', publish ? 1 : 0, nextRevision, id)],
    { actor: actorLabel(actor), action: `payment_link.pricing.${decision}`, subject: id })
  return { id, published: publish, revision: nextRevision }
}

export async function readPaymentLinks(env: Bindings, actor: Actor) {
  requireMember(actor,'approve')
  return (await all(env,`SELECT l.*,a.id AS activation_id,a.pricing_published,COALESCE(a.pricing_revision,a.id) AS pricing_revision FROM nc_payment_links l
    LEFT JOIN nc_payment_link_activations a ON a.link_id=l.id ORDER BY l.created_at DESC,l.id`)).map(row=>({id:row.id,name:row.name,mode:modeOf(linkTerms(row)),status:row.status,approvalStatus:row.approval_status,preparedBy:row.created_by,approvedBy:row.approved_by,approvalMode:row.approval_mode,basis:row.basis_hash,activated:!!row.activation_id,pricingPublished:!!row.pricing_published,pricingRevision:row.pricing_revision,revision:row.revision,path:`/pay-links/${row.id}`,maxUses:row.max_uses,uses:row.used_count,reserved:row.reserved_count,terms:linkTerms(row)}))
}
