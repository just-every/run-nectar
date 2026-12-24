import { planInvoiceRefundCorrection, checkedRefundCorrection } from './invoice-refund-correction'
import { executeRefundCorrection, prepareInvoiceRefund, proposalRefund } from './invoice-refunds'
import { accountContactHold } from './cadence-holds'
import { collectionDiagnosis, collectionProposerGuards } from './collection-diagnosis'
import { assuranceProposal, assuranceProposalGuards, rampCatchUpPlan } from './assurance'
import { rampCatchUpCharge } from './one-time-charges'
import { amendmentPlan, correctionPlan } from './draft-correction-plan'
import { planInvoiceCredit, invoiceCreditStatements } from './credit-correction'
import { deliverCorrectionMail } from './credit-correction-mail'
import { creditPolicy, dayAbove } from './credit-policy'
import { draftCorrectionPlan, draftCorrectionMailStatements, deliverDraftCorrectionMail } from './draft-correction-mail'
import { approveCardPayments, cardPaymentLines, cardsSeen, lineAnswers } from './card-payments'
import { setAsides, WHOLE } from './set-aside'
import { setupPlan } from './setup-plan'
import { applySubscriptionCancel, applySubscriptionChange, subscriptionCancelPlan, subscriptionChangePlan } from './subscription-proposals'
import { invoiceCopyPlan, sendInvoiceCopy } from './invoice-copy'
import { cardLinkState, openCardLink } from './card-link'
import { cardLinkPlan } from './card-link-proposal'
import { billCorrectionStatements, invoiceCorrectionPlan } from './bill-to'
import { invoiceDeliveryStatus } from './invoice-delivery'
import { ONE_PER_PLAN } from './planned-bill-sql'
import { setupStatements } from './setup-apply'
import { billChanges, billImpactNow, deliverOneOffInvoice, oneOffInvoicePlan, oneOffInvoiceState, oneOffInvoiceStatements, oneOffReferenceGuard, repeatedOneOffInvoice, saidCardPayment } from './invoice-proposals'
import { billedLater, decideBillPlan, planBills, proposeBillPlan } from './bill-plans'
import { offerPlan, offerState, offerStatements } from './offer-proposals'
import { alertStatements } from './notifications'
import { deliverAlerts } from './notification-mail'
// Agent-prepared work. An agent (or a person) proposes; a person approves.
// Nectar computes every amount itself with the rating engine; a proposal's
// own numbers are never trusted. Each proposal records the source versions it
// was prepared against (`basis`); approval re-reads them and refuses a stale
// proposal. Approving a data correction re-prepares a draft bill run but
// approves no invoice: those still need their own approval.
import type { Bindings } from '../auth.server'
import { actorLabel, requireCapability, requireMember, type Actor } from './actor'
import { requireFreshFactor } from './mfa'
import { requireBusiness, type Business } from './business'
import { all, canonical, commit, fingerprint, guard, insist, newId, now, one, parseJson, stmt, type Row } from './core'
import { addDays } from './dates'
import { requirePrice } from './catalog'
import { Input } from './input'
import { basisKey, reminderBasis, reminderDraft } from './collections'
import { ingestStatements, screen, type RawEvent } from './usage'
import { notIssuedGuard } from './subscriptions'
import { prepareRun } from './billruns'
import { priceChangePlan } from './price-migrations'
import { cadenceSourceGuard, cadenceSourceSequence } from './cadence-policy'

const KINDS = ['amendment', 'price_change', 'usage_correction', 'collection'] as const
/** The amendments that are not contract terms. Each is a flag set to true in the payload. */
const REQUESTS = ['payment_link', 'one_off_invoice', 'setup', 'invoice_credit', 'invoice_refund', 'invoice_copy', 'invoice_correction', 'subscription_change', 'subscription_cancel', 'card_link']
type Kind = typeof KINDS[number]

// Discovery evaluates the ordinary customer plan one invoice at a time. Only
// the explicit AP proposal selects a different recipient and requires a PO.
export async function collectionPlanFacts(env: Bindings, customer: string, focus?: { invoice: string; purpose: 'discovery' | 'ap_request' }) {
  const basis = await reminderBasis(env, customer, focus?.invoice)
  insist(!(await accountContactHold(env, basis.customer.id)).held, 'collection_account_disputed', 409)
  insist(basis.overdue.length, 'nothing_overdue', 409)
  const diagnoses = await collectionDiagnosis(env, basis.customer.id, basis.overdue)
  let recipient = String(basis.customer.billing_email ?? '').toLowerCase()
  if (focus?.purpose === 'ap_request') {
    const diagnosis = diagnoses[0]
    insist(diagnosis.cause === 'missing_po' && diagnosis.apRecipient, 'ap_rejection_required', 409)
    recipient = diagnosis.apRecipient
  }
  insist(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient), 'invalid_recipient')
  return { basis, diagnoses, recipient }
}

export async function collectionPlan(env: Bindings, payload: Row) {
  const invoice = payload.invoice
  insist(invoice === undefined || (typeof invoice === 'string' && invoice.length > 0 && invoice.length <= 100), 'invalid_invoice')
  const { basis, diagnoses, recipient } = await collectionPlanFacts(env, String(payload.customer ?? ''),
    invoice === undefined ? undefined : { invoice, purpose: 'ap_request' })
  let draft: { subject: string; body: string }
  if (invoice !== undefined) {
    const diagnosis = diagnoses[0]
    draft = {
      subject: `Purchase order needed for invoice ${diagnosis.number}`,
      body: `Hello,\n\nAccounts payable reported that invoice ${diagnosis.number} is missing a purchase order. Please reply with the purchase order number for this invoice so we can update our records.\n\n${basis.business.legal_name}`,
    }
  } else {
    draft = reminderDraft(basis)
    const expired = diagnoses.filter(diagnosis => diagnosis.cause === 'expired_card')
    if (expired.length) draft.body = draft.body.replace('If you have already paid,',
      `${expired.map(diagnosis => `The payment attempt for invoice ${diagnosis.number} was declined because the card ending ${diagnosis.card!.last4} expired. Please contact us to arrange an updated payment method.`).join('\n')}\n\nIf you have already paid,`)
  }
  insist(payload.recipient === undefined || payload.recipient === recipient, 'collection_recipient_changed', 409)
  const normalized = { customer: basis.customer.id, ...(invoice === undefined ? {} : { invoice }), recipient, subject: draft.subject, body: draft.body }
  // Saved wording is immutable; a new proposal is required after any source change.
  insist(payload.subject === undefined || payload.subject === draft.subject, 'collection_wording_changed', 409)
  insist(payload.body === undefined || payload.body === draft.body, 'collection_wording_changed', 409)
  const source = { balances: basisKey(basis), customer: basis.customer, diagnoses, recentPayments: basis.recentPayments }
  return { normalized, impact: { currency: basis.currency, overdue: basis.overdue, balanceCents: basis.balanceCents, recentPayments: basis.recentPayments, diagnoses,
    boundary: 'Human-approved downloadable reminder only. No message send, hosted recovery or debit authority.' },
    basis: { ...source, collectionKey: await fingerprint({ normalized, source }) } }
}

async function plan(env: Bindings, kind: Kind, payload: Row, saved = false):Promise<{normalized:Row;impact:any;basis:Row;sameFacts?:(row:Row)=>Promise<boolean>}> {
  if (kind === 'amendment' && payload.ramp_catchup === true) return await rampCatchUpPlan(env, payload.case)
  const business = await requireBusiness(env)
  if (kind === 'amendment' && payload.invoice_refund === true) return planInvoiceRefundCorrection(env,payload)
  if (kind === 'amendment' && payload.invoice_credit === true) return await planInvoiceCredit(env,business,payload,saved)
  if (kind === 'amendment' && payload.payment_link === true) return await offerPlan(env,business,payload,saved)
  if (kind === 'amendment' && payload.one_off_invoice === true) return await oneOffInvoicePlan(env,business,payload,saved)
  if (kind === 'amendment' && payload.setup === true) return await setupPlan(env,business,payload,saved)
  if (kind === 'amendment' && payload.invoice_copy === true) return await invoiceCopyPlan(env,payload)
  if (kind === 'amendment' && payload.card_link === true) return await cardLinkPlan(env,payload)
  if (kind === 'amendment' && payload.invoice_correction === true) return await invoiceCorrectionPlan(env,payload)
  if (kind === 'amendment' && payload.subscription_change === true) return await subscriptionChangePlan(env,payload)
  if (kind === 'amendment' && payload.subscription_cancel === true) return await subscriptionCancelPlan(env,payload)
  if (kind === 'amendment') return await draftCorrectionPlan(env,kind,await amendmentPlan(env,business,payload))
  if (kind === 'price_change') return await priceChangePlan(env, business, payload, saved)
  if (kind === 'usage_correction') return await draftCorrectionPlan(env,kind,await correctionPlan(env,business,payload))
  return await collectionPlan(env, payload)
}

/** Rereads everything a proposal was prepared against. Null when any of it changed; `restated` when only this version's wording of a correction differs. */
async function currentPlan(env: Bindings, row: Row, payload: Row) {
  const prepared = await plan(env, row.kind, payload, true)
  if (canonical(prepared.basis) === canonical(parseJson(row.basis_json, {}))) return { ...prepared, restated: false }
  return await prepared.sameFacts?.(row) ? { ...prepared, restated: true } : null
}

/** The proposal door reads across every record family, so it needs full read (GOV-001). */
export async function propose(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'read')
  return await proposeDraft(env, actor, input)
}

/** A draft built behind its own read checks, such as a cited answer's credit suggestion. */
export async function proposeDraft(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'propose')
  const kind = input.text('kind', { max: 20 }) as Kind
  insist(KINDS.includes(kind), 'invalid_kind', 400, { kinds: KINDS })
  const collectionSeq = kind === 'collection' ? await cadenceSourceSequence(env) : null
  const title = input.text('title', { max: 200 })
  const payload = input.json('payload') as Row
  insist(payload && typeof payload === 'object' && !Array.isArray(payload), 'invalid_payload')
  // Reviewers and reports read these flags, so each is exactly true or absent, and a proposal asks for one thing.
  insist(payload.card_payments === undefined, 'card_payments_have_their_own_door')
  const requested = REQUESTS.filter(flag => payload[flag] !== undefined && (flag === 'payment_link' || flag === 'one_off_invoice' || payload[flag] !== false))
  for (const flag of requested) insist(kind === 'amendment' && payload[flag] === true, `invalid_${flag}`)
  insist(requested.length < 2, 'one_request_per_proposal', 400, { sent: requested })
  const oneOff = payload.one_off_invoice === true
  const rampCatchUp = payload.ramp_catchup === true
  if (rampCatchUp) insist(kind === 'amendment' && Object.keys(payload).length === 1, 'invalid_ramp_catchup_payload')
  // None rests on a signed document, so no clause is quoted; none fixes an assurance case.
  const customerRequest = payload.subscription_change === true || payload.subscription_cancel === true || payload.invoice_copy === true || payload.invoice_correction === true || payload.card_link === true
  if (customerRequest) {
    insist(!input.has('assurance_case'), 'assurance_fix_kind_unsupported', 409)
    if (actor.kind === 'member') requireMember(actor, 'records')
  }
  const evidence = (input.has('evidence') ? input.json('evidence') : {}) as Row
  insist(evidence && typeof evidence === 'object' && !Array.isArray(evidence), 'invalid_evidence')
  if (kind === 'amendment' && !rampCatchUp && !customerRequest && payload.setup !== true && payload.invoice_credit !== true && payload.invoice_refund !== true && payload.payment_link !== true && !oneOff) {
    const clauses = Array.isArray(evidence.clauses) ? evidence.clauses.filter((c: Row) => typeof c?.quote === 'string' && c.quote.trim()) : []
    insist(clauses.length, 'quoted_clause_required')
  }
  if (kind === 'usage_correction') insist(Array.isArray(evidence.sources) && evidence.sources.length, 'source_reference_required')
  if (kind === 'price_change' && payload.simulation === true && actor.kind === 'member') requireMember(actor,'records')
  if ((payload.payment_link === true || oneOff) && actor.kind === 'member') requireMember(actor, 'records')
  if (kind === 'amendment' && payload.setup === true) {
    if(actor.kind==='member')requireMember(actor,'records')
    if(Array.isArray(payload.ambiguities)&&payload.ambiguities.some((a:Row)=>a?.resolution))requireMember(actor,'records')
  }
  insist(!Object.hasOwn(evidence,'assurance'),'assurance_evidence_reserved')
  const assurance=await assuranceProposal(env,actor,input,kind,payload)
  if(assurance)evidence.assurance=assurance
  const repeated = oneOff ? await repeatedOneOffInvoice(env, payload) : null
  if (repeated) return repeated
  // A later day makes the bill a plan: approved now, issued then.
  if (oneOff && await billedLater(env, [payload])) return (await proposeBillPlan(env, actor, [{ title, payload, evidence }]))[0]
  const prepared = await plan(env, kind, rampCatchUp ? { ...payload, case: assurance!.case } : payload)
  if(kind==='amendment'&&payload.setup===true&&payload.revises){
    requireMember(actor,'records')
    const previous=await one(env,"SELECT * FROM nc_proposals WHERE id=? AND status='pending'",String(payload.revises))
    insist(previous,'proposal_not_found',404)
    const old=parseJson<Row>(previous.payload_json,{})
    insist(old.setup&&canonical(old.source)===canonical(prepared.normalized.source),'setup_source_changed',409)
    const oldIssues=(old.input?.ambiguities??[]) as Row[]
    insist(oldIssues.every(a=>(payload.ambiguities??[]).some((b:Row)=>b.issue===a.issue&&typeof b.resolution==='string'&&b.resolution.trim())),'setup_resolutions_required')
  }
  if(payload.setup===true)insist(new TextEncoder().encode(JSON.stringify([prepared.normalized,prepared.impact,prepared.basis])).length<=1500000,'setup_proposal_too_large')
  if (kind === 'collection') {
    const existing = await one(env, "SELECT id,impact_json FROM nc_proposals WHERE kind='collection' AND json_extract(basis_json,'$.collectionKey')=?", prepared.basis.collectionKey)
    if (existing) return { id: existing.id, kind, impact: parseJson(existing.impact_json, {}), replayed: true }
    evidence.collection = { diagnoses: prepared.impact.diagnoses }
  }
  // A resend after a lost answer finds the undecided refund instead of queueing it twice.
  if (payload.invoice_refund === true) {
    const existing = await one(env, "SELECT id,impact_json FROM nc_proposals WHERE kind='amendment' AND status='pending' AND prepared_by_id=? AND payload_json=? AND basis_json=? AND evidence_json=? ORDER BY created_at LIMIT 1",
      actor.id, JSON.stringify(prepared.normalized), JSON.stringify(prepared.basis), JSON.stringify(evidence))
    if (existing) return { id: existing.id, kind, impact: parseJson(existing.impact_json, {}), replayed: true }
  }
  // The same correction asked for twice waits once.
  if (payload.invoice_correction === true) {
    const same = await one(env, `SELECT id,impact_json FROM nc_proposals WHERE kind='amendment' AND status='pending' AND json_extract(payload_json,'$.invoice_correction')=1
      AND json_extract(payload_json,'$.invoice')=? AND json_extract(payload_json,'$.name')=? AND json_extract(payload_json,'$.address')=? AND json_extract(payload_json,'$.update_customer')=? AND basis_json=? ORDER BY created_at LIMIT 1`,
      prepared.normalized.invoice, prepared.normalized.name, prepared.normalized.address, prepared.normalized.update_customer ? 1 : 0, JSON.stringify(prepared.basis))
    if (same) return { id: same.id, kind, impact: parseJson(same.impact_json, {}), replayed: true }
  }
  if (payload.card_link === true) {
    const same = await one(env, "SELECT id,impact_json FROM nc_proposals WHERE kind='amendment' AND status='pending' AND json_extract(payload_json,'$.card_link')=1 AND payload_json=? AND basis_json=? ORDER BY created_at LIMIT 1", JSON.stringify(prepared.normalized), JSON.stringify(prepared.basis))
    if (same) return { id: same.id, kind, impact: parseJson(same.impact_json, {}), replayed: true }
  }
  const id = newId()
  try {
  await commit(env, [...await assuranceProposalGuards(env,assurance),...(collectionSeq === null ? [] : [cadenceSourceGuard(env,collectionSeq)]),...(oneOff ? [oneOffReferenceGuard(env, prepared.normalized.reference)] : []),...await alertStatements(env,'proposals',id,`/app/proposals/${id}`),stmt(env, "INSERT INTO nc_proposals (id, kind, title, payload_json, evidence_json, impact_json, basis_json, status, created_by, created_by_kind, created_at, prepared_by_id) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)",
    id, kind, title, JSON.stringify(prepared.normalized), JSON.stringify(evidence), JSON.stringify(prepared.impact), JSON.stringify(prepared.basis), actorLabel(actor), actor.kind, now(), actor.id)],
  { actor: actorLabel(actor), action: 'proposal.create', subject: id, detail: { kind, title } })
  } catch (error) {
    if (kind === 'collection') {
      const winner = await one(env, "SELECT id,impact_json FROM nc_proposals WHERE kind='collection' AND json_extract(basis_json,'$.collectionKey')=?", prepared.basis.collectionKey)
      if (winner) return { id: winner.id, kind, impact: parseJson(winner.impact_json, {}), replayed: true }
    }
    const winner = oneOff ? await repeatedOneOffInvoice(env, payload) : null
    if (winner) return winner
    throw error
  }
  await deliverAlerts(env,'proposals',id,actorLabel(actor))
  // A bill's impact also says how the customer pays, as things stand now.
  return { id, kind, impact: oneOff ? await billImpactNow(env, 'pending', prepared.normalized, prepared.impact) : prepared.impact }
}

export async function proposals(env: Bindings, actor: Actor) {
  requireCapability(actor, 'read')
  return await all(env, `SELECT id,kind,json_extract(payload_json,'$.invoice_credit') AS invoice_credit,json_extract(payload_json,'$.invoice_refund') AS invoice_refund,
    json_extract(payload_json,'$.ramp_catchup') AS ramp_catchup,json_extract(payload_json,'$.invoice') AS invoice,json_extract(payload_json,'$.payment_link') AS payment_link,
    json_extract(payload_json,'$.subscription_change') AS subscription_change,json_extract(payload_json,'$.subscription_cancel') AS subscription_cancel,
    json_extract(payload_json,'$.card_link') AS card_link,json_extract(payload_json,'$.invoice_copy') AS invoice_copy,json_extract(payload_json,'$.invoice_correction') AS invoice_correction,json_extract(payload_json,'$.one_off_invoice') AS one_off_invoice,json_extract(payload_json,'$.card_payments') AS card_payments,json_extract(payload_json,'$.reference') AS reference,json_extract(payload_json,'$.bill_plan') AS bill_plan,title,status,created_by,created_by_kind,created_at,decided_by,decided_at
    FROM nc_proposals WHERE ${ONE_PER_PLAN} ORDER BY status='pending' DESC,created_at DESC LIMIT 200`)
}

export async function proposalDetail(env: Bindings, actor: Actor, id: string): Promise<Row> {
  requireCapability(actor, 'read')
  const row = await one(env, 'SELECT * FROM nc_proposals WHERE id = ?', id)
  insist(row, 'proposal_not_found', 404)
  let payload = parseJson<Row>(row.payload_json, {}), impact = parseJson<any>(row.impact_json, {})
  let stale = false, changed = row
  // A list never goes stale as a whole: each payment is judged by itself, now and at the yes.
  if (payload.card_payments !== true && (row.status === 'pending' || (row.status === 'approved' && row.kind === 'collection' && payload.invoice))) {
    try {
      if (row.kind === 'collection') await collectionProposerGuards(env, row)
      // One yes covers every bill of a plan, so one that changed makes the whole plan stale.
      const others = payload.bill_plan ? await all(env, "SELECT * FROM nc_proposals WHERE status='pending' AND id<>? AND json_extract(payload_json,'$.bill_plan')=?", id, payload.bill_plan) : []
      const [current, ...rest] = await Promise.all([currentPlan(env, row, payload), ...others.map(bill => currentPlan(env, bill, parseJson(bill.payload_json, {})).catch(() => null))])
      const lost = current ? others[rest.findIndex(other => !other)] : row
      if (lost) { stale = true; changed = lost }
      // The approver reads what approval will do and send now, not an earlier version's wording.
      if (current?.restated) { payload = current.normalized; impact = current.impact }
    } catch { stale = true }
  }
  const changes = stale && payload.one_off_invoice === true ? await billChanges(env, parseJson(changed!.payload_json, {}), parseJson<Row>(changed!.impact_json, {}).invoice, parseJson(changed!.basis_json, {})) : []
  if (payload.one_off_invoice === true) impact = await billImpactNow(env, payload.bill_plan && row.status === 'approved' ? 'planned' : row.status, payload, impact)
  const assurance = parseJson<Row>(row.evidence_json, {}).assurance
  if (row.status === 'pending' && (assurance?.moveBasis || payload.ramp_catchup === true)) {
    try { await assuranceProposalGuards(env, assurance) } catch { stale = true }
  }
  const changesPrice = payload.setup === true || row.kind === 'price_change' || (row.kind === 'amendment' && (payload.kind === 'price_override' || payload.price_switch === true))
  const needsPreparation = changesPrice && row.created_by_kind === 'member' && !row.prepared_by_id
  let needsOtherApprover = changesPrice && row.created_by_kind === 'member' && row.prepared_by_id === actor.id
  const correctionMail=await one(env,'SELECT * FROM nc_credit_correction_mail WHERE proposal_id=?',id)
  const binding=await one(env,'SELECT b.request_id,r.prepared_by FROM nc_credit_correction_requests b JOIN nc_credit_requests r ON r.id=b.request_id WHERE b.proposal_id=?',id)
  const customerMessages=await all(env,'SELECT * FROM nc_draft_correction_mail WHERE proposal_id=? ORDER BY customer_id',id)
  const refundRequest=payload.invoice_refund===true?await proposalRefund(env,id):null
  const needsRefundPreparation=payload.invoice_refund===true&&!!parseJson<Row>(row.impact_json,{}).refund?.needsSecondApprover&&!refundRequest
  if(payload.invoice_refund===true&&parseJson<Row>(row.impact_json,{}).refund?.needsSecondApprover&&refundRequest?.prepared_by_id===actor.id)needsOtherApprover=true
  // The limit holds for a day, so what was already given to this customer can bring in a second person after this was prepared.
  if (payload.invoice_credit === true && row.status === 'pending' && impact.credit && !impact.credit.needsSecondApprover) {
    const day = await dayAbove(env, actor, await creditPolicy(env), impact.invoice.customer, impact.credit.amountCents, impact.invoice.currency, row.created_by_kind === 'agent' ? row.created_by : '')
    if (day.above) impact = { ...impact, credit: { ...impact.credit, needsSecondApprover: true, day: day.detail } }
  }
  const needsCreditPreparation=payload.invoice_credit===true && impact.credit?.needsSecondApprover && !binding
  needsOtherApprover=needsOtherApprover || payload.invoice_credit===true && impact.credit?.needsSecondApprover && binding?.prepared_by===actor.id
  const result = row.status === 'pending' ? null : parseJson<Row | null>(row.result_json, null), aside = setAsides(row)[WHOLE]
  const offer = payload.payment_link === true && result?.link ? { paymentLink: await offerState(env, result.link) }
    : payload.one_off_invoice === true ? { ...(payload.bill_plan ? { bills: await planBills(env, payload.bill_plan) } : {}), ...(result?.invoice ? await oneOffInvoiceState(env, result.invoice) : {}), ...(payload.card_payment ? { cardPayment: await saidCardPayment(env, id) } : {}), ...(aside ? { setAside: aside } : {}) }
    : payload.card_payments === true ? { cardPayments: await cardPaymentLines(env, row, payload) }
    : payload.card_link === true && result?.expiresAt ? { cardLink: await cardLinkState(env, actor, id, result.expiresAt) }
    : payload.invoice_copy === true && result?.notice ? { delivery: await invoiceDeliveryStatus(env, result.invoice, result.notice) } : {}
  return { ...row, ...offer, needsRefundPreparation,refundRequest, needsCreditPreparation,correctionMail,creditRequest:binding?.request_id??null,customerMessages,needsPreparation, needsOtherApprover, payload, evidence: parseJson(row.evidence_json, {}), impact, basis: parseJson(row.basis_json, {}), result, stale, ...(changes.length ? { changes } : {}), payload_json: undefined, evidence_json: undefined, impact_json: undefined, basis_json: undefined, result_json: undefined }
}

/** A person approves or rejects. Approval re-reads the basis and applies the typed change through the normal records. */
export async function decide(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  const row = await one(env, 'SELECT * FROM nc_proposals WHERE id = ?', input.text('proposal', { max: 100 }))
  insist(row, 'proposal_not_found', 404)
  insist(row.status === 'pending', 'already_decided', 409)
  const decision = input.text('decision', { max: 10 })
  insist(decision === 'approved' || decision === 'rejected', 'invalid_decision')
  const note = input.text('note', { max: 500, optional: true })
  const by = actorLabel(actor), at = now()
  const close = (result: unknown, status: string = decision) => [
    guard(env, 'stale', "EXISTS(SELECT 1 FROM nc_proposals WHERE id = ? AND status = 'pending')", row.id),
    stmt(env, 'UPDATE nc_proposals SET status = ?, decided_by = ?, decided_at = ?, decision_note = ?, result_json = ? WHERE id = ?', status, by, at, note, JSON.stringify(result ?? null), row.id),
  ]
  // The page says what becomes of the card money. A yes given there covers that and nothing else.
  if (decision === 'approved' && input.sent('cards_seen')) insist(input.text('cards_seen', { max: 4000, optional: true }) === cardsSeen(await proposalDetail(env, actor, row.id)), 'card_payment_changed', 409)
  if (parseJson<Row>(row.payload_json, {}).bill_plan) return await decideBillPlan(env, actor, row, decision, note)
  if (decision === 'rejected') {
    await commit(env, close(null), { actor: by, action: 'proposal.reject', subject: row.id, detail: { note } })
    return { id: row.id, status: 'rejected' }
  }
  const payload = parseJson<Row>(row.payload_json, {})
  if(payload.invoice_refund===true) {
    const {plan:checked}=await checkedRefundCorrection(env,row.id)
    const saved=await one(env,"SELECT id,basis_hash FROM nc_invoice_refunds WHERE json_extract(quote_json,'$.correction.proposal.id')=? AND status='pending' ORDER BY prepared_at DESC LIMIT 1",row.id)
    // Under the owner's limit one person may do both steps, so one approval does them.
    insist(saved||!checked.impact.refund.needsSecondApprover,'invoice_refund_needs_preparation',409,{next:'invoice.refund.prepare'})
    const refund=saved??await prepareInvoiceRefund(env,actor,Input.of({proposal:row.id}))
    const result=await executeRefundCorrection(env,actor,Input.of({refund:refund.id,basis:saved?saved.basis_hash:refund.basis,confirm:true}),{...row,decision_note:note})
    return {...result,refund:result.id,refundStatus:result.status,id:row.id,status:'approved'}
  }
  // Money said to be received is recorded only by someone who may record it, whoever brought it.
  if (payload.card_payment) requireCapability(actor, 'receivables')
  if (payload.card_payments === true) return await approveCardPayments(env, actor, row, payload, close, note, lineAnswers(input))
  const simulationSeq = payload.simulation === true || payload.setup === true || payload.invoice_credit === true || row.kind === 'usage_correction' || row.kind === 'amendment' || row.kind === 'collection' ? (await one(env,'SELECT COALESCE(MAX(seq),0) AS seq FROM nc_audit'))!.seq : null
  if (row.kind === 'amendment' && payload.ramp_catchup === true) {
    const prepared = await rampCatchUpPlan(env, payload.case).catch(() => null)
    insist(prepared && canonical(prepared.basis) === canonical(parseJson(row.basis_json, {})), 'proposal_stale', 409)
    const link = parseJson<Row>(row.evidence_json, {}).assurance
    insist(link?.case === payload.case, 'proposal_stale', 409)
    const charge = rampCatchUpCharge(env, actor, row.id, prepared.source, link, prepared.impact.rampCatchUp)
    const result = { charge: charge.id }
    await commit(env, [
      ...await assuranceProposalGuards(env, link),
      guard(env, 'proposal_stale', '(SELECT COALESCE(MAX(seq),0) FROM nc_audit)=?', simulationSeq),
      guard(env, 'proposal_approver_unavailable', "EXISTS(SELECT 1 FROM nc_members WHERE id=? AND role IN ('owner','finance') AND status='active')", actor.id),
      charge.statement, ...draftCorrectionMailStatements(env, row, prepared.normalized), ...close(result),
    ], { actor: by, action: 'proposal.approve', subject: row.id, detail: { kind: 'ramp_catchup', note, assuranceCase: link.case, charge: charge.id, amountCents: prepared.impact.rampCatchUp.amountCents, currency: prepared.impact.rampCatchUp.currency } })
    await deliverDraftCorrectionMail(env, row.id)
    return { id: row.id, status: 'approved', ...result }
  }
  if ((payload.setup === true || row.kind === 'price_change' || (row.kind === 'amendment' && (payload.kind === 'price_override' || payload.price_switch === true))) && row.created_by_kind === 'member') {
    insist(row.prepared_by_id, 'price_proposal_needs_preparation', 409)
    insist(row.prepared_by_id !== actor.id, 'second_approver_required', 409)
  }
  const current = await currentPlan(env, row, payload).catch(() => null)
  insist(current, 'proposal_stale', 409)
  if(payload.setup===true)insist(!(parseJson<Row>(row.impact_json,{}).unresolvedAmbiguities??[]).length,'setup_ambiguities_unresolved',409)
  const audit = { actor: by, action: 'proposal.approve', subject: row.id, detail: { kind: row.kind, note } }
  if (payload.invoice_copy === true) return { id: row.id, status: 'approved', ...await sendInvoiceCopy(env, actor, row, close, audit) }
  if (payload.invoice_correction === true) {
    const { invoice_correction: _, ...correction } = payload, applied = await billCorrectionStatements(env, actor, Input.of(correction))
    await commit(env, [guard(env, 'proposal_stale', '(SELECT COALESCE(MAX(seq),0) FROM nc_audit)=?', simulationSeq), ...applied.statements, ...close(applied.result)], [audit, ...applied.audits])
    return { id: row.id, status: 'approved', ...applied.result }
  }
  if (payload.card_link === true) {
    // It lets somebody in as the customer, as a portal session does, so it asks for the same fresh factor.
    await requireFreshFactor(env, actor)
    const opened = await openCardLink(env, row.id, payload.customer)
    await commit(env, [guard(env, 'proposal_stale', '(SELECT COALESCE(MAX(seq),0) FROM nc_audit)=?', simulationSeq), ...opened.statements, ...close(opened.result)], audit)
    return { id: row.id, status: 'approved', cardLink: await cardLinkState(env, actor, row.id, opened.result.expiresAt) }
  }
  const authorityGuards=await assuranceProposalGuards(env,parseJson<Row>(row.evidence_json,{}).assurance??null)
  const basisGuards = payload.setup===true || payload.invoice_credit===true || payload.payment_link===true || payload.one_off_invoice===true ? [] : await basisGuardStatements(env, row.kind, parseJson<Row>(row.basis_json, {}))
  basisGuards.push(...authorityGuards)
  if(simulationSeq!==null) basisGuards.push(guard(env,'proposal_stale','(SELECT COALESCE(MAX(seq),0) FROM nc_audit)=?',simulationSeq))

  if(payload.invoice_credit===true){
    const applied=await invoiceCreditStatements(env,actor,row,payload)
    await commit(env,[...basisGuards,...applied.statements,...close(applied.result)],[audit,...applied.audits])
    await deliverCorrectionMail(env,row.id)
    return {...applied.result,invoice:applied.result.id,id:row.id,status:'approved'}
  }
  if(payload.payment_link===true){
    const applied=await offerStatements(env,actor,payload,parseJson<Row>(row.impact_json,{}).offer.terms,input.flag('confirm_single'))
    await commit(env,[...basisGuards,...applied.statements,...close(applied.result)],[audit,...applied.audits])
    return {id:row.id,status:'approved',...applied.result}
  }
  if(payload.one_off_invoice===true){
    const applied=await oneOffInvoiceStatements(env,actor,payload)
    await commit(env,[...basisGuards,...applied.statements,...close(applied.result)],[audit,...applied.audits])
    return {id:row.id,status:'approved',...applied.result,...await deliverOneOffInvoice(env,actor,applied.result.invoice)}
  }
  if(payload.setup===true){
    const applied=await setupStatements(env,actor,payload,row)
    await commit(env,[...basisGuards,...applied.statements,...close(applied.result)],[audit,applied.audit])
    return {id:row.id,status:'approved',...applied.result}
  }

  if (payload.subscription_change === true) {
    const applied = await applySubscriptionChange(env, actor, row, payload)
    await commit(env, [...basisGuards, ...applied.statements, ...close(applied.result)], [audit, applied.audit])
    return { id: row.id, status: 'approved', ...applied.result }
  }
  if (payload.subscription_cancel === true) {
    const result = await applySubscriptionCancel(env, actor, payload, parseJson<Row>(row.basis_json, {}).subscription[1], { statements: [...basisGuards, ...close({ subscription: payload.subscription, endDate: payload.end_date })], audit })
    return { id: row.id, status: 'approved', ...result }
  }
  if (row.kind === 'amendment') {
    const amendment = newId()
    await commit(env, [...basisGuards, ...draftCorrectionMailStatements(env,row,payload,current.normalized.noticeDrafts),notIssuedGuard(env, payload.subscription, payload.effective_from), ...close({ amendment }),
      stmt(env, "INSERT INTO nc_amendments (id, subscription_id, kind, value, price_id, effective_from, effective_to, note, clause, status, origin, proposal_id, created_by, created_at, decided_by, decided_at, prepared_by_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', 'proposal', ?, ?, ?, ?, ?, ?)",
        amendment, payload.subscription, payload.kind, payload.value, payload.price, payload.effective_from, payload.effective_to, String(payload.note ?? ''), JSON.stringify(parseJson<Row>(row.evidence_json, {}).clauses ?? []), row.id, row.created_by, row.created_at, by, at, row.prepared_by_id),
      stmt(env, 'UPDATE nc_subscriptions SET revision = ?, updated_at = ? WHERE id = ?', newId(), at, payload.subscription)], audit)
    await deliverDraftCorrectionMail(env,row.id)
    return { id: row.id, status: 'approved', amendment }
  }
  if (row.kind === 'price_change') {
    const target = payload.target_price ? await requirePrice(env, payload.target_price) : null
    const priceId = target?.id ?? newId(), version = target?.version ?? parseJson<Row>(row.basis_json, {}).productVersion[1] + 1
    // A new price is in the currency its subscriptions bill in (the plan refuses a mix).
    const billed = target ? null : await one(env, 'SELECT c.currency FROM nc_subscriptions s JOIN nc_customers c ON c.id=s.customer_id WHERE s.id=?', parseJson<Row[]>(row.impact_json, [])[0]?.subscription)
    const statements = [...basisGuards,
      guard(env, 'stale', "EXISTS(SELECT 1 FROM nc_products WHERE id = ? AND status = 'active')", payload.product),
      ...(target ? [guard(env, 'stale', "EXISTS(SELECT 1 FROM nc_prices WHERE id = ? AND product_id = ? AND status = 'active')", priceId, payload.product)] : [
        stmt(env, "INSERT INTO nc_prices (id, product_id, version, kind, unit_amount, meter_id, taxable, nickname, origin, revision, created_by, created_at,dimensions_json,currency) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'native', ?, ?, ?,?,?)",
          priceId, payload.product, version, payload.kind, payload.unit_amount, payload.meter, payload.taxable ? 1 : 0, payload.nickname, newId(), by, at,canonical(payload.dimensions??{}), billed?.currency ?? 'USD'),
      ]),
    ]
    for (const entry of parseJson<Row[]>(row.impact_json, [])) {
      const date = entry.effective_date ?? payload.effective_date
      statements.push(notIssuedGuard(env,entry.subscription,date))
      for(const source of entry.sourceItems ?? [{id:entry.item,quantity:entry.quantity}]) {
        const item = await one(env,'SELECT * FROM nc_items WHERE id=? AND subscription_id=?',source.id,entry.subscription)
        insist(item,'proposal_stale',409)
        statements.push(guard(env,'stale','EXISTS(SELECT 1 FROM nc_items WHERE id=? AND subscription_id=? AND price_id=? AND quantity=? AND effective_from=? AND effective_to IS ?)',item.id,entry.subscription,item.price_id,source.quantity,item.effective_from,item.effective_to),
          ...(item.effective_from===date ? [stmt(env,'UPDATE nc_items SET price_id=?,quantity=?,change_id=? WHERE id=?',priceId,source.targetQuantity??source.quantity,row.id,item.id)] : [
            stmt(env,'UPDATE nc_items SET effective_to=? WHERE id=?',date,item.id),
            stmt(env,"INSERT INTO nc_items (id,subscription_id,price_id,quantity,effective_from,effective_to,change_id,origin,created_at) VALUES (?,?,?,?,?,?,?,'native',?)",newId(),entry.subscription,priceId,source.targetQuantity??source.quantity,date,item.effective_to,row.id,at),
          ]))
      }
      statements.push(stmt(env,'UPDATE nc_subscriptions SET revision=?,updated_at=? WHERE id=?',newId(),at,entry.subscription))
    }
    await commit(env, [...statements, ...close({ price: priceId, version })], audit)
    return { id: row.id, status: 'approved', price: priceId }
  }
  if (row.kind === 'usage_correction') {
    // The voids, the additions and the proposal's record land together or not at all.
    const adds = payload.add as RawEvent[]
    const write = adds.length ? ingestStatements(env, actor, await screen(env, adds), { kind: 'correction' }) : null
    const statements = [...basisGuards, ...(payload.void as Row[]).map(entry => stmt(env, "UPDATE nc_usage_events SET status = 'voided', void_reason = ? WHERE event_id = ? AND status = 'active' AND invoice_id IS NULL", `${entry.reason} (proposal ${row.id})`, entry.event_id)), ...(write?.statements ?? [])]
    const result = { voided: (payload.void as Row[]).length, added: adds.length, batch: write?.batch ?? null }
    await commit(env, [...statements,...draftCorrectionMailStatements(env,row,payload,current.normalized.noticeDrafts), ...close(result)], write ? [audit, write.audit] : audit)
    let rerun = null
    if (payload.run && await one(env, "SELECT 1 FROM nc_bill_runs WHERE id = ? AND status = 'draft'", payload.run)) {
      rerun = await prepareRun(env, actor, Input.of({ period: payload.period }))
    }
    await deliverDraftCorrectionMail(env,row.id)
    return { id: row.id, status: 'approved', ...result, rerun: rerun?.id ?? null }
  }
  // collection: the person approves the exact recipient and wording.
  const recipient = input.text('recipient', { max: 200, optional: true }) || payload.recipient
  insist(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient), 'invalid_recipient')
  const subject = input.text('subject', { max: 200, optional: true }) || payload.subject
  const body = (input.text('body', { max: 8000, optional: true }) || payload.body).replace(/\r\n/g, '\n')
  insist(recipient === payload.recipient && subject === payload.subject && body === payload.body, 'collection_approval_changed', 409)
  const reminder = await reminderBasis(env, payload.customer, payload.invoice)
  const notice = newId()
  await commit(env, [...basisGuards, ...await collectionProposerGuards(env, row), ...close({ notice }),
    stmt(env, "INSERT INTO nc_notices (id, customer_id, invoice_ids, balance_cents, recipient, subject, body, basis, status, proposal_id, created_by, created_at, approved_by, approved_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?, ?, ?, ?)",
      notice, payload.customer, JSON.stringify(reminder.overdue.map(r => r.id)), reminder.balanceCents, recipient, subject, body, basisKey(reminder), row.id, row.created_by, row.created_at, by, at),
    stmt(env, "INSERT INTO nc_tasks (id, customer_id, invoice_id, title, due_date, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, 'open', ?, ?)", newId(), payload.customer, reminder.overdue[0]?.id ?? null, `Follow up on the reminder to ${recipient}`, addDays(reminder.day, 7), by, at)], audit)
  return { id: row.id, status: 'approved', notice }
}

/** In-batch guards that the recorded basis still holds at commit time. */
async function basisGuardStatements(env: Bindings, kind: Kind, basis: Row) {
  if (kind === 'amendment') return [guard(env, 'stale', 'EXISTS(SELECT 1 FROM nc_subscriptions WHERE id = ? AND revision = ?)', basis.subscription[0], basis.subscription[1])]
  if (kind === 'price_change') return [
    guard(env, 'stale', 'COALESCE((SELECT MAX(version) FROM nc_prices WHERE product_id = ?), 0) = ?', basis.productVersion[0], basis.productVersion[1]),
    ...Object.entries(basis).filter(([key]) => key !== 'productVersion' && key !== 'ratings' && key !== 'replay').map(([id, revision]) => guard(env, 'stale', 'EXISTS(SELECT 1 FROM nc_subscriptions WHERE id = ? AND revision = ?)', id, revision)),
  ]
  if (kind === 'usage_correction') return Object.keys(basis).filter(key => key.startsWith('event:')).map(key => guard(env, 'already_billed', "EXISTS(SELECT 1 FROM nc_usage_events WHERE event_id = ? AND status = 'active' AND invoice_id IS NULL)", key.slice('event:'.length)))
  return []
}
