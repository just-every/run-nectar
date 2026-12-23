// One confirmation for a reviewed list of saved-card charges. Every invoice
// keeps its own review, claim, single attempt and outcome from collection.ts;
// this file only chooses the list, holds it to the reviewed total and walks it.
import type { Bindings } from '../../auth.server'
import { requireRead, type Actor } from '../actor'
import { requireBusiness } from '../business'
import { clockInstant } from '../clock'
import { all, insist, NectarError, one, type Row } from '../core'
import { localDate } from '../dates'
import { Input } from '../input'
import { collectionOwner } from '../movein/collection-state'
import { BALANCE_SQL } from '../receivables'
import { standingInvoice } from '../standing-collection'
import { confirmNativeCollection, prepareNativeCollection } from './collection'
import { nativeCollectionView, storedNativeCollection } from './state'

/** Charges one request may confirm: each takes about 130 of the 1,000 database statements a Worker request may run. */
export const COLLECTION_BATCH = 5

export interface DueInvoice { id: string; number: string; customer_id: string; customer_name: string; due_date: string; currency: string; balance_cents: number; key: string }

const OWED = `FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id
  WHERE i.status='issued' AND i.due_date<=? AND c.status='active' AND c.erased_at IS NULL AND ${BALANCE_SQL}>0
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records e WHERE e.record_id IN (i.id,i.customer_id))`
const FIELDS = `SELECT i.id,i.number,i.customer_id,c.name AS customer_name,i.due_date,i.currency,${BALANCE_SQL} AS balance_cents,i.due_date||' '||i.number AS key`
const BOUND = `EXISTS(SELECT 1 FROM nc_stripe_customer_bindings b
  WHERE b.customer_id=COALESCE((SELECT p.payer_id FROM nc_invoice_payers p WHERE p.invoice_id=i.id),i.customer_id))`
const TRIED = 'SELECT claim.request_id FROM nc_native_collection_claims claim WHERE claim.invoice_id=i.id'
/** An automatic charge has this invoice, or will take it: a list and that charge must never both offer it to one card. */
const AUTOMATIC = `EXISTS(SELECT 1 FROM nc_automatic_collections a WHERE a.invoice_id=i.id AND a.status NOT IN ('revoked','invalidated')) OR EXISTS(SELECT 1 FROM nc_prepaid_topup_claims t WHERE t.invoice_id=i.id) OR ${standingInvoice}`

/** Due and unpaid invoices: those a saved card may still be charged for, those already tried, those with no card customer, and how many belong to automatic charges. */
export async function dueCollections(env: Bindings, actor: Actor) {
  requireRead(actor, 'invoices')
  const day = localDate(clockInstant(env), (await requireBusiness(env)).timezone)
  const [ready, tried, unbound, later, automatic] = await Promise.all([
    all<DueInvoice>(env, `${FIELDS} ${OWED} AND ${BOUND} AND NOT EXISTS(${TRIED}) AND NOT (${AUTOMATIC}) ORDER BY key`, day),
    all<DueInvoice & { outcome: string; reason: string | null }>(env, `${FIELDS},n.status AS outcome,n.error_code AS reason ${OWED.replace('WHERE', `JOIN nc_native_collections n ON n.id=(${TRIED}) WHERE`)} ORDER BY key`, day),
    all<DueInvoice>(env, `${FIELDS} ${OWED} AND NOT ${BOUND} AND NOT (${AUTOMATIC}) ORDER BY key`, day),
    one<{ invoices: number; first: string | null }>(env, `SELECT COUNT(*) AS invoices,MIN(i.due_date) AS first ${OWED.replace('i.due_date<=?', 'i.due_date>?')} AND ${BOUND} AND NOT EXISTS(${TRIED}) AND NOT (${AUTOMATIC})`, day),
    one<{ n: number }>(env, `SELECT COUNT(*) AS n ${OWED} AND NOT EXISTS(${TRIED}) AND (${AUTOMATIC})`, day),
  ])
  return { day, ready, tried, unbound, later: later!, automatic: automatic!.n }
}

/** Reads the next cards at Stripe and saves one review for each. Charges nothing. */
export async function prepareCollectionBatch(env: Bindings, actor: Actor, input: Input) {
  await collectionOwner(env, actor)
  input.only(['after', 'leave_out', 'returnTo'])
  const after = input.text('after', { optional: true, max: 200 }), leaveOut = input.list('leave_out')
  const { ready } = await dueCollections(env, actor)
  const waiting = ready.filter(row => row.key > after && !leaveOut.includes(row.id))
  const next = waiting.filter(row => row.currency === waiting[0].currency).slice(0, COLLECTION_BATCH)
  const requests: Row[] = [], refused: { invoice: string; number: string; customer: string; reason: string; detail?: unknown }[] = []
  // Each review writes to the one audit sequence that the next one is fenced by.
  for (const row of next) {
    try {
      requests.push({ ...await prepareNativeCollection(env, actor, Input.of({ invoice: row.id })), customer_name: row.customer_name })
    } catch (error) {
      if (!(error instanceof NectarError)) throw error
      refused.push({ invoice: row.id, number: row.number, customer: row.customer_name, reason: error.code, ...(error.detail === undefined ? {} : { detail: error.detail }) })
    }
  }
  return { from: after, after: next.at(-1)?.key ?? after, currency: next[0]?.currency ?? null, requests, refused, left: waiting.length - next.length,
    confirm: requests.length ? { request: requests.map(row => row.id), basis_hash: requests.map(row => row.basis_hash),
      count: requests.length, total_cents: requests.reduce((sum, row) => sum + row.amount_cents, 0), confirm: true } : null }
}

/** Charges exactly the reviewed list, one attempt each. A repeated form reads the outcomes already held. */
export async function confirmCollectionBatch(env: Bindings, actor: Actor, input: Input) {
  await collectionOwner(env, actor)
  input.only(['request', 'basis_hash', 'count', 'total_cents', 'confirm', 'after', 'returnTo'])
  insist(input.flag('confirm'), 'native_collection_confirmation_required')
  const ids = input.list('request'), hashes = input.list('basis_hash')
  insist(ids.length > 0 && ids.length <= COLLECTION_BATCH && new Set(ids).size === ids.length && hashes.length === ids.length
    && input.integer('count', { min: 1, max: COLLECTION_BATCH }) === ids.length, 'native_collection_confirmation_changed', 409)
  const rows = await Promise.all(ids.map(id => storedNativeCollection(env, id)))
  insist(rows.every((row, index) => row.prepared_by === actor.id && row.basis_hash === hashes[index] && row.currency === rows[0].currency)
    && new Set(rows.map(row => row.invoice_id)).size === rows.length
    && rows.reduce((sum, row) => sum + row.amount_cents, 0) === input.integer('total_cents', { min: 50, max: 999999999 }), 'native_collection_confirmation_changed', 409)
  const outcomes: Row[] = []
  // One after another: a commit beside another charge's record would leave a taken payment uncertain.
  for (const row of rows) outcomes.push(await chargeOnce(env, actor, row))
  return { after: input.text('after', { optional: true, max: 200 }), outcomes }
}

async function chargeOnce(env: Bindings, actor: Actor, row: Row): Promise<Row> {
  const view = nativeCollectionView(row)
  if (row.status !== 'pending') return view
  try {
    return await confirmNativeCollection(env, actor, Input.of(view.instructions.confirm))
  } catch (error) {
    const held = await storedNativeCollection(env, row.id)
    if (held.status !== 'pending') return nativeCollectionView(held)
    if (!(error instanceof NectarError)) throw error
    return { ...nativeCollectionView(held), status: 'not_charged', reason: error.code }
  }
}
