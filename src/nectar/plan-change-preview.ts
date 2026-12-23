// Issued advance service is replayed from its immutable source, using the same
// validated interval expansion and rating core as cancellation corrections.
import type { Bindings } from '../auth.server'
import { canonical,fingerprint,insist,one,parseJson,type Row } from './core'
import { replacementDiscountScope,rate,rateIntervalInvoiceService,type RatingInput,type Line } from './rating'
import { expandBillingWindows } from './interval-rating'
import { pricesById } from './inputs'
import { billingPeriodContaining,billingAnchor,dueBillingWindows } from './billing-calendar'
import { BALANCE_SQL, WRITE_OFF_NET_SQL } from './balance-sql'
import { recognitionForLine } from './revenue-allocation'
import { addDays } from './dates'
import { cardDisputedCents,uncreditedRefunds } from './refund-credits'
import { planChangeHistory } from './plan-change-history'
import { billingServiceWindows } from './billing-composition'

export async function planChangeQuote(env: Bindings, sub: Row, item: Row, target: string, quantity: number, mode: string, date: string, policy: string, newItem: string) {
  const invoice=await one(env,`SELECT i.*,${BALANCE_SQL} AS balance_cents FROM nc_invoices i JOIN nc_billing_components c ON c.invoice_id=i.id WHERE i.subscription_id=? AND i.status='issued' AND c.item_id=? AND c.nominal_start<=? AND c.nominal_end>? ORDER BY c.nominal_start DESC LIMIT 1`,sub.id,item.id,date,date)
  insist(invoice,'issued_advance_period_required',409)
  insist(!item.effective_to||date<item.effective_to,'plan_change_history_changed',409)
  const saved=parseJson<Row>(invoice.calculation_json,{}),original=saved.inputs as RatingInput
  insist(original?.billing,'issued_advance_component_required',409)
  // Carried numbered credit is a balance application after the invoice total,
  // not a discount to service consideration. Replay retains its saved evidence;
  // a new debit can spend only the live remainder through ordinary issue.
  // A charge added to a bill all in advance is the same before and after, so it takes no part in the difference.
  insist(!original.prepaid&&(!original.charges?.length||original.chargesInAdvance)&&!original.contracts&&!original.usageAdjustments?.length&&!original.renewals?.length&&!original.lifecycle?.length,'plan_change_special_terms_pending',409)
  const expanded=expandBillingWindows(original)
  const {input:current,services,service,items,prices,history,waivedService}=await planChangeHistory(env,invoice,original,expanded,item)
  insist(billingServiceWindows(original.billing)[service].terms.timing==='advance','issued_advance_component_required',409)
  // A waived price difference is not purchased consideration. Until an exact
  // paid-service basis is approved, it cannot become a later debit or credit.
  insist(!waivedService||mode==='period_end'||policy==='none','plan_change_waived_service_basis_pending',409)
  const old=current.prices[item.price_id],price=(await pricesById(env,[target]))[target]
  // A plan with seats and one without rate alike per period; the replay prices each side by its own kind.
  insist(old&&price&&['flat','seat'].includes(old.kind)&&['flat','seat'].includes(price.kind)&&canonical(old.billing)===canonical(price.billing)&&old.taxable===price.taxable,'plan_change_compatible_price_required',409)
  insist(item.price_id!==target||item.quantity!==quantity,'nothing_changes')
  const period=billingPeriodContaining(billingAnchor(original),old.billing!,date),effective=mode==='period_end'?period.end:date
  insist(effective>item.effective_from&&(!item.effective_to||effective<item.effective_to)&&(!sub.end_date||effective<sub.end_date),'invalid_effective_date')
  const issued=rate(original),before=history.length?rateIntervalInvoiceService(original,services):issued
  insist(issued.subtotalCents===invoice.subtotal_cents&&issued.taxCents===invoice.tax_cents&&issued.totalCents===invoice.total_cents,'plan_change_original_mismatch',409)
  const changed:RatingInput={...current,prices:{...current.prices,[target]:price},items:[...current.items.map(i=>i.id===item.id?{...i,to:effective}:i),{id:newItem,priceId:target,quantity,from:effective,to:current.items.find(i=>i.id===item.id)!.to,...replacementDiscountScope(current.items.find(i=>i.id===item.id)!,target)}]}
  const after=mode==='period_end'?before:rateIntervalInvoiceService(original,services.map((input,index)=>index===service?changed:input))
  insist(!after.exceptions.length,'plan_change_calculation_blocked',409,after.exceptions)
  const delta={subtotalCents:after.subtotalCents-before.subtotalCents,taxCents:after.taxCents-before.taxCents,totalCents:after.totalCents-before.totalCents}
  const actual=mode==='period_end'||policy==='none'?{subtotalCents:0,taxCents:0,totalCents:0}:delta
  insist([actual.subtotalCents,actual.taxCents,actual.totalCents].every(Number.isSafeInteger)&&Math.sign(actual.subtotalCents)===Math.sign(actual.totalCents)&&actual.subtotalCents*actual.taxCents>=0,'unsupported_plan_change_tax_delta',409)
  // A credit rests on the source invoice and any upgrade billed after it; none of it may be written off.
  if(actual.totalCents<0)insist(!await one(env,`SELECT 1 FROM nc_invoices i WHERE i.id IN (SELECT value FROM json_each(?)) AND ${WRITE_OFF_NET_SQL}>0`,JSON.stringify([invoice.id,...history.flatMap((h:Row)=>h.debit?[h.debit.id]:[])])),'plan_change_source_written_off',409)
  // Money the processor already sent back, or the card company took, is not credited again for these days.
  if(actual.totalCents<0)for(const id of [invoice.id,...history.flatMap((h:Row)=>h.debit?[h.debit.id as string]:[])]){
    insist(!(await uncreditedRefunds(env,id)).length,'processor_refund_not_credited',409)
    insist(!await cardDisputedCents(env,id),'plan_change_source_disputed',409)
  }
  const amounts=new Map<string,number>()
  for(const [lines,sign]of [[before.lines,-1],[after.lines,1]] as const)for(const [index,line]of lines.entries())for(const e of recognitionForLine(line,original,`plan-change:${sign}:${index}`).entries)amounts.set(e.period,(amounts.get(e.period)??0)+sign*e.amountCents)
  const revenue=[...amounts].filter(([,n])=>n!==0).sort(([a],[b])=>a.localeCompare(b)).map(([period,amountCents])=>({period,amountCents,basis:{method:'issued-advance-plan-before-after',sourceInvoice:invoice.id}}))
  const newItems=[...items.map(i=>i.id===item.id?{...i,to:effective}:i),{id:newItem,priceId:target,quantity,from:effective,to:item.effective_to,...replacementDiscountScope(items.find(i=>i.id===item.id)!,target)}]
  const windows=mode==='immediate'?dueBillingWindows({...original,items:newItems,prices:{...prices,[target]:price}},effective,addDays(effective,1)).flatMap(w=>{const components=w.components.filter(c=>c.itemId===newItem);return components.length?[{...w,components,period:{start:components[0].from,end:components[0].to}}]:[]}):[]
  const quote={sourceInvoice:invoice.id,sourceFingerprint:invoice.source_fingerprint,sourceBalance:invoice.balance_cents,history,effectiveDate:effective,period,policy,mode,before:{subtotalCents:before.subtotalCents,taxCents:before.taxCents,totalCents:before.totalCents},after:{subtotalCents:after.subtotalCents,taxCents:after.taxCents,totalCents:after.totalCents},delta:actual,waivedDelta:policy==='none'?delta:null,revenue,windows,originalTax:original.tax,targetPrice:price}
  return {...quote,basis:await fingerprint(quote)}
}
export async function planChangeLine(env: Bindings, change: Row, quote: Row):Promise<Line> {
  const row=(await one(env,`SELECT old.name AS old_name,i.quantity AS old_quantity,next.name AS new_name,op.nickname AS old_price,np.nickname AS new_price,op.kind AS kind FROM nc_items i
    JOIN nc_prices op ON op.id=i.price_id JOIN nc_products old ON old.id=op.product_id JOIN nc_prices np ON np.id=? JOIN nc_products next ON next.id=np.product_id WHERE i.id=?`,change.new_price_id,change.item_id))!
  // Two prices of one product carry their own names; seats show the count.
  const named=(product:string,price:string,quantity:number)=>`${product}${row.old_name===row.new_name&&row.old_price!==row.new_price&&price?` ${price}`:''}${row.kind==='seat'||row.old_quantity!==change.new_quantity?` × ${quantity}`:''}`
  return {kind:'plan_change',description:`Prorated plan change: ${named(row.old_name,row.old_price,row.old_quantity)} to ${named(row.new_name,row.new_price,change.new_quantity)}`,quantity:'1',unitAmount:'',amountCents:quote.delta.subtotalCents,taxable:quote.targetPrice.taxable,priceId:change.new_price_id,meterId:null,periodStart:quote.effectiveDate,periodEnd:quote.period.end,evidence:{rule:'saved issued-service after minus before; original invoice unchanged',change:change.id,sourceInvoice:quote.sourceInvoice,taxDeltaCents:quote.delta.taxCents,revenueEntries:quote.revenue}}
}
