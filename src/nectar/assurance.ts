import { MOVE_KIND, moveInvestigationEvidence } from './movein/investigations'
// Current assurance coverage: recorded source controls versus ingested usage, and signed seat and ramp
// steps versus issued invoices. A scan owns only case records. Financial fixes keep their existing approvals.
import type { Bindings } from '../auth.server'
import { actorLabel, requireCapability, requireMember, type Actor } from './actor'
import { subscriptionCalendar } from './billing-plan'
import { all, canonical, commit, fingerprint, guard, insist, newId, now, one, parseJson, stmt, type Row } from './core'
import { cents } from './decimal'
import { addDays, isMonth } from './dates'
import { assertSameCurrency, billingCurrency } from './currency'
import { rampCorrectionNotice } from './draft-correction-mail'
import { customerText } from './locale'
import type { Input } from './input'
import { activeSegments } from './lifecycle-math'
import { lifecycleHistory, lifecycleIntervals } from './lifecycle-records'
import { controlTotals } from './reconciliation'
import { RAMP_KIND, rampEvidence } from './assurance-ramps'
import { TRUEUP_KIND, trueUpEvidence } from './assurance-commitments'
import { CREDIT_KIND, creditEvidence } from './assurance-credits'
import { ACCESS_KIND, accessEvidence } from './assurance-access'
import { CLOSE_KINDS, closeTieout } from './close-tieout'
import { PAID_KIND, paidAccessEvidence } from './assurance-paid-access'

// Each detector compares signed terms with recorded facts and returns one evidence record per subject.
// Built on use: the detector modules import doors that import this one.
const detectors = (): Record<string, (env: Bindings) => Promise<Row[]>> => ({
  [RAMP_KIND]: rampEvidence, [TRUEUP_KIND]: trueUpEvidence, [CREDIT_KIND]: creditEvidence, [ACCESS_KIND]: accessEvidence, [PAID_KIND]: paidAccessEvidence, [MOVE_KIND]: moveInvestigationEvidence,
})

function investigator(actor: Actor) {
  requireCapability(actor, 'read')
  requireCapability(actor, 'propose')
}

async function sequence(env: Bindings) {
  return (await one(env,'SELECT COALESCE(MAX(seq),0) AS seq FROM nc_audit'))!.seq
}
const unchanged = (env: Bindings, seq: number) => guard(env,'assurance_source_changed','(SELECT COALESCE(MAX(seq),0) FROM nc_audit)=?',seq)
const ownerGuard = (env: Bindings, id: string) => guard(env,'assurance_owner_unavailable',"EXISTS(SELECT 1 FROM nc_members WHERE id=? AND status='active' AND role IN ('owner','finance'))",id)

async function activeOwner(env: Bindings, id: string) {
  insist(await one(env,"SELECT id FROM nc_members WHERE id=? AND status='active' AND role IN ('owner','finance')",id),'assurance_owner_unavailable',409)
}

// No customer names, emails, event properties or caller-written evidence enter a case.
function evidence(row: Row) {
  return { kind:'usage_source_control', source:row.id, customer:row.customer, meter:row.meter, day:row.day,
    expectedCount:row.expectedCount, actualCount:row.actualCount, expectedQuantity:row.expectedQuantity,
    actualQuantity:row.actualQuantity, countDifference:row.countDifference, quantityDifference:row.quantityDifference,
    mismatch:row.mismatch, basis:row.basis }
}

async function current(env: Bindings, actor: Actor, row: Row): Promise<Row> {
  insist(!await one(env,'SELECT 1 FROM nc_customers WHERE id=? AND erased_at IS NOT NULL',row.customer_id),'assurance_case_not_found',404)
  if (CLOSE_KINDS.includes(row.kind)) {
    const period = parseJson<Row>(row.evidence_json, {}).period
    const proof = (await closeTieout(env, actor, period)).proofs.find(proof => proof.source === row.source_id)
    insist(proof, 'assurance_source_unavailable', 409)
    return proof
  }
  const detector=detectors()[row.kind]
  if(detector) {
    const compared=(await detector(env)).find(c=>c.source===row.source_id)
    insist(compared,'assurance_source_unavailable',409)
    return compared
  }
  const control=await one(env,'SELECT day FROM nc_usage_controls WHERE id=?',row.source_id)
  insist(control,'assurance_source_unavailable',409)
  const compared=(await controlTotals(env,actor,control.day.slice(0,7))).find(c=>c.id===row.source_id)
  insist(compared,'assurance_source_unavailable',409)
  return evidence(compared)
}

const project = (row: Row): Row => ({...row,evidence:parseJson(row.evidence_json,{}),evidence_json:undefined})

export async function assuranceCases(env: Bindings, actor: Actor): Promise<Row[]> {
  requireCapability(actor,'read')
  const rows=await all(env,'SELECT a.* FROM nc_assurance_cases a JOIN nc_customers c ON c.id=a.customer_id WHERE c.erased_at IS NULL ORDER BY a.created_at,a.id')
  const live=rows.some(row=>row.kind===MOVE_KIND)?await moveInvestigationEvidence(env):[]
  return rows.map(row=>({...project(row),...(row.kind===MOVE_KIND?{stale:live.find(proof=>proof.source===row.source_id)?.basis!==row.basis_hash}:{} )}))
}

export async function assuranceCase(env: Bindings, actor: Actor, id: string): Promise<Row> {
  requireCapability(actor,'read')
  const row=await one(env,'SELECT a.* FROM nc_assurance_cases a JOIN nc_customers c ON c.id=a.customer_id WHERE a.id=? AND c.erased_at IS NULL',id)
  insist(row,'assurance_case_not_found',404)
  const live = row.kind===MOVE_KIND ? await current(env,actor,row).catch(()=>null) : null
  return {...project(row),...(row.kind===MOVE_KIND?{stale:!live||live.basis!==row.basis_hash,currentEvidence:live}:{}),observations:(await all(env,'SELECT * FROM nc_assurance_observations WHERE case_id=? ORDER BY created_at,id',id)).map(project)}
}

export async function rampCatchUpCases(env: Bindings, actor: Actor) {
  investigator(actor)
  const rows = await all(env, `SELECT a.id,a.evidence_json,c.name,c.currency FROM nc_assurance_cases a
    JOIN nc_customers c ON c.id=a.customer_id
    WHERE a.kind=? AND a.status='open' AND c.status='active' AND c.erased_at IS NULL
      AND json_extract(a.evidence_json,'$.differenceCents') > (SELECT COALESCE(SUM(amount_cents),0) FROM nc_charges
        WHERE invoice_id IS NULL AND json_extract(pricing_evidence_json,'$.assuranceCase')=a.source_id)
    ORDER BY a.checked_at DESC,a.id`, RAMP_KIND)
  return rows.map(project)
}

export async function scanAssurance(env: Bindings, actor: Actor, input: Input) {
  investigator(actor)
  const period=input.text('period',{max:7}),owner=input.text('owner',{max:100})
  insist(isMonth(period),'invalid_period')
  return await scanCases(env,actor,[period],owner,period)
}

/** One comparison pass over every detector. The scheduled run and the explicit door share it, so a repeated
 * pass is idempotent: an existing subject is rechecked in place and a new mismatch opens exactly one case. */
export async function scanCases(env: Bindings, actor: Actor, periods: string[], owner: string, subject: string, selectedProofs?: () => Promise<Row[]>) {
  await activeOwner(env,owner)
  const seq=await sequence(env), controls=(await Promise.all(periods.map(period=>controlTotals(env,actor,period)))).flat()
  const proofs:Row[]=[]
  for(const row of controls) {
    // An erased customer's source controls are retained financial facts only.
    if(await one(env,'SELECT 1 FROM nc_customers WHERE id=? AND erased_at IS NOT NULL',row.customer))continue
    proofs.push(evidence(row))
  }
  if(selectedProofs) proofs.push(...await selectedProofs())
  else for(const detect of Object.values(detectors()))proofs.push(...await detect(env))
  return await saveAssuranceProofs(env,actor,proofs,owner,subject,seq,selectedProofs?[MOVE_KIND]:['usage_source_control',...Object.keys(detectors())])
}

/** Shared case custody for explicit comparisons. Callers own no financial action. */
export async function saveAssuranceProofs(env: Bindings, actor: Actor, proofs: Row[], owner: string, subject: string, seq: number, coverage: string[], action = 'assurance.scan') {
  investigator(actor)
  await activeOwner(env,owner)
  const statements:D1PreparedStatement[]=[unchanged(env,seq),ownerGuard(env,owner)]
  const opened:string[]=[],rechecked:string[]=[]
  for(const proof of proofs) {
    const existing=await one(env,'SELECT * FROM nc_assurance_cases WHERE source_id=?',proof.source)
    if(existing) {
      const status=!proof.mismatch && existing.approved_basis===proof.basis?'resolved':'open'
      if(existing.basis_hash!==proof.basis || existing.status!==status) {
        statements.push(ownerGuard(env,existing.owner_id),...observationStatements(env,actor,existing,proof))
        rechecked.push(existing.id)
      }
      continue
    }
    if(!proof.mismatch)continue
    const id=newId(),at=now()
    opened.push(id)
    statements.push(stmt(env,"INSERT INTO nc_assurance_cases(id,customer_id,kind,source_id,owner_id,status,basis_hash,evidence_json,created_at,checked_at) VALUES(?,?,?,?,?,'open',?,?,?,?)",id,proof.customer,proof.kind,proof.source,owner,proof.basis,canonical(proof),at,at),
      stmt(env,"INSERT INTO nc_assurance_observations(id,customer_id,case_id,basis_hash,evidence_json,status,created_by,created_at) VALUES(?,?,?,?,?,'open',?,?)",newId(),proof.customer,id,proof.basis,canonical(proof),actorLabel(actor),at))
  }
  await commit(env,statements,{actor:actorLabel(actor),action,subject,detail:{coverage,compared:proofs.length,opened,rechecked}})
  return {coverage,compared:proofs.length,opened,rechecked}
}

export async function assignAssurance(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor,'approve')
  requireCapability(actor,'read')
  const id=input.text('case',{max:100}),owner=input.text('owner',{max:100})
  const row=await assuranceCase(env,actor,id)
  await activeOwner(env,owner)
  await commit(env,[ownerGuard(env,owner),guard(env,'assurance_case_changed','EXISTS(SELECT 1 FROM nc_assurance_cases WHERE id=? AND owner_id=?)',id,row.owner_id),stmt(env,'UPDATE nc_assurance_cases SET owner_id=? WHERE id=?',owner,id)],{actor:actorLabel(actor),action:'assurance.assign',subject:id,detail:{owner}})
  return {id,owner}
}

// A person confirms agreement, never waives a mismatch or approves an adjustment here.
export async function approveAssurance(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor,'approve')
  requireCapability(actor,'read')
  const seq=await sequence(env),id=input.text('case',{max:100}),basis=input.text('basis',{max:100})
  const row=await assuranceCase(env,actor,id),proof=await current(env,actor,row)
  insist(row.status==='open','assurance_case_resolved',409)
  insist(!proof.mismatch,'assurance_mismatch_remains',409)
  insist(proof.basis===basis,'assurance_source_changed',409)
  const at=now()
  await commit(env,[unchanged(env,seq),ownerGuard(env,row.owner_id),stmt(env,'UPDATE nc_assurance_cases SET approved_basis=?,approved_by=?,approved_at=? WHERE id=?',basis,actorLabel(actor),at,id)],{actor:actorLabel(actor),action:'assurance.approve',subject:id,detail:{basis}})
  return {id,basis}
}

function observationStatements(env: Bindings, actor: Actor, row: Row, proof: Row) {
  const at=now(),keepApproval=!proof.mismatch && row.approved_basis===proof.basis
  const status=keepApproval?'resolved':'open'
  return [
    stmt(env,'UPDATE nc_assurance_cases SET status=?,basis_hash=?,evidence_json=?,checked_at=?,approved_basis=?,approved_by=?,approved_at=? WHERE id=?',status,proof.basis,canonical(proof),at,keepApproval?row.approved_basis:null,keepApproval?row.approved_by:null,keepApproval?row.approved_at:null,row.id),
    stmt(env,'INSERT INTO nc_assurance_observations(id,customer_id,case_id,basis_hash,evidence_json,status,created_by,created_at) VALUES(?,?,?,?,?,?,?,?)',newId(),row.customer_id,row.id,proof.basis,canonical(proof),status,actorLabel(actor),at),
  ]
}

export async function recheckAssurance(env: Bindings, actor: Actor, input: Input) {
  investigator(actor)
  const seq=await sequence(env),id=input.text('case',{max:100}),row=await assuranceCase(env,actor,id)
  const proof=await current(env,actor,row)
  const status=!proof.mismatch && row.approved_basis===proof.basis?'resolved':'open'
  await commit(env,[unchanged(env,seq),ownerGuard(env,row.owner_id),...observationStatements(env,actor,row,proof)],
    {actor:actorLabel(actor),action:'assurance.recheck',subject:id,detail:{basis:proof.basis,mismatch:proof.mismatch,status}})
  return {id,status,evidence:proof}
}

// Bind a proposed financial fix to the current investigation and its assignee.
// Source-control cases accept ordinary amendment proposals; an over-billed seat case accepts an
// invoice credit against one of its own invoices or a catch-up on its own subscription.
export async function assuranceProposal(env: Bindings, actor: Actor, input: Input, kind: string, payload: Row) {
  if (payload.ramp_catchup === true) insist(input.has('assurance_case'), 'assurance_case_required')
  if (!input.has('assurance_case')) return null
  investigator(actor)
  const row=await assuranceCase(env,actor,input.text('assurance_case',{max:100}))
  insist(row.status==='open','assurance_case_resolved',409)
  await activeOwner(env,row.owner_id)
  if(payload.invoice_refund===true) {
    insist(kind==='amendment' && row.kind==='usage_source_control','assurance_fix_kind_unsupported',409)
    const invoice=await one(env,'SELECT customer_id FROM nc_invoices WHERE id=?',payload.invoice)
    insist(invoice?.customer_id===row.customer_id,'assurance_fix_customer_mismatch',409)
  }
  if(row.kind===MOVE_KIND) {
    insist(kind==='amendment' && payload.setup!==true && payload.payment_link!==true && payload.invoice_credit!==true,'assurance_fix_kind_unsupported',409)
    const proof=await current(env,actor,row)
    insist(proof.mismatch && proof.subscription===payload.subscription,'assurance_fix_source_mismatch',409)
    insist(proof.basis===row.basis_hash,'assurance_source_changed',409)
    return {case:row.id,owner:row.owner_id,proposer:actor.id,kind:actor.kind,moveBasis:proof.basis}
  }
  if(row.kind===RAMP_KIND) {
    if (kind === 'amendment' && payload.ramp_catchup === true) {
      return {case:row.id,owner:row.owner_id,proposer:actor.id,kind:actor.kind}
    }
    insist(kind==='amendment' && payload.invoice_credit===true,'assurance_fix_kind_unsupported',409)
    const proof=await current(env,actor,row)
    const limit=proof.direction==='over_billed' && proof.billed.some((b:Row)=>b.invoice===payload.invoice) ? -proof.differenceCents : 0
    insist(limit>0,'assurance_fix_source_mismatch',409)
    insist(cents(String(payload.amount))<=limit,'assurance_fix_exceeds_difference',409)
    return {case:row.id,owner:row.owner_id,proposer:actor.id,kind:actor.kind}
  }
  insist(kind==='amendment' && payload.setup!==true && payload.payment_link!==true && payload.invoice_credit!==true,'assurance_fix_kind_unsupported',409)
  const target=await one(env,'SELECT customer_id FROM nc_subscriptions WHERE id=?',payload.subscription)
  insist(target?.customer_id===row.customer_id,'assurance_fix_customer_mismatch',409)
  return {case:row.id,owner:row.owner_id,proposer:actor.id,kind:actor.kind}
}

const pendingRampCents = async (env: Bindings, source: string) =>
  (await one(env, "SELECT COALESCE(SUM(amount_cents),0) AS cents FROM nc_charges WHERE invoice_id IS NULL AND json_extract(pricing_evidence_json,'$.assuranceCase')=?", source))!.cents as number

/** An open case is a reference, never the authority for an amount. Read the current issued evidence. */
export async function rampCatchUpPlan(env: Bindings, id: string) {
  const row = await one(env, "SELECT * FROM nc_assurance_cases WHERE id=? AND kind=? AND status='open'", id, RAMP_KIND)
  insist(row, 'assurance_fix_kind_unsupported', 409)
  const ramps = await rampEvidence(env, row.customer_id)
  const proof = ramps.find(entry => entry.source === row.source_id)
  insist(proof?.direction === 'under_billed', 'assurance_fix_source_mismatch', 409)
  const billed = proof.billed as Row[]
  const affected = billed.filter(line => line.billedCents !== line.expectedCents)
  // A gross ramp difference is only an exact charge when its issued lines can
  // be attributed to one step and no other term changes the historical difference.
  const affectedLines = new Set(affected.map(line => line.line))
  const ambiguous = billed.some(line => line.approximateSplit) || ramps.some(other => other.source !== proof.source && other.item === proof.item &&
    (other.billed.some((line: Row) => affectedLines.has(line.line)) ||
      (other.effectiveDate < (proof.windowEnd ?? '9999-12-31') && proof.effectiveDate < (other.windowEnd ?? '9999-12-31'))))
  const unsupported = await one(env, `WITH affected_lines AS (SELECT value FROM json_each(?)),
    affected_invoices AS (SELECT value FROM json_each(?)),
    commitment_windows AS (SELECT json_extract(w.value,'$.from') AS start, json_extract(w.value,'$.to') AS end
      FROM nc_contracts c, json_each(c.terms_json,'$.commitments') w WHERE c.subscription_id=? AND c.status='approved')
    SELECT 1 FROM nc_invoice_lines l
    WHERE (l.id IN affected_lines AND (json_extract(l.evidence_json,'$.item') IS NOT ?
      OR json_type(l.evidence_json,'$.renewals') IS NOT NULL
      OR EXISTS(SELECT 1 FROM commitment_windows w WHERE w.start<l.period_end AND w.end>l.period_start)))
       OR (l.invoice_id IN affected_invoices AND l.kind='discount')
    UNION ALL SELECT 1 FROM nc_credit_notes WHERE invoice_id IN affected_invoices AND void_replacement_id IS NOT NULL LIMIT 1`,
    JSON.stringify([...affectedLines]), JSON.stringify(billed.map(line => line.invoice)), proof.subscription, proof.item)
  insist(affected.length && !ambiguous && !unsupported, 'assurance_ramp_evidence_ambiguous', 409)
  const pendingCents = await pendingRampCents(env, row.source_id)
  const amountCents = proof.differenceCents - pendingCents
  insist(amountCents > 0, 'assurance_fix_already_staged', 409)
  insist(Number.isSafeInteger(amountCents) && amountCents <= 100_000_000_000, 'invalid_amount')
  const [customer, subscription, price] = await Promise.all([
    one(env, "SELECT id,billing_email,language,currency,revision FROM nc_customers WHERE id=? AND status='active' AND erased_at IS NULL", row.customer_id),
    one(env, "SELECT * FROM nc_subscriptions WHERE id=? AND customer_id=? AND billing_mode='live'", proof.subscription, row.customer_id),
    one(env, 'SELECT currency,taxable FROM nc_prices WHERE id=?', proof.signed.price),
  ])
  insist(customer && subscription && price, 'assurance_source_unavailable', 409)
  const currency = billingCurrency(customer.currency)
  assertSameCurrency(currency, price.currency)
  // A charge dated to the missed service is available to the next eligible bill run.
  const lastServiceDay = addDays(affected.reduce((end: string, line: Row) => line.to > end ? line.to : end, proof.effectiveDate), -1)
  const start = subscription.cutover_start || subscription.start_date
  const effectiveDate = lastServiceDay < start ? start : lastServiceDay
  const [{ basis: calendar }, history, lastInvoice] = await Promise.all([
    subscriptionCalendar(env, subscription), lifecycleHistory(env, subscription.id),
    one(env, `SELECT MAX(service_end) AS end FROM (
      SELECT i.period_end AS service_end FROM nc_invoices i
      WHERE i.subscription_id=?1 AND i.status='issued' AND i.invoice_kind='recurring'
        AND json_type(i.calculation_json,'$.inputs.billing') IS NULL
      UNION ALL SELECT l.period_end FROM nc_invoices i JOIN nc_invoice_lines l ON l.invoice_id=i.id
      WHERE i.subscription_id=?1 AND i.status='issued' AND i.invoice_kind='recurring'
        AND json_extract(l.evidence_json,'$.calendar.terms.timing')='arrears' AND l.kind IN ('seat','flat','usage','metric_usage')
    )`, subscription.id),
  ])
  const intervals = lifecycleIntervals(history)
  const nextService = [start, addDays(effectiveDate, 1), lastInvoice?.end].filter(Boolean).sort().at(-1)!
  const serviceEnd = [calendar.subscription.endDate, calendar.subscription.contractEndDate, '9999-12-31'].filter(Boolean).sort()[0]!
  insist(calendar.items.some(item => {
    const from = item.from > nextService ? item.from : nextService
    const to = item.to && item.to < serviceEnd ? item.to : serviceEnd
    return calendar.prices[item.priceId].billing?.timing !== 'advance' && from < to && activeSegments(from, to, intervals).length > 0
  }), 'assurance_no_eligible_invoice', 409)
  const description = customerText(customer.language, currency).t('correction.ramp.line')
  const charge = { customer: customer.id, subscription: subscription.id, amountCents, currency, taxable: !!price.taxable, effectiveDate, description }
  const noticeDrafts = [rampCorrectionNotice(customer, proof, charge)]
  // Keep existing proposals reviewable when their quote and eligibility still hold.
  const subscriptionBasis = { id: subscription.id, start_date: subscription.start_date, cutover_start: subscription.cutover_start,
    end_date: subscription.end_date, revision: subscription.revision }
  const correctionState = await fingerprint({ proof: proof.basis, pendingCents, customer, subscription: subscriptionBasis, charge, noticeDrafts })
  return {
    normalized: { ramp_catchup: true, case: id, customer: customer.id, subscription: subscription.id, noticeDrafts },
    impact: { rampCatchUp: {
      ...charge, case: id, netBilledCents: proof.netBilledCents, expectedCents: proof.expectedCents, pendingCents, effectiveStep: proof.effectiveDate,
    } },
    basis: { subscription: [subscription.id, subscription.revision], correctionState },
    source: row.source_id,
  }
}

// A member-prepared catch-up charge cites the open under-billed case it corrects. It bills only when a
// person later approves the invoice that consumes it, and the case stays open until a recheck agrees.
export async function assuranceCharge(env: Bindings, actor: Actor, input: Input, customer: string, subscription: string | null, amountCents: number) {
  if (!input.has('assurance_case')) return null
  const seq=await sequence(env)
  const row=await assuranceCase(env,actor,input.text('assurance_case',{max:100}))
  insist(row.status==='open' && row.kind===RAMP_KIND,'assurance_fix_kind_unsupported',409)
  await activeOwner(env,row.owner_id)
  const proof=await current(env,actor,row)
  insist(proof.direction==='under_billed' && row.customer_id===customer && proof.subscription===subscription,'assurance_fix_source_mismatch',409)
  insist(amountCents+await pendingRampCents(env,row.source_id)<=proof.differenceCents,'assurance_fix_exceeds_difference',409)
  return {evidence:{assuranceCase:row.source_id,assurance:{case:row.id,owner:row.owner_id,proposer:actor.id,kind:actor.kind}},
    guards:[unchanged(env,seq),ownerGuard(env,row.owner_id),guard(env,'assurance_case_changed',"EXISTS(SELECT 1 FROM nc_assurance_cases WHERE id=? AND status='open' AND owner_id=?)",row.id,row.owner_id)]}
}

// A person runs an ordinary governed door and names the open case it corrects. The case must still show
// the mismatch this execution addresses; the link is audited with the execution and never closes the case.
export async function assuranceExecution(env: Bindings, actor: Actor, input: Input, kind: string, covers: (proof: Row) => boolean) {
  if (!input.has('assurance_case')) return null
  const row=await assuranceCase(env,actor,input.text('assurance_case',{max:100}))
  insist(row.status==='open' && row.kind===kind,'assurance_fix_kind_unsupported',409)
  await activeOwner(env,row.owner_id)
  const proof=await current(env,actor,row)
  insist(proof.mismatch && covers(proof),'assurance_fix_source_mismatch',409)
  return {case:row.id,guards:[guard(env,'assurance_case_changed',"EXISTS(SELECT 1 FROM nc_assurance_cases WHERE id=? AND status='open' AND owner_id=?)",row.id,row.owner_id)]}
}

export async function assuranceProposalGuards(env: Bindings, link: Row | null) {
  if (!link) return []
  if (link.moveBasis) {
    const row=await one(env,'SELECT * FROM nc_assurance_cases WHERE id=?',link.case)
    insist(row,'assurance_case_not_found',404)
    const proof=(await moveInvestigationEvidence(env)).find(proof=>proof.source===row.source_id)
    insist(proof?.basis===link.moveBasis,'assurance_source_changed',409)
  }
  const checks: [string,string,unknown[]][] = [
    ['assurance_proposer_unavailable',link.kind==='member'
      ? "EXISTS(SELECT 1 FROM nc_members WHERE id=? AND status='active' AND role IN ('owner','finance'))"
      : "EXISTS(SELECT 1 FROM nc_agent_keys WHERE id=? AND revoked_at IS NULL AND instr(' '||scopes||' ',' prepare ')>0)",[link.proposer]],
    ['assurance_owner_unavailable',"EXISTS(SELECT 1 FROM nc_members WHERE id=? AND status='active' AND role IN ('owner','finance'))",[link.owner]],
    ['assurance_case_changed',"EXISTS(SELECT 1 FROM nc_assurance_cases a JOIN nc_customers c ON c.id=a.customer_id WHERE a.id=? AND a.owner_id=? AND a.status='open' AND c.erased_at IS NULL)",[link.case,link.owner]],
  ]
  const guards: D1PreparedStatement[]=[]
  for (const [code,condition,params] of checks) {
    // Explain the refusal now; repeat the check atomically with the adjustment.
    insist((await one(env,`SELECT (${condition}) AS allowed`,...params))?.allowed,code,409)
    guards.push(guard(env,code,condition,...params))
  }
  return guards
}

export async function investigateMove(env: Bindings, actor: Actor, input: Input) {
  investigator(actor)
  const owner=input.text('owner',{max:100})
  return await scanCases(env,actor,[],owner,'move-in',()=>moveInvestigationEvidence(env))
}
