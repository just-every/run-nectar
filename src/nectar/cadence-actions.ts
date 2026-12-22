import type { Bindings } from '../auth.server'
import { requireAny, actorLabel, canReviewDisputes, requireMember, type Actor } from './actor'
import { clockInstant } from './clock'
import { all, commit, guard, insist, newId, now, one, stmt, type Row } from './core'
import { requireDate } from './dates'
import type { Input } from './input'
import { collectibleInvoice } from './cadence-holds'
import { cadenceBasis } from './cadence-basis'
import { activeFinanceGuard, cadencePolicyRequests, cadenceSourceGuard, cadenceSourceSequence, currentCadencePolicy, ruleInCurrency } from './cadence-policy'

export async function enrollCadence(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor,'receivables')
  const seq=await cadenceSourceSequence(env)
  const invoice=await collectibleInvoice(env,input.text('invoice',{max:100}))
  insist(invoice.balance_cents>0,'nothing_owed',409)
  const segment=input.text('segment',{max:80}), terms=input.text('transfer_terms',{max:1000})
  await commit(env,[activeFinanceGuard(env,actor),cadenceSourceGuard(env,seq),
    stmt(env,'INSERT INTO nc_cadence_enrollments(invoice_id,segment,transfer_terms,recorded_by,recorded_at) VALUES (?,?,?,?,?)',invoice.id,segment,terms,actorLabel(actor),now())],
    {actor:actorLabel(actor),action:'cadence.enroll',subject:invoice.id,detail:{segment,transferTerms:terms,evidence:'operator-recorded transfer terms'}})
  const rules=(await currentCadencePolicy(env)).rules.filter(rule=>rule.segment===segment)
  return {id:invoice.id,invoice:invoice.id,segment,...(rules.length&&!rules.some(rule=>ruleInCurrency(rule,invoice.currency))
    ?{next:`No cadence rule for this segment is in ${invoice.currency}, and a minimum in other money is never compared with it. No reminder goes out until the owner prepares a rule in ${invoice.currency}.`}:{})}
}

export async function recordPromise(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor,'receivables')
  const seq=await cadenceSourceSequence(env), invoice=await collectibleInvoice(env,input.text('invoice',{max:100}))
  insist(invoice.balance_cents>0,'nothing_owed',409)
  const payDate=requireDate(input.text('pay_date',{max:10}),'pay_date'), note=input.text('note',{max:1000})
  insist(payDate>=invoice.day,'promise_date_in_past')
  const id=newId()
  await commit(env,[activeFinanceGuard(env,actor),cadenceSourceGuard(env,seq),
    stmt(env,'INSERT INTO nc_cadence_promises(id,invoice_id,pay_date,note,recorded_by,recorded_at) VALUES (?,?,?,?,?,?)',id,invoice.id,payDate,note,actorLabel(actor),now())],
    {actor:actorLabel(actor),action:'cadence.promise',subject:invoice.id,detail:{promise:id,payDate,note,pauseInclusive:true}})
  return {id:invoice.id,promise:id,payDate}
}

export async function recordDispute(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor,'receivables')
  const seq=await cadenceSourceSequence(env)
  return openDispute(env,actor,seq,{
    id:newId(),invoice:input.text('invoice',{max:100}),line:input.text('line',{max:100}),
    amount:input.integer('amount_cents',{min:1,max:9_000_000_000_000})!,reason:input.text('reason',{max:1000}),
  })
}

export async function holdPortalDispute(env: Bindings, actor: Actor, input: Input) {
  insist(canReviewDisputes(actor), 'forbidden', 403)
  const seq=await cadenceSourceSequence(env), id=input.text('dispute',{max:100})
  const request=await one(env,`SELECT p.* FROM nc_portal_invoice_disputes p JOIN nc_customers c ON c.id=p.customer_id
    WHERE p.id=? AND c.erased_at IS NULL`,id)
  insist(request,'dispute_not_found',404)
  insist(!await one(env,'SELECT 1 FROM nc_cadence_disputes WHERE id=?',id),'dispute_already_reviewed',409)
  return openDispute(env,actor,seq,{id,invoice:request.invoice_id,line:request.line_id,amount:request.amount_cents,reason:request.reason})
}

async function openDispute(env: Bindings, actor: Actor, seq: number, request: { id: string; invoice: string; line: string; amount: number; reason: string }) {
  const {id,amount,reason}=request
  const invoice=await collectibleInvoice(env,request.invoice)
  insist(invoice.balance_cents>0,'nothing_owed',409)
  const line=await one(env,'SELECT * FROM nc_invoice_lines WHERE id=? AND invoice_id=?',request.line,invoice.id)
  insist(line&&line.amount_cents>0,'positive_invoice_line_required')
  const open=invoice.disputes.filter(row=>row.line_id===line.id).reduce((sum,row)=>sum+row.amount_cents,0)
  insist(amount+open<=line.amount_cents,'dispute_exceeds_line',409)
  await commit(env,[activeFinanceGuard(env,actor),cadenceSourceGuard(env,seq),
    guard(env,'dispute_exceeds_line','COALESCE((SELECT SUM(amount_cents) FROM nc_cadence_disputes WHERE line_id=? AND resolved_at IS NULL),0)+? <= (SELECT amount_cents FROM nc_invoice_lines WHERE id=? AND invoice_id=?)',line.id,amount,line.id,invoice.id),
    stmt(env,'INSERT INTO nc_cadence_disputes(id,invoice_id,line_id,amount_cents,reason,recorded_by,recorded_at) VALUES (?,?,?,?,?,?,?)',id,invoice.id,line.id,amount,reason,actorLabel(actor),now())],
    {actor:actorLabel(actor),action:'cadence.dispute.open',subject:invoice.id,detail:{dispute:id,line:line.id,amountCents:amount,reason}})
  return {id:invoice.id,dispute:id,amountCents:amount}
}

export async function resolveDispute(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor,'receivables')
  const id=input.text('dispute',{max:100})
  const portal=await one(env,`SELECT p.invoice_id,NULL AS resolved_at FROM nc_portal_invoice_disputes p
    JOIN nc_customers c ON c.id=p.customer_id WHERE p.id=? AND c.erased_at IS NULL`,id)
  if (portal) insist(canReviewDisputes(actor), 'forbidden', 403)
  const held=await one(env,'SELECT invoice_id,resolved_at FROM nc_cadence_disputes WHERE id=?',id)
  const row=held ?? portal
  insist(row,'dispute_not_found',404)
  insist(row.resolved_at===null,'dispute_already_resolved',409)
  const outcome=input.text('outcome',{max:1000}), by=actorLabel(actor), at=now()
  const resolution=held ? [guard(env,'dispute_already_resolved','EXISTS(SELECT 1 FROM nc_cadence_disputes WHERE id=? AND resolved_at IS NULL)',id),
    stmt(env,'UPDATE nc_cadence_disputes SET resolved_by=?,resolved_at=?,outcome=? WHERE id=?',by,at,outcome,id)] : [
    guard(env,'dispute_already_reviewed','NOT EXISTS(SELECT 1 FROM nc_cadence_disputes WHERE id=?)',id),
    stmt(env,`INSERT INTO nc_cadence_disputes(id,invoice_id,line_id,amount_cents,reason,recorded_by,recorded_at,resolved_by,resolved_at,outcome)
      SELECT id,invoice_id,line_id,amount_cents,reason,'customer:'||customer_id,recorded_at,?,?,? FROM nc_portal_invoice_disputes WHERE id=?`,by,at,outcome,id)]
  await commit(env,[activeFinanceGuard(env,actor),...resolution],
    {actor:by,action:'cadence.dispute.resolve',subject:row.invoice_id,detail:{dispute:id,outcome}})
  return {id:row.invoice_id,dispute:id,status:'resolved'}
}

export async function approveCadenceStage(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor,'receivables')
  const seq=await cadenceSourceSequence(env)
  const row=await one(env,'SELECT * FROM nc_cadence_deliveries WHERE id=?',input.text('delivery',{max:100}))
  insist(row,'cadence_delivery_not_found',404)
  insist(row.status==='awaiting_approval','cadence_already_decided',409)
  const basis=await cadenceBasis(env,row.invoice_id,row.stage)
  insist(!basis.reason,'cadence_held',409,{reason:basis.reason})
  insist(basis.basisKey===row.basis_key,'cadence_source_changed',409)
  insist(input.text('recipient',{max:200})===row.recipient&&input.text('subject',{max:400})===row.subject&&input.text('body',{max:16000}).replace(/\r\n/g,'\n')===row.body,'cadence_wording_changed',409)
  await commit(env,[activeFinanceGuard(env,actor),cadenceSourceGuard(env,seq),guard(env,'cadence_already_decided',"EXISTS(SELECT 1 FROM nc_cadence_deliveries WHERE id=? AND status='awaiting_approval')",row.id),
    stmt(env,"UPDATE nc_cadence_deliveries SET status='pending',approved_by=?,approved_at=?,approval_mode='human' WHERE id=?",actorLabel(actor),clockInstant(env),row.id)],
    {actor:actorLabel(actor),action:'cadence.stage.approve',subject:row.id,detail:{invoice:row.invoice_id,stage:row.stage,basis:row.basis_key,recipient:row.recipient,subject:row.subject,body:row.body}})
  return {id:row.invoice_id,delivery:row.id,status:'pending'}
}

export async function cadenceReport(env: Bindings, actor: Actor) {
  // Collections members handle cadences (GOV-001); full readers see them too.
  requireAny(actor,['read','receivables'])
  const policy=await currentCadencePolicy(env),requests=await cadencePolicyRequests(env,actor)
  const invoices=await all(env,"SELECT i.id,i.number,i.currency,c.name AS customer_name,e.segment,e.transfer_terms FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id LEFT JOIN nc_cadence_enrollments e ON e.invoice_id=i.id WHERE i.status='issued' ORDER BY i.due_date,i.id")
  const enrolled: (Row & { lines: Row[] })[]=[]
  for(const invoice of invoices) {
    const hold=await collectibleInvoice(env,invoice.id)
    enrolled.push({...invoice,balanceCents:hold.balance_cents,collectibleCents:hold.collectibleCents,disputedCents:hold.disputedCents,paused:hold.paused,
      promisedThrough:hold.promise?.pay_date??null,hold:hold.hold,due_date:hold.due_date,disputes:hold.disputes,
      lines:await all(env,'SELECT id,seq,description,amount_cents FROM nc_invoice_lines WHERE invoice_id=? ORDER BY seq',invoice.id)})
  }
  return {policy,requests,invoices:enrolled,
    deliveries:await all(env,`SELECT d.*,i.number AS invoice_number,c.name AS customer_name,
      delivered.occurred_at AS delivered_at,bounced.occurred_at AS bounced_at,
      bounced.task_id AS bounce_task_id,t.status AS bounce_task_status
      FROM nc_cadence_deliveries d JOIN nc_invoices i ON i.id=d.invoice_id JOIN nc_customers c ON c.id=i.customer_id
      LEFT JOIN nc_cadence_mail_events delivered ON delivered.delivery_id=d.id AND delivered.event='email.delivered'
      LEFT JOIN nc_cadence_mail_events bounced ON bounced.delivery_id=d.id AND bounced.event='email.bounced'
      LEFT JOIN nc_tasks t ON t.id=bounced.task_id ORDER BY d.reserved_at DESC,d.id`),
    promises:await all(env,'SELECT * FROM nc_cadence_promises ORDER BY recorded_at DESC'),
    disputes:await all(env,`SELECT d.*,i.currency,p.id IS NOT NULL AS portal_request FROM nc_cadence_disputes d
      JOIN nc_invoices i ON i.id=d.invoice_id LEFT JOIN nc_portal_invoice_disputes p ON p.id=d.id ORDER BY d.recorded_at DESC`),
    disputeRequests:await all(env,`SELECT p.*,i.number AS invoice_number,i.currency,c.name AS customer_name,l.description AS line_description
      FROM nc_portal_invoice_disputes p JOIN nc_invoices i ON i.id=p.invoice_id JOIN nc_customers c ON c.id=p.customer_id
      JOIN nc_invoice_lines l ON l.id=p.line_id WHERE c.erased_at IS NULL AND NOT EXISTS(SELECT 1 FROM nc_cadence_disputes d WHERE d.id=p.id)
      ORDER BY p.recorded_at,p.id`),
    escalations:await all(env,'SELECT e.*,m.name AS owner_name,m.email AS owner_email,t.status AS task_status FROM nc_cadence_escalations e JOIN nc_members m ON m.id=e.assigned_member_id JOIN nc_tasks t ON t.id=e.task_id ORDER BY e.created_at DESC')}
}
