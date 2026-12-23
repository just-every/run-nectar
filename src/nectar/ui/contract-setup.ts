import type { Actor } from '../actor'
import { can } from '../actor'
import type { Row } from '../core'
import { formatDate, formatPeriod } from '../dates'
import { area, cents, details, form, h, hidden, table } from './html'

export function contractSetupBody(p:Row,actor:Actor) {
  const payload=p.payload,plan=payload.plan,impact=p.impact,issues=impact.unresolvedAmbiguities??[]
  const manual=payload.input.ambiguities??[]
  const currency=plan.customer.currency??'USD',unit=currency==='USD'?'$':`${currency} `,amount=(value:number)=>cents(value,currency)
  return h`<h2>Contract-to-billing setup</h2><p>${plan.subscription.create?'Create the quoted customer, catalog and subscription':'Apply the quoted amendment to the existing subscription'}. ${p.status==='approved'?'The approved setup is installed in ordinary billing.':'Nothing changes until approval.'}</p>
    <p>${plan.customer.name} · ${plan.customer.billingEmail}<br>Billing starts ${formatDate(plan.subscription.effectiveDate)}. ${impact.periods.length} ${impact.periods.some((v:Row)=>v.billing)?'bills':'monthly service periods'} are previewed${plan.subscription.evergreen?', because the plan has no end date. Nobody is billed ahead of time':''}.</p>
    <p class="hint">Agent-read source: ${payload.source.name} · ${payload.source.execution_reference}. Execution is buyer-recorded; Nectar has not verified a signature or signer authority.</p>
    <p class="hint">Optional original files are limited to 256,000 bytes in this installation; exact executed text is also accepted without a file.</p>
    <p><a class="download" href="/app/proposals/${p.id}/source">Download the recorded source</a></p>
    ${details({'Executed source text':payload.source.text,'Source digest':payload.source.sha256},'Read the executed source')}
    <h3>Quoted settings</h3><ul class="quotes">${impact.quotes.map((q:Row)=>h`<li><strong>${quoteLabel(q.field)}</strong><blockquote>${q.quote}</blockquote></li>`)}</ul>
    ${plan.billingEntity ? h`<h3>Selected billing entity and routing</h3>${table(['Field','Approved value'],Object.entries({ 'Legal entity': plan.billingEntity.route.legalName, Address: plan.billingEntity.route.address, EIN: plan.billingEntity.route.ein, 'Tax registration': plan.billingEntity.route.taxRegistration, 'Entity revision': plan.billingEntity.revision, 'Processor account': plan.billingEntity.route.processorAccountRef, 'Ledger company': plan.billingEntity.route.ledgerCompanyRef, 'Payment terms': `Net ${plan.invoiceContent.paymentTermsDays}` }).map(([key,value])=>[key,String(value)]))}<p class="hint">Owner-recorded routing intent. Provider charges and ledger postings have not been verified. Entity setup approval requires the owner.</p>` : ''}
    <h3>Billing setup</h3>${table(['Product','Price','Amount$','Taxable'],plan.prices.map((price:Row)=>[plan.products.find((v:Row)=>v.id===price.product)?.name??'',price.nickname||price.kind,price.pricing?price.pricing.model:`${unit}${price.amount}`,price.taxable?'Yes':'No']))}
    ${plan.invoiceContent ? h`<h3>Invoice terms and fields</h3>${table(['Field','Value'],Object.entries({ 'Payment terms': `Net ${plan.invoiceContent.paymentTermsDays}`, 'Purchase order': plan.invoiceContent.poNumber || (plan.invoiceContent.poRequired ? 'Required; missing' : 'Not required'), Memo: plan.invoiceContent.memo, ...plan.invoiceContent.customFields }).map(([key,value])=>[key,String(value)]))}<p class="hint">Due-date previews assume each invoice is issued at its service-period end. A later issue date moves the due date by the same number of calendar days.</p>` : ''}
    <h3>Full service-period preview</h3><p>Subtotal ${amount(impact.totals.subtotalCents)} · tax ${amount(impact.totals.taxCents)} · total ${amount(impact.totals.totalCents)}.</p>
    ${table(['Year','Service period','Subtotal$','Tax$','Total$'],impact.annualTotals.map((y:Row)=>[y.year,formatPeriod(y.from,y.to),amount(y.subtotalCents),amount(y.taxCents),amount(y.totalCents)]))}
    ${table(['Service period','Due if issued at period end','Subtotal$','Tax$','Total$'],impact.periods.map((v:Row)=>[formatPeriod(v.period.start,v.period.end),formatDate(v.dueDate),amount(v.calculation.subtotalCents),amount(v.calculation.taxCents),amount(v.calculation.totalCents)]))}
    <h3>Preview assumptions</h3><ul>${impact.assumptions.map((a:Row)=>h`<li>${a.label}${a.period?h` · ${a.period}: ${a.quantity}`:''}</li>`)}</ul>
    ${issues.length?h`<h3>Resolve before approval</h3><ul class="flags">${issues.map((a:Row)=>h`<li>${a.issue}${a.period?h` (${a.period})`:''}</li>`)}</ul><p>Unsupported billing terms stay blocked until Nectar can enforce them.</p>`:''}
    ${(impact.resolvedAmbiguities??[]).length?h`<h3>Recorded human resolutions</h3><ul>${impact.resolvedAmbiguities.map((a:Row)=>h`<li>${a.issue}<p>${a.resolution}</p></li>`)}</ul>`:''}
    ${p.status==='pending'&&!p.stale&&issues.length&&manual.length&&actor.kind==='member'&&can(actor,'records')?form('setup.resolve','/app/proposals/{id}',h`${hidden('proposal',p.id)}${manual.map((a:Row)=>area(a.issue,'resolution',a.resolution??'',true,3))}`,'Prepare resolved proposal',{primary:true}):''}
    ${p.result?.subscription?h`<p><a class="button" href="/app/subscriptions/${p.result.subscription}">Open the billing subscription</a></p>`:''}`
}

function quoteLabel(field:string) {
  const [kind,key]=field.split('.')
  if (kind === 'entity') return ({id:'Selected billing entity',processor_account_ref:'Processor account routing',ledger_company_ref:'Ledger company routing'} as Record<string,string>)[key] ?? 'Billing entity and routing'
  if (kind === 'invoice') return key === undefined ? 'Invoice requirements' : ({ paymentTermsDays: 'Invoice payment terms', poRequired: 'Required purchase order', poNumber: 'Purchase order number', memo: 'Invoice memo', customFields: 'Invoice custom fields' } as Record<string,string>)[key] ?? 'Invoice requirement'
  const labels:Record<string,string>={customer:'Customer',subscription:'Subscription and service dates',catalog:'Catalog price',items:'Service item',ramps:'Dated item change',commitments:'Minimum commitment',included:'Included usage',exceptions:'Contract exception',usage_assumptions:'Usage scenario'}
  return `${labels[kind]??kind}${key===undefined?'':` ${/^\d+$/.test(key)?Number(key)+1:key}`}`
}
