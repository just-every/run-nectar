// One sale with several billing days. Its bills are prepared together and one
// person decides them together. Each is its own proposal with its own reference,
// so repeats, reads and history work as for a bill issued today; `bill_plan`
// names the first of them. planned-bills.ts issues each one on its day.
import type { Bindings } from '../auth.server'
import { actorLabel, requireCapability, requireMember, type Actor } from './actor'
import { business, requireBusiness } from './business'
import { clockInstant } from './clock'
import { all, canonical, commit, guard, insist, NectarError, newId, now, one, parseJson, stmt, type Audit, type Row } from './core'
import { customerCurrencyGuard } from './currency'
import { customerAudit, customerStatement } from './customers'
import { isDate, today } from './dates'
import { billImpactNow, oneOffInvoicePlan, oneOffReferenceGuard, readRequest, repeatedOneOffInvoice, saidCardPayment, type Party } from './invoice-proposals'
import { deliverAlerts } from './notification-mail'
import { alertStatements, approverAlert } from './notifications'
import { issuePlannedBill } from './planned-bills'

export interface PlanBill { title: string; payload: Row; evidence?: Row }

/** Whether any of these bills names a day the company's calendar has not reached. A malformed one is left for the ordinary checks to name. */
export async function billedLater(env: Bindings, payloads: Row[]) {
  const company = await business(env), day = company && today(company.timezone, clockInstant(env))
  return !!day && payloads.some(payload => { const date = (payload.bill ?? payload).service_date; return isDate(date) && date > day })
}

/** Prepares every bill of one sale, or none of them. Bills already prepared under the same reference are returned as they stand. */
export async function proposeBillPlan(env: Bindings, actor: Actor, bills: PlanBill[]) {
  requireCapability(actor, 'propose')
  if (actor.kind === 'member') requireMember(actor, 'records')
  const company = await requireBusiness(env), id = newId(), made: (Row & { id: string; replayed?: boolean })[] = []
  const statements = [], audits: Audit[] = [], by = actorLabel(actor)
  let party: Party | undefined
  for (const { title, payload, evidence = {} } of bills) {
    try {
      const { request: { reference } } = await readRequest(payload), repeated = await repeatedOneOffInvoice(env, payload)
      if (repeated) { made.push(repeated); continue }
      const first = !party, proposal = first ? id : newId()
      const prepared = await oneOffInvoicePlan(env, company, payload, false, { id, party }), { normalized } = prepared
      party ??= normalized.new_customer ? { customer: normalized.new_customer, created: true } : { customer: (await one(env, 'SELECT * FROM nc_customers WHERE id=?', normalized.customer))!, created: false }
      statements.push(oneOffReferenceGuard(env, reference), ...(first ? await alertStatements(env, 'proposals', id, `/app/proposals/${id}`) : []),
        stmt(env, "INSERT INTO nc_proposals (id,kind,title,payload_json,evidence_json,impact_json,basis_json,status,created_by,created_by_kind,created_at,prepared_by_id) VALUES (?,'amendment',?,?,?,?,?,'pending',?,?,?,?)",
          proposal, title, JSON.stringify(normalized), JSON.stringify(evidence), JSON.stringify(prepared.impact), JSON.stringify(prepared.basis), by, actor.kind, now(), actor.id))
      audits.push({ actor: by, action: 'proposal.create', subject: proposal, detail: { kind: 'amendment', title, plan: id } })
      made.push({ id: proposal, kind: 'amendment', impact: await billImpactNow(env, 'pending', normalized, prepared.impact), plan: id })
    } catch (error) {
      // A plan with a hole would lose that amount, so one bill that cannot be made stops them all.
      if (error instanceof NectarError && error.status < 500 && bills.length > 1) throw new NectarError(error.code, error.status, { bill: (payload.bill ?? payload).reference ?? null, cause: error.detail ?? null })
      throw error
    }
  }
  if (!statements.length) return made
  try { await commit(env, statements, audits) } catch (error) {
    const winners = await Promise.all(bills.map(bill => repeatedOneOffInvoice(env, bill.payload).catch(() => null)))
    if (winners.every(winner => winner !== null)) return winners
    throw error
  }
  await deliverAlerts(env, 'proposals', id, by)
  return made
}

/** The bills of one plan in the order they fall due, for the person who decides and for the agent that prepared them. */
export async function planBills(env: Bindings, plan: string) {
  const rows = await all(env, `SELECT p.id,p.status,p.impact_json,json_type(p.payload_json,'$.card_payment') AS card,b.status AS planned,b.issue_on,b.due_on,b.reason,
      CASE WHEN b.status IN ('planned','held') THEN c.billing_email END AS email_now FROM nc_proposals p LEFT JOIN nc_planned_bills b ON b.proposal_id=p.id
      LEFT JOIN nc_customers c ON c.id=b.customer_id AND c.erased_at IS NULL
    WHERE json_extract(p.payload_json,'$.bill_plan')=? ORDER BY COALESCE(b.issue_on,json_extract(p.payload_json,'$.service_date')),p.rowid`, plan)
  return await Promise.all(rows.map(async row => {
    const { invoice } = parseJson<Row>(row.impact_json, {})
    return { proposal: row.id as string, reference: invoice.reference as string, stage: (invoice.signed?.stage ?? null) as string | null, status: (row.planned ?? row.status) as string, reason: row.reason as string | null,
      issueOn: (row.issue_on ?? invoice.serviceDate) as string, dueOn: (row.due_on ?? invoice.dueDate) as string, currency: invoice.currency as string,
      subtotalCents: invoice.subtotalCents as number, taxCents: invoice.taxCents as number, totalCents: invoice.totalCents as number, tax: invoice.tax as Row, 
      // A bill still to go out uses the customer's address of its own day, not the one saved with the approval.
      emailTo: (invoice.emailTo ? row.email_now ?? invoice.emailTo : null) as string | null, customer: invoice.customer as Row, lines: invoice.lines as Row[], signed: invoice.signed as Row | undefined,
      ...(row.card ? { cardPayment: await saidCardPayment(env, row.id) } : {}) }
  }))
}

/** One decision for every waiting bill of the plan. Approval records each bill and its day; bills due today are issued at once. */
export async function decideBillPlan(env: Bindings, actor: Actor, chosen: Row, decision: 'approved' | 'rejected', note: string) {
  requireMember(actor, 'approve')
  const plan = parseJson<Row>(chosen.payload_json, {}).bill_plan as string, by = actorLabel(actor), at = now()
  const seq = (await one(env, 'SELECT COALESCE(MAX(seq),0) AS seq FROM nc_audit'))!.seq
  const rows = await all(env, "SELECT * FROM nc_proposals WHERE status='pending' AND json_extract(payload_json,'$.bill_plan')=? ORDER BY rowid", plan)
  // Someone else may have decided the plan since it was read as waiting.
  insist(rows.length, 'already_decided', 409)
  const close = (row: Row, result: unknown) => [
    guard(env, 'stale', "EXISTS(SELECT 1 FROM nc_proposals WHERE id=? AND status='pending')", row.id),
    stmt(env, 'UPDATE nc_proposals SET status=?,decided_by=?,decided_at=?,decision_note=?,result_json=? WHERE id=?', decision, by, at, note, JSON.stringify(result), row.id)]
  if (decision === 'rejected') {
    await commit(env, rows.flatMap(row => close(row, null)), rows.map(row => ({ actor: by, action: 'proposal.reject', subject: row.id, detail: { note, plan } })))
    return { id: chosen.id, status: 'rejected', plan, bills: await planBills(env, plan) }
  }
  const company = await requireBusiness(env), bills = rows.map(row => ({ row, payload: parseJson<Row>(row.payload_json, {}) }))
  // Money said to be received is recorded only by someone who may record it, whichever bill of the plan it came with.
  if (bills.some(({ payload }) => payload.card_payment)) requireCapability(actor, 'receivables')
  for (const { row, payload } of bills) {
    const current = await oneOffInvoicePlan(env, company, payload, true).catch(() => null)
    // As for a bill due today: payment details the owner added while the plan waited do not make it stale.
    insist(current && (canonical(current.basis) === canonical(parseJson(row.basis_json, {})) || await current.sameFacts(row).catch(() => false)), 'proposal_stale', 409)
  }
  const { customer: id, currency, new_customer: described } = bills[0].payload, known = await one(env, 'SELECT * FROM nc_customers WHERE id=?', id), alert = await approverAlert(env, by)
  await commit(env, [
    guard(env, 'proposal_stale', '(SELECT COALESCE(MAX(seq),0) FROM nc_audit)=?', seq),
    known ? guard(env, 'stale', 'EXISTS(SELECT 1 FROM nc_customers WHERE id=? AND revision=?)', id, known.revision) : customerStatement(env, described),
    customerCurrencyGuard(env, id, currency),
    ...bills.flatMap(({ row, payload }) => [...close(row, { invoice: payload.invoice, customer: id, plannedFor: payload.service_date }),
      stmt(env, 'INSERT INTO nc_planned_bills (proposal_id,plan_id,customer_id,invoice_id,issue_on,due_on,changed_by,changed_at) VALUES (?,?,?,?,?,?,?,?)', row.id, plan, id, payload.invoice, payload.service_date, payload.due_date, by, at)]),
    ...alert.statements,
  ], [...(known ? [] : [customerAudit(actor, described)]), ...alert.audits, ...rows.map(row => ({ actor: by, action: 'proposal.approve', subject: row.id, detail: { kind: row.kind, note, plan } }))])
  const day = today(company.timezone, clockInstant(env))
  for (const { row, payload } of bills) if (payload.service_date <= day) await issuePlannedBill(env, actor, row.id)
  return { id: chosen.id, status: 'approved', plan, customer: id, bills: await planBills(env, plan) }
}
