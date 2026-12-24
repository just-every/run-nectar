import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { reportSchedule, reportDelivery } from '../report-schedules'
import { canScheduleReceivablesExport } from '../receivables-export'
import { cents, check, details, field, form, h, page, table } from './html'
import { excludedUsage, unbilledBreakdown } from './reports'

export async function reportSchedulePage(env: Bindings,actor: Actor,url: URL) {
  const view=await reportSchedule(env,actor)
  return page('Monthly financial reports',actor,h`<p class="crumbs"><a href="/app/reports/billings">Financial reports</a></p><h1>Monthly financial reports</h1>
    ${canScheduleReceivablesExport(actor) ? h`<p><a href="/app/receivables-export">Scheduled receivables export</a></p>` : ''}
    <section class="card"><h2>Your email schedule</h2><p>Send the previous month's reports to your own email on the chosen day in the billing timezone. Reports include recorded gross receipts, available processor settlements, successful cash refunds and current AR at generation, with their exact definitions. Provider acceptance does not confirm mailbox delivery.</p>
      ${form('report.schedule','/app/report-schedule',h`${check('Email my monthly report','enabled',{checked:view.schedule.enabled})}${field('Day of month','day',{type:'number',value:view.schedule.day,hint:'Choose a day from 1 to 28.'})}`,'Save schedule')}</section>
    <section class="card"><h2>Your report history</h2>${table(['Month','Generated report','Mail outcome'],view.deliveries.map(d=>[d.period,h`<a href="/app/report-deliveries/${d.id}">${d.status === 'preparing' || d.status === 'failed' ? 'Check report status' : 'Open frozen report'}</a>`,d.status]),{empty:'No monthly reports have been generated for you.'})}</section>`,{current:'/app/billing',url})
}
export async function reportDeliveryPage(env: Bindings,actor: Actor,id: string,url: URL) {
  const d=await reportDelivery(env,actor,id),currencies=new Map(d.reports.map(r=>[r.metric as string,r.reportingCurrency]))
  if (d.csv === null) return page('Monthly report status',actor,h`<p class="crumbs"><a href="/app/report-schedule">Your report schedule</a></p>
    <h1>Financial reports · ${d.period}</h1><p>Mail outcome: ${d.status}. No snapshot is available.</p>
    <p>Ask the owner to check the daily run. If it is still running, wait and check again. Do not repeat the run or resend the report.</p>
    <p><a href="/app/reports/billings?period=${d.period}">Open live reports for this month</a> to check current figures. These can change after billing, correction or erasure.</p>`,{current:'/app/billing',url})
  return page('Frozen financial reports',actor,h`<p class="crumbs"><a href="/app/report-schedule">Your report schedule</a></p><h1>Financial reports · ${d.period}</h1><p class="lede">Frozen when generated · Mail outcome: ${d.status}</p>
    <p><a href="/app/report-deliveries/${id}.csv">Download this snapshot as CSV</a></p>
    ${d.reports.map(r=>h`<section class="card"><h2>${r.title}: ${cents(r.totalCents,r.reportingCurrency)}</h2>${unbilledBreakdown(r, r.reportingCurrency)}<p>${r.definition}</p><p>Report basis: ${r.period}. Source links open the saved calculation below. Amounts stay frozen after erasure. Never bill erased usage from this report.</p>
      ${table(['Source','Customer','Contribution$'],r.entries.map(e=>[h`<a href="${e.href}">${e.number || 'Saved source'}</a>${unbilledBreakdown(e, r.reportingCurrency)}`,e.customerName,cents(e.amountCents,r.reportingCurrency)]),{empty:'No source records contribute.'})}${excludedUsage(r)}</section>`)}
    ${d.sourceEvidence.map((source:any)=>h`<section class="card" id="source-${source.metric}-${source.sourceId}"><h2>Saved source · ${source.detail.number || source.metric}</h2>${unbilledBreakdown(source.detail, currencies.get(source.metric))}<p>${source.detail.definition}</p>${table(['Source','Contribution$'],source.detail.components.map((c:any)=>[c.label,cents(c.amountCents,currencies.get(source.metric))]))}${details(source.detail,'Frozen lines, calculation and source evidence')}<p><a href="${source.sourcePath}">Open current source</a></p></section>`)}`,{current:'/app/billing',url})
}
