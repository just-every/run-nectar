// What a person must look at before a card or bank account pays a bill: Stripe Billing took money for the same days, or
// money held for the customer was kept apart from this bill. A charge that was authorized before anybody knew of it waits
// until the owner releases this one bill for a named amount. Evidence is only ever added, never taken back, so its count
// names what a person saw: anything newer makes an older release, page or ticked row out of date.
import type { Bindings } from '../auth.server'
import { actorLabel, type Actor } from './actor'
import { BALANCE_SQL } from './balance-sql'
import { requireBusiness } from './business'
import { clockInstant } from './clock'
import { all, commit, guard, insist, NectarError, one, stmt, type Row } from './core'
import { today } from './dates'
import { namedMoney } from './decimal'
import { moneyHeld, moneyHeldGuard } from './held-credit'
import type { Input } from './input'
import { billsToCompare } from './movein/both-sides'
import { CHARGED_THERE } from './movein/charged-there'
import { collectionAuthority, collectionOwner } from './movein/collection-state'
import { standingDue } from './standing-authority'

// Finished tasks under fixed IDs, as `keptApartId` has them, so one bill's records are read by primary key.
const under = (kind: string) => `id>'${kind}:'||i.id||':' AND id<'${kind}:'||i.id||';'`
export const COMPARED_SQL = `EXISTS(SELECT 1 FROM nc_tasks WHERE ${under('charge-compared')})`
const APART_SQL = `EXISTS(SELECT 1 FROM nc_tasks WHERE ${under('held-apart')})`
/** How many comparisons and separations are on record for bill `i`. */
export const EVIDENCE_SQL = `((SELECT COUNT(*) FROM nc_tasks WHERE ${under('charge-compared')})+(SELECT COUNT(*) FROM nc_tasks WHERE ${under('held-apart')}))`
const releaseId = (evidence: string, cents: string) => `'charge-released:'||i.id||':'||${evidence}||':'||${cents}`
/** An automatic charge of bill `i` waits: there is evidence, and no release names both it and what is owed now. */
export const CHARGE_PAUSED_SQL = `(${EVIDENCE_SQL}>0 AND NOT EXISTS(SELECT 1 FROM nc_tasks WHERE id=${releaseId(EVIDENCE_SQL, BALANCE_SQL)}))`

/** Task `t` compares a plan whose customer bill `i` belongs to, also when a parent account pays it. */
const RELATED = `t.created_by='system:processor' AND (t.customer_id=i.customer_id
  OR t.customer_id IN (SELECT s.customer_id FROM nc_hierarchy_sources h JOIN nc_subscriptions s ON s.id=h.subscription_id WHERE h.invoice_id=i.id))`
const TOLD = `a.action IN ('${CHARGED_THERE}','task.reopen')`
/** Stripe told of something new for the customer of a bill since the record was read up to `seq`. */
const NEWER_SQL = `EXISTS(SELECT 1 FROM nc_audit a JOIN nc_tasks t ON t.id=a.subject JOIN nc_invoices i ON i.id=? WHERE a.seq>? AND ${TOLD} AND ${RELATED})`

const collecting = (status: string, more = '') => `EXISTS(SELECT 1 FROM nc_automatic_collections a ${more} WHERE a.invoice_id=i.id AND a.status NOT IN ('revoked','invalidated') AND a.status IN (${status}) AND a.amount_cents=${BALANCE_SQL}`
/** What may charge open bill `i` by itself for all that is owed on it. An exact authorization for another amount cannot any more. */
const AUTHORITY_SQL = `CASE WHEN EXISTS(SELECT 1 FROM nc_prepaid_topup_claims WHERE invoice_id=i.id AND status='issued') THEN 'topup'
  WHEN EXISTS(SELECT 1 FROM nc_trial_collections WHERE invoice_id=i.id AND status='active') THEN 'trial'
  WHEN ${collecting("'refused','returned'", 'JOIN nc_retry_series r ON r.collection_id=a.id')} AND r.status='scheduled') THEN 'retry'
  WHEN ${collecting("'active'")} AND json_type(a.basis_json,'$.standing') IS NULL) THEN 'one_day'
  WHEN ${collecting("'active'")}) OR ${standingDue} THEN 'signup' END`

// A closed comparison counts too: a bill issued after it, for days Stripe took money for, is still to be compared.
const COMPARISON = "SELECT DISTINCT t.customer_id FROM nc_tasks t WHERE t.created_by='system:processor'"
/** A comparison concerns the customer of a bill that goes out by itself and does not wait yet. */
const CHARGE_COMING = `WITH compared AS MATERIALIZED (${COMPARISON})
  SELECT 1 FROM nc_invoices i WHERE i.id IN (SELECT id FROM nc_invoices WHERE customer_id IN (SELECT customer_id FROM compared)
      UNION SELECT h.invoice_id FROM nc_hierarchy_sources h JOIN nc_subscriptions s ON s.id=h.subscription_id WHERE s.customer_id IN (SELECT customer_id FROM compared))
    AND i.status='issued' AND ${AUTHORITY_SQL} IS NOT NULL AND NOT ${CHARGE_PAUSED_SQL} LIMIT 1`

/** The bills a person has yet to compare, and those of them whose newest evidence is not on record yet. */
async function comparisons(env: Bindings, when: string): Promise<{ open: Set<string>; unrecorded: Row[] }> {
  // Comparing reads the whole record, so it is asked for only when it can matter.
  if (!await one(env, when)) return { open: new Set(), unrecorded: [] }
  const open = await billsToCompare(env)
  return { open, unrecorded: open.size ? await all(env, `WITH told AS MATERIALIZED (SELECT t.customer_id,t.created_by,MAX(a.seq) AS seq FROM nc_audit a JOIN nc_tasks t ON t.id=a.subject WHERE ${TOLD} GROUP BY t.customer_id,t.created_by),
    bills AS (SELECT i.id,i.number,i.customer_id,(SELECT MAX(t.seq) FROM told t WHERE ${RELATED}) AS seq FROM nc_invoices i WHERE i.id IN (SELECT value FROM json_each(?)))
    SELECT * FROM bills WHERE seq IS NOT NULL AND NOT EXISTS(SELECT 1 FROM nc_tasks WHERE id='charge-compared:'||bills.id||':'||bills.seq)`, JSON.stringify([...open])) : [] }
}
/** For a page, which records nothing: a comparison that is about to be on record counts as evidence there already. */
export async function openComparisons(env: Bindings) {
  const { open, unrecorded } = await comparisons(env, `${COMPARISON} LIMIT 1`)
  return { open, unrecorded: new Set(unrecorded.map(row => row.id as string)) }
}

/** Asked before a person charges a bill or closes a comparison. Puts each comparison with Stripe on the record of its bill,
 * where it stays when the task is closed, and returns how far the record was read, so that a guard can tell what came after. */
export const noteComparisons = (env: Bindings) => note(env, `${COMPARISON} LIMIT 1`)
/** The same before automatic charges. Jobs ask this every minute, so it looks only for a charge that is about to go. */
export const noteBeforeAutomatic = (env: Bindings) => note(env, CHARGE_COMING)
async function note(env: Bindings, when: string): Promise<number> {
  const seq = (await one(env, 'SELECT COALESCE(MAX(seq),0) AS seq FROM nc_audit'))!.seq as number, { unrecorded: rows } = await comparisons(env, when)
  if (rows.length) {
    const at = clockInstant(env), day = today((await requireBusiness(env)).timezone, at), by = 'system:charge-review'
    await commit(env, rows.map(row => stmt(env, `INSERT INTO nc_tasks(id,customer_id,invoice_id,title,due_date,status,created_by,created_at,done_by,done_at,outcome)
      VALUES('charge-compared:'||?1||':'||CAST(?2 AS INTEGER),?3,?1,?4,?5,'done',?6,?7,?6,?7,'An automatic charge of this bill waits until the owner releases it. No list ticks it by itself.') ON CONFLICT(id) DO NOTHING`,
      row.id, row.seq, row.customer_id, `${row.number ?? 'A draft bill'}: Stripe Billing took money for these days too`, day, by, at)),
    rows.map(row => ({ actor: by, action: 'collection.compared', subject: row.id, detail: { invoice: row.number, evidence: row.seq } })))
  }
  return seq
}

export const chargePaused = async (env: Bindings, invoice: string) => !!await one(env, `SELECT 1 FROM nc_invoices i WHERE i.id=? AND ${CHARGE_PAUSED_SQL}`, invoice)
/** In the batch that claims an automatic charge: nothing waits for a person, also nothing that Stripe told of meanwhile. */
export const automaticReviewGuard = (env: Bindings, invoice: string, seen: number) =>
  guard(env, 'automatic_charge_paused', `NOT EXISTS(SELECT 1 FROM nc_invoices i WHERE i.id=? AND ${CHARGE_PAUSED_SQL}) AND NOT ${NEWER_SQL}`, invoice, invoice, seen)

/** What a person looks at before charging this bill themselves. */
export async function billEvidence(env: Bindings, invoice: string): Promise<{ evidence: number; compared: boolean; keptApart: boolean }> {
  const row = await one(env, `SELECT ${EVIDENCE_SQL} AS evidence,${COMPARED_SQL} AS compared,${APART_SQL} AS apart FROM nc_invoices i WHERE i.id=?`, invoice)
  return { evidence: row?.evidence ?? 0, compared: !!row?.compared, keptApart: !!row?.apart }
}
const unchangedSql = `EXISTS(SELECT 1 FROM nc_invoices i WHERE i.id=? AND ${EVIDENCE_SQL}=?) AND NOT ${NEWER_SQL}`
/** In the batch that claims a charge a person confirmed: the bill's evidence is still what that person had before them. */
export const evidenceGuard = (env: Bindings, invoice: string, evidence: number, seen: number) => guard(env, 'charge_review_changed', unchangedSql, invoice, evidence, invoice, seen)
export const evidenceUnchanged = async (env: Bindings, invoice: string, evidence: number, seen: number) => !!await one(env, `SELECT 1 WHERE ${unchangedSql}`, invoice, evidence, invoice, seen)

/** A charge stopped by one of these is still authorized: a person decides about the bill first. */
export const waitsForPerson = (error: unknown) => error instanceof NectarError && ['invoice_money_held', 'automatic_charge_paused'].includes(error.reason ?? error.code)

export interface AutomaticCharge { invoice: string; authority: 'topup' | 'trial' | 'retry' | 'one_day' | 'signup'; amountCents: number; paused: boolean; released: boolean
  compared: boolean; keptApart: boolean; evidence: number; release: { invoice: string; evidence: number; amount_cents: number; confirm: true } | null }

/** The charge Nectar would make of this open bill by itself, and whether it waits for the owner. Null when none is authorized. */
export async function automaticCharge(env: Bindings, invoice: string): Promise<AutomaticCharge | null> {
  const row = await one(env, `SELECT i.id,${AUTHORITY_SQL} AS authority,${BALANCE_SQL} AS cents,${EVIDENCE_SQL} AS evidence,${COMPARED_SQL} AS compared,${APART_SQL} AS apart,${CHARGE_PAUSED_SQL} AS paused
    FROM nc_invoices i WHERE i.id=? AND i.status IN ('draft','approved','issued')`, invoice)
  return row?.authority && row.cents > 0 ? { invoice: row.id, authority: row.authority, amountCents: row.cents, paused: !!row.paused, released: row.evidence > 0 && !row.paused, compared: !!row.compared, keptApart: !!row.apart, evidence: row.evidence,
    release: row.paused ? { invoice: row.id, evidence: row.evidence, amount_cents: row.cents, confirm: true } : null } : null
}
/** Bills whose automatic charge waits for the owner, first the one due first. */
export const pausedCharges = (env: Bindings) => all(env, `SELECT i.id,i.number,i.due_date,i.currency,i.customer_id,c.name AS customer,${BALANCE_SQL} AS amount_cents,${COMPARED_SQL} AS compared
  FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id AND c.erased_at IS NULL
  WHERE i.id IN (SELECT invoice_id FROM nc_tasks WHERE id>'charge-compared:' AND id<'charge-compared;' UNION SELECT invoice_id FROM nc_tasks WHERE id>'held-apart:' AND id<'held-apart;')
    AND i.status='issued' AND ${BALANCE_SQL}>0 AND ${AUTHORITY_SQL} IS NOT NULL AND ${CHARGE_PAUSED_SQL} ORDER BY i.due_date,i.number`)

/** The owner's word that the charge authorized for this bill may go now, for exactly this amount. It charges nothing itself:
 * the authority's own limits, card and single attempt stay as the customer accepted them. */
export async function releaseAutomaticCharge(env: Bindings, actor: Actor, input: Input) {
  await collectionOwner(env, actor)
  input.only(['invoice', 'evidence', 'amount_cents', 'confirm', 'returnTo'])
  insist(input.flag('confirm'), 'automatic_charge_confirmation_required')
  const invoice = input.text('invoice', { max: 100 }), seen = await noteComparisons(env), charge = await automaticCharge(env, invoice)
  insist(charge, 'automatic_charge_not_found', 409)
  insist(!await moneyHeld(env, invoice), 'invoice_money_held', 409)
  insist(charge.evidence > 0 && input.integer('evidence', { min: 1, max: 999999 }) === charge.evidence && input.integer('amount_cents', { min: 50, max: 99999999 }) === charge.amountCents, 'charge_review_changed', 409)
  if (charge.released) return charge
  const row = (await one(env, 'SELECT number,customer_id,currency FROM nc_invoices WHERE id=?', invoice))!, by = actorLabel(actor), at = clockInstant(env)
  await commit(env, [collectionAuthority(env, actor), evidenceGuard(env, invoice, charge.evidence, seen), moneyHeldGuard(env, invoice),
    guard(env, 'charge_review_changed', `EXISTS(SELECT 1 FROM nc_invoices i WHERE i.id=? AND ${BALANCE_SQL}=?)`, invoice, charge.amountCents),
    stmt(env, `INSERT INTO nc_tasks(id,customer_id,invoice_id,title,due_date,status,created_by,created_at,done_by,done_at,outcome)
      SELECT ${releaseId('CAST(?2 AS INTEGER)', 'CAST(?3 AS INTEGER)')},i.customer_id,i.id,?4,?5,'done',?6,?7,?6,?7,'The owner looked at both histories and released this one charge.' FROM nc_invoices i WHERE i.id=?1`,
      invoice, charge.evidence, charge.amountCents, `Automatic charge of ${namedMoney(charge.amountCents, row.currency)} for ${row.number ?? 'a draft bill'}`, today((await requireBusiness(env)).timezone, at), by, at)],
  { actor: by, action: 'automatic.charge.release', subject: invoice, detail: { invoice: row.number, amountCents: charge.amountCents, evidence: charge.evidence, authority: charge.authority } })
  return (await automaticCharge(env, invoice))!
}
