import type { Bindings } from '../auth.server'
import { operatorMail } from '../mail.server.mjs'
import { business } from './business'
import { NectarError, all, commit, guard, newId, now, one, readsTogether, stmt } from './core'
import { addMonths, localDate } from './dates'
import { report, reportInvoice, type Report } from './reports'
import type { ReadOnce } from './financial-reports'
import { reportsCsvLines } from './report-csv'
import { freezeReport } from './report-parts'
import { memberCapabilities, type Actor, type Role } from './actor'
import { plainMoney } from './decimal'
import { esc } from './ui/html'

/** GOV-001: scheduled reports reach only members who can read reports and export. */
const reportReader=(role:Role,custom:string|null)=>{const held=memberCapabilities(role,custom);return held.has('export')&&(held.has('read')||held.has('read.reports'))}

/** One frozen current-record snapshot of the previous month per opted-in member.
 * Reserving before reading makes overlapping cron invocations and restarts safe.
 * A claimed send is never automatically repeated: its outcome may be unknown. */
export async function sendScheduledReports(env: Bindings, instant=Date.now()) {
  const b=await business(env)
  if(!b)return
  const day=localDate(instant,b.timezone),period=addMonths(`${day.slice(0,7)}-01`,-1).slice(0,7)
  const rows=(await all(env,`SELECT m.id,m.email,m.name,m.role,r.capabilities AS custom,s.revision FROM nc_members m
    JOIN nc_report_schedules s ON s.member_id=m.id LEFT JOIN nc_roles r ON r.id=m.custom_role_id
    WHERE m.status='active' AND s.enabled=1 AND s.day<=?`,Number(day.slice(8)))).filter(member=>reportReader(member.role as Role,member.custom))
  for(const member of rows){
    const id=newId()
    if(await one(env,'SELECT 1 FROM nc_report_deliveries WHERE member_id=? AND period=?',member.id,period))continue
    try{
      await commit(env,[guard(env,'stale','NOT EXISTS(SELECT 1 FROM nc_report_deliveries WHERE member_id=? AND period=?)',member.id,period),
        stmt(env,"INSERT INTO nc_report_deliveries(id,member_id,period,status,generated_at) VALUES (?,?,?,'preparing',?)",id,member.id,period,now())],
        {actor:'system:reports',action:'report.reserve',subject:id,detail:{period,member:member.id,scheduleRevision:member.revision}})
    }catch(error){if(error instanceof NectarError&&error.code==='stale')continue;throw error}
    let status='failed',provider:string|null=null
    try {
      const actor:Actor={id:member.id,email:member.email,name:member.name,role:member.role as Role,kind:'member',sessionId:null,
        capabilities:memberCapabilities(member.role as Role,member.custom)}
      const seq=(await one(env,'SELECT COALESCE(MAX(seq),0) AS seq FROM nc_audit'))!.seq
      // Reads made side by side travel together, so a report over many bills and plans stays within one run's queries.
      const together=readsTogether(env)
      // The guard below refuses the snapshot when anything changed since `seq`, so each report is read once for all its entries.
      const read=new Map<string,Promise<unknown>>()
      const once:ReadOnce=(load,key)=>{
        if(!read.has(key))read.set(key,load())
        return read.get(key) as ReturnType<typeof load>
      }
      // A copy, because the links of these entries change below.
      const reports:Report[]=await Promise.all(['billings','collections','settlements','refunds','ar','credits','tax','unbilled','credit-balances'].map(async metric=>
        structuredClone(await report(together,actor,metric,new URL(`https://report.invalid/?period=${period}`),once))))
      const sourceEvidence=await Promise.all(reports.flatMap(r=>r.entries.map(async entry=>{
        const sourcePath=entry.href
        const detail=await reportInvoice(together,actor,r.metric,entry.invoiceId,new URL(sourcePath,env.AUTH_ORIGIN),once)
        entry.sourcePath=sourcePath
        entry.href=`/app/report-deliveries/${id}#source-${r.metric}-${entry.invoiceId}`
        return {metric:r.metric,sourceId:entry.invoiceId,sourcePath,detail}
      })))
      await commit(env,[guard(env,'report_source_changed','(SELECT COALESCE(MAX(seq),0) FROM nc_audit)=?',seq),
        ...freezeReport(env,id,reports,sourceEvidence,reportsCsvLines(reports))],
        [{actor:'system:reports',action:'report.snapshot',subject:id,detail:{period}},{actor:'system:reports',action:'report.mail.claim',subject:id,detail:{period,member:member.id,scheduleRevision:member.revision}}])
      const current=await one(env,`SELECT m.id,m.role,r.capabilities AS custom FROM nc_members m JOIN nc_report_schedules s ON s.member_id=m.id LEFT JOIN nc_roles r ON r.id=m.custom_role_id
        WHERE m.id=? AND m.email=? AND m.status='active' AND s.enabled=1 AND s.revision=?`,member.id,member.email,member.revision)
      const eligible=current&&reportReader(current.role as Role,current.custom)
      status='suppressed'
      const mail=operatorMail(env)
      if(eligible&&mail&&env.MAIL_FROM){
        const link=new URL(`/app/report-deliveries/${id}`,env.AUTH_ORIGIN).href
        const left=(r:Report)=>r.excluded?.length?` Not in this total: usage of erased customers in ${new Set(r.excluded.map(e=>e.sourceId)).size} service period(s), listed in the report.`:''
        const figures=reports.map(r=>{
          const currency = r.reportingCurrency ?? 'USD'
          const usage = r.currentUsageCents === undefined || r.pendingCorrectionCents === undefined ? ''
            : ` Current usage ${currency} ${plainMoney(r.currentUsageCents)} plus pending corrections ${currency} ${plainMoney(r.pendingCorrectionCents)}.`
          return `${r.title}: ${currency} ${plainMoney(r.totalCents)} (${r.period}).${usage}${left(r)} ${r.definition}`
        }).join('\n\n')
        status='uncertain'
        try {
          const result=await mail.send({deliveryId:`financial-report-${id}`,from:env.MAIL_FROM,to:[member.email],subject:`Financial reports: ${period}`,
            text:`${figures}\n\nFrozen report and CSV (sign in): ${link}`,html:`<pre>${esc(figures)}</pre><p><a href="${esc(link)}">Sign in for the frozen report and CSV</a></p>`,headers:{'Auto-Submitted':'auto-generated'}})
          status=result.status==='accepted'?'accepted':result.status==='development'?'suppressed':result.status==='rate_limited'?'rejected':result.status
          provider=result.providerMessageId??null
        }catch{status='uncertain'}
      }
    }catch{status='failed'}
    await commit(env,[stmt(env,'UPDATE nc_report_deliveries SET status=?,provider_ref=? WHERE id=?',status,provider,id)],
      {actor:'system:reports',action:'report.delivery',subject:id,detail:{period,status,provider}})
  }
}
