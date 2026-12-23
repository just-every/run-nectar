// Issues each approved later bill once, on its day in the company's calendar.
// A person approved its exact total, so another total is held, never issued. The
// invoice, its number and this record change in one step, so a missed, repeated
// or interrupted run neither drops a bill nor makes two.
import type { Bindings } from '../auth.server'
import { actorLabel, memberCapabilities, requireMember, type Actor } from './actor'
import { finaliseWithAuthority } from './billruns'
import { business as saved, requireBusiness, taxReady, type Business } from './business'
import { clockInstant } from './clock'
import { all, canonical, commit, guard, insist, NectarError, now, one, parseJson, stmt, type Row } from './core'
import { addDays, addMonthsClamped, daysBetween, localDate, requireDate, today } from './dates'
import { Input } from './input'
import { invoiceAutomation, localHour } from './invoice-automation'
import { oneOffInvoiceStatements } from './invoice-proposals'
import { manualCalculation, manualCalculationJson } from './manual-invoices'
import { deliverAlerts } from './notification-mail'
import { alertStatements, approverAlert } from './notifications'
import type { ChargeRecord } from './one-time-charges'

/** Bills in one run. The next minute takes the next ones. */
const BATCH = 10
const SYSTEM = 'system:planned-bills'
/** The scheduler. The person's saved approval of each bill is its authority. */
const scheduler = (): Actor => ({ id: SYSTEM, kind: 'member', role: 'owner', name: 'Planned bills', email: SYSTEM, sessionId: null, capabilities: memberCapabilities('owner', null) })
/** Another run is at work on the same bill. It stays planned, and the next minute reads it again. */
const RACE = ['stale', 'already_exists', 'record_is_immutable', 'reference_in_use', 'card_payment_changed', 'number_already_used']
const INVOICE = '(SELECT i.status FROM nc_invoices i WHERE i.id=b.invoice_id) AS invoice_state'
const OPEN = "status IN ('planned','held')"
/** Open, and not already issued by hand from an interrupted run. */
const CHANGEABLE = `${OPEN} AND NOT EXISTS(SELECT 1 FROM nc_invoices i WHERE i.id=nc_planned_bills.invoice_id AND i.status='issued')`

const stillDue = (env: Bindings, bill: Row) => guard(env, 'stale', `EXISTS(SELECT 1 FROM nc_planned_bills WHERE proposal_id=? AND ${OPEN} AND issue_on=?)`, bill.proposal_id, bill.issue_on)
const moneyKey = (lines: Row[]) => canonical(lines.map(line => [line.description, line.amount_cents ?? line.amountCents, !!line.taxable]))

/** Every bill whose day has come. It starts at the hour the owner set for invoices, 06:00 unless changed. */
export async function runPlannedBills(env: Bindings, instant = clockInstant(env)) {
  const company = await saved(env)
  if (!company) return { status: 'idle' }
  instant = Math.max(instant, clockInstant(env))
  if (localHour(instant, company.timezone) < (await invoiceAutomation(env)).hour) return { status: 'before_schedule' }
  // Bills held for longer never push back the ones that can go today.
  const due = await all(env, `SELECT b.proposal_id FROM nc_planned_bills b JOIN nc_customers c ON c.id=b.customer_id AND c.erased_at IS NULL
    WHERE b.${OPEN} AND b.issue_on<=? ORDER BY b.status='held',CASE WHEN b.status='held' THEN random() END,b.issue_on,b.proposal_id LIMIT ${BATCH}`, localDate(instant, company.timezone))
  const results: Row[] = []
  const failures: unknown[] = []
  // One bill that breaks never keeps the others from going out. The run still reports it.
  for (const row of due) try { results.push({ proposal: row.proposal_id, status: await issuePlannedBill(env, scheduler(), row.proposal_id) }) } catch (error) { failures.push(error) }
  if (failures.length) throw failures[0]
  return { status: 'completed', results }
}

/** Issues one approved bill, or records why it cannot go today. */
export async function issuePlannedBill(env: Bindings, actor: Actor, proposal: string): Promise<string> {
  const bill = await one(env, `SELECT b.*,${INVOICE},p.payload_json,p.impact_json,p.decided_by FROM nc_planned_bills b JOIN nc_proposals p ON p.id=b.proposal_id WHERE b.proposal_id=?`, proposal)
  if (!bill || !['planned', 'held'].includes(bill.status)) return bill?.status ?? 'missing'
  try {
    await issue(env, actor, bill)
    return 'issued'
  } catch (error) {
    if (!(error instanceof NectarError) || error.status >= 500) throw error
    if (RACE.includes(error.code)) return 'waiting'
    // The other run may have finished it meanwhile, or a person moved or cancelled it.
    const latest = await one(env, `SELECT b.status,b.issue_on,${INVOICE} FROM nc_planned_bills b WHERE b.proposal_id=?`, proposal)
    if (latest!.status !== bill.status || latest!.issue_on !== bill.issue_on) return latest!.status
    // Its invoice moved on during this try, so nothing is known to be wrong yet. The next minute finds out.
    if (latest!.invoice_state !== bill.invoice_state) return 'waiting'
    try { await hold(env, bill, error) } catch (lost) {
      if (lost instanceof NectarError && RACE.includes(lost.code)) return 'waiting'
      throw lost
    }
    return 'held'
  }
}

async function issue(env: Bindings, actor: Actor, bill: Row) {
  const company = await requireBusiness(env), invoice = await one(env, 'SELECT * FROM nc_invoices WHERE id=?', bill.invoice_id)
  const issued = () => stmt(env, "UPDATE nc_planned_bills SET status='issued',reason=NULL,detail_json=NULL,changed_by=?,changed_at=? WHERE proposal_id=?", actorLabel(actor), now(), bill.proposal_id)
  // A person issued the approved invoice by hand.
  if (invoice?.status === 'issued') return await commit(env, [issued()], { actor: actorLabel(actor), action: 'planned_bill.issued', subject: bill.proposal_id, detail: { invoice: invoice.id } })
  insist(taxReady(company), 'tax_review_required', 409)
  insist(!invoice || invoice.status === 'approved', 'invoice_discarded', 409)
  if (invoice) await refreshInvoice(env, actor, company, bill, invoice)
  else {
    const payload = { ...parseJson<Row>(bill.payload_json, {}), service_date: bill.issue_on, due_date: bill.due_on }
    const made = await oneOffInvoiceStatements(env, actor, payload, bill.decided_by)
    asApproved(bill, made.rating)
    await commit(env, [stillDue(env, bill), ...made.statements], made.audits)
  }
  const result = await finaliseWithAuthority(env, actor, Input.of({ invoice: bill.invoice_id }), issued)
  insist(!result.refused.length, 'source_changed', 409)
}

/** An earlier try stopped before the number was given. Facts that leave the money alone, such as a purchase order number, are read again. */
async function refreshInvoice(env: Bindings, actor: Actor, company: Business, bill: Row, invoice: Row) {
  const day = today(company.timezone, clockInstant(env)), charges = parseJson<Row>(bill.payload_json, {}).charges as ChargeRecord[]
  insist(await one(env, "SELECT 1 FROM nc_customers WHERE id=? AND status='active'", bill.customer_id), 'customer_not_found', 404)
  const current = await manualCalculation(env, company, bill.customer_id, charges.map(charge => charge.id), bill.issue_on, bill.due_on < day ? day : bill.due_on)
  asApproved(bill, current.rating)
  if (current.fingerprint === invoice.approved_fingerprint) return
  const lines = await all(env, 'SELECT description,amount_cents,taxable FROM nc_invoice_lines WHERE invoice_id=? ORDER BY seq', invoice.id)
  insist(moneyKey(lines) === moneyKey(current.rating.lines), 'source_changed', 409)
  await commit(env, [stillDue(env, bill), stmt(env, "UPDATE nc_invoices SET calculation_json=?,source_fingerprint=?,approved_fingerprint=? WHERE id=? AND status='approved'", manualCalculationJson(current), current.fingerprint, current.fingerprint, invoice.id)],
    { actor: actorLabel(actor), action: 'invoice.approve', subject: invoice.id, detail: { fingerprint: current.fingerprint, acknowledged: [], approvedBy: bill.decided_by, plan: bill.plan_id } })
}

/** The approval covers exactly these amounts, and the rate printed beside a tax. A small bill can come to the same cents at another rate. */
function asApproved(bill: Row, rating: { subtotalCents: number; taxCents: number; totalCents: number; tax?: Row; exceptions: Row[] }) {
  const { invoice } = parseJson<Row>(bill.impact_json, {}), money = (of: Row) => ({ subtotal_cents: of.subtotalCents, tax_cents: of.taxCents, total_cents: of.totalCents, ...(of.taxCents ? { tax_rate: Number(of.tax?.rate) } : {}) })
  const approved = money(invoice), current = money(rating)
  insist(canonical(approved) === canonical(current), 'approved_total_differs', 409, { currency: invoice.currency, approved, now: current })
  insist(!rating.exceptions.length, 'invoice_blocked', 409, rating.exceptions)
}

/** Keeps the bill in view with its reason. The minute job tries it again; people are told once for each day it was planned for. */
async function hold(env: Bindings, bill: Row, error: NectarError) {
  const detail = error.detail === undefined ? null : JSON.stringify({ detail: error.detail })
  if (bill.status === 'held' && bill.reason === error.code && bill.detail_json === detail) return
  const first = bill.status !== 'held', subject = `planned:${bill.proposal_id}:${bill.issue_on}`
  if (first) {
    // Bills approved before approval itself turned the alert on.
    const { statements, audits } = await approverAlert(env, bill.decided_by)
    if (statements.length) await commit(env, statements, audits)
  }
  await commit(env, [stillDue(env, bill),
    stmt(env, "UPDATE nc_planned_bills SET status='held',reason=?,detail_json=?,changed_by=?,changed_at=? WHERE proposal_id=?", error.code, detail, SYSTEM, now(), bill.proposal_id),
    ...(first ? await alertStatements(env, 'billrun_exceptions', subject, '/app/planned-bills?status=held') : []),
  ], { actor: SYSTEM, action: 'planned_bill.hold', subject: bill.proposal_id, detail: { reason: error.code, plan: bill.plan_id } })
  if (first) await deliverAlerts(env, 'billrun_exceptions', subject, SYSTEM)
}

/** The bills a person chose: one, or every one of the plan not issued yet. */
async function chosenBills(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  insist(input.has('proposal') !== input.has('plan'), 'proposal_or_plan_required')
  const id = input.text(input.has('plan') ? 'plan' : 'proposal', { max: 100 })
  const rows = await all(env, `SELECT * FROM nc_planned_bills WHERE ${input.has('plan') ? 'plan_id' : 'proposal_id'}=? AND ${CHANGEABLE} ORDER BY issue_on,proposal_id`, id)
  insist(rows.length, 'nothing_planned', 409)
  return rows
}

/** Stops bills that are not issued yet. Issued invoices stay as they are. */
export async function cancelPlannedBills(env: Bindings, actor: Actor, input: Input) {
  input.only(['proposal', 'plan', 'reason', 'returnTo'])
  const rows = await chosenBills(env, actor, input), reason = input.text('reason', { max: 500 }), by = actorLabel(actor)
  await commit(env, rows.flatMap(row => [
    guard(env, 'planned_bill_changed', `EXISTS(SELECT 1 FROM nc_planned_bills WHERE proposal_id=? AND ${CHANGEABLE})`, row.proposal_id),
    stmt(env, "UPDATE nc_planned_bills SET status='cancelled',reason=?,detail_json=NULL,changed_by=?,changed_at=? WHERE proposal_id=?", reason, by, now(), row.proposal_id),
    // An interrupted try can have left the approved invoice without a number.
    stmt(env, "UPDATE nc_invoices SET status='discarded' WHERE id=? AND status='approved'", row.invoice_id),
    stmt(env, `UPDATE nc_charges SET invoice_id=?1 WHERE invoice_id IS NULL AND EXISTS(SELECT 1 FROM nc_invoices WHERE id=?1 AND status='discarded')
      AND id IN (SELECT json_extract(c.value,'$.id') FROM nc_proposals p,json_each(p.payload_json,'$.charges') c WHERE p.id=?2)`, row.invoice_id, row.proposal_id),
  ]), rows.map(row => ({ actor: by, action: 'planned_bill.cancel', subject: row.proposal_id, detail: { reason, plan: row.plan_id } })))
  return { cancelled: rows.map(row => row.proposal_id as string) }
}

/** Gives a bill, or the rest of a plan, another day. The amounts stay approved. A bill keeps its days to pay, and a plan its rhythm. */
export async function movePlannedBills(env: Bindings, actor: Actor, input: Input) {
  input.only(['proposal', 'plan', 'issue_on', 'returnTo'])
  const rows = await chosenBills(env, actor, input), to = requireDate(input.text('issue_on', { max: 10 }), 'issue_on'), by = actorLabel(actor), first = rows[0].issue_on as string
  insist(to >= today((await requireBusiness(env)).timezone, clockInstant(env)), 'issue_on_in_past')
  const month = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)), sameDay = to.slice(8) === first.slice(8)
  const shift = (date: string) => sameDay ? addMonthsClamped(date, month(to) - month(first)) : addDays(date, daysBetween(first, to))
  const moved = rows.map(row => { const issue_on = shift(row.issue_on); return { proposal: row.proposal_id as string, from: row.issue_on as string, issue_on, due_on: addDays(issue_on, daysBetween(row.issue_on, row.due_on)) } })
  await commit(env, moved.flatMap((bill, index) => [
    guard(env, 'planned_bill_changed', `EXISTS(SELECT 1 FROM nc_planned_bills b WHERE b.proposal_id=? AND b.${OPEN} AND b.issue_on=? AND NOT EXISTS(SELECT 1 FROM nc_invoices i WHERE i.id=b.invoice_id))`, bill.proposal, bill.from),
    stmt(env, "UPDATE nc_planned_bills SET status='planned',issue_on=?,due_on=?,reason=NULL,detail_json=NULL,changed_by=?,changed_at=? WHERE proposal_id=?", bill.issue_on, bill.due_on, by, now(), rows[index].proposal_id),
  ]), moved.map((bill, index) => ({ actor: by, action: 'planned_bill.move', subject: bill.proposal, detail: { from: bill.from, to: bill.issue_on, dueOn: bill.due_on, plan: rows[index].plan_id } })))
  return { moved }
}
