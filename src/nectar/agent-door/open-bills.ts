// Who owes the company money, bill by bill. Each row carries the company's own
// customer reference, so another tool can hold the same bill under the same name.
import type { Bindings } from '../../auth.server'
import { ToolRefusal, type JsonSchema } from '../../modules/agent-door/index.ts'
import { BALANCE_SQL, CARRIED_APPLICATION_SQL, GOODWILL_APPLIED_SQL, PROCESSOR_REVERSED_SQL, WRITE_OFF_NET_SQL } from '../balance-sql'
import { requireBusiness } from '../business'
import { clockInstant } from '../clock'
import { all, one } from '../core'
import { BILLING_CURRENCIES } from '../currency'
import { daysBetween, today } from '../dates'
import { bookRead, projection } from './book-reads'

export const OPEN_BILLS_PAGE = 100
const closed = (properties: Record<string, JsonSchema>) => ({ type: 'object' as const, properties, required: Object.keys(properties), additionalProperties: false })
const text = { type: 'string' }, integer = { type: 'integer' }, uuid = { ...text, format: 'uuid' }, date = { ...text, format: 'date' }
const currency = { enum: [...BILLING_CURRENCIES] }

const readable = `nc_invoices i JOIN nc_customers c ON c.id=i.customer_id WHERE i.status='issued' AND c.erased_at IS NULL
  AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (i.id,c.id))`
const open = `${readable} AND ${BALANCE_SQL}>0`

/** The latest charge of a bill that a bank refused, from a confirmed collection or from the processor's own event. */
const refusedCharge = `(SELECT json_object('at',at,'reason',reason) FROM (
  SELECT reconciled_at AS at,COALESCE(json_extract(proof_json,'$.declineCode'),error_code) AS reason FROM nc_native_collections WHERE invoice_id=i.id AND status='declined'
  UNION ALL SELECT attempted_at,decline_code FROM nc_processor_failures WHERE invoice_id=i.id) ORDER BY at DESC LIMIT 1)`

type Bill = Record<'invoice' | 'number' | 'customer' | 'externalId' | 'name' | 'issuedOn' | 'dueOn' | 'currency', string>
  & Record<'totalCents' | 'taxCents' | 'creditedCents' | 'paidCents' | 'writtenOffCents' | 'owedCents', number> & Record<'refused' | 'promisedThrough', string | null>

export const openBills = (env: Bindings) => bookRead<{ customer?: string; after?: string }>(env, 'read.open_bills', {
  name: 'nectar.bills.open', title: 'Read who owes money', clauses: ['AR-001'],
  description: 'Every issued bill that is not paid in full, soonest due first, overdue or not. customer.externalId is the reference the company gave the customer: use it, with number, when you carry a bill to another tool. In each row owedCents is totalCents less creditedCents, paidCents and writtenOffCents. owed adds each currency by itself over every open bill, not only this page; never add currencies. chargeRefused is the latest charge the bank refused that Nectar knows of; null does not show that a card works. While nextAfter is not null, call again with it as after. No permission to contact, charge or bill anyone.',
  inputSchema: { type: 'object', properties: { customer: uuid, after: uuid }, required: [], additionalProperties: false },
  outputSchema: projection({
    asOf: date, nextAfter: { type: ['string', 'null'] },
    owed: { type: 'array', items: closed({ currency, bills: integer, owedCents: integer, overdueCents: integer }) },
    bills: { type: 'array', maxItems: OPEN_BILLS_PAGE, items: closed({
      invoice: uuid, number: text, customer: closed({ id: uuid, externalId: text, name: text }), issuedOn: date, dueOn: date, daysOverdue: { ...integer, minimum: 0 },
      currency, totalCents: integer, taxCents: integer, creditedCents: integer, paidCents: integer, writtenOffCents: integer, owedCents: integer,
      chargeRefused: { anyOf: [closed({ on: date, reason: text }), { type: 'null' }] }, promisedThrough: { type: ['string', 'null'], format: 'date' },
    }) },
  }),
}, async ({ customer, after }) => {
  const { timezone } = await requireBusiness(env), asOf = today(timezone, clockInstant(env))
  const own = customer ? 'AND i.customer_id=?' : '', whose = customer ? [customer] : []
  const from = after ? await one(env, `SELECT i.due_date,i.id FROM ${readable} ${own} AND i.id=?`, ...whose, after) : null
  if (after && !from) throw new ToolRefusal('page_not_found', 'No readable bill has the ID in after.', { next: 'Start again without after.' })
  const [owed, rows] = await Promise.all([
    all(env, `SELECT currency,COUNT(*) AS bills,SUM(owed) AS owedCents,SUM(CASE WHEN due_date<? THEN owed ELSE 0 END) AS overdueCents
      FROM (SELECT i.currency,i.due_date,${BALANCE_SQL} AS owed FROM ${open} ${own}) GROUP BY currency ORDER BY currency`, asOf, ...whose),
    all<Bill>(env, `SELECT i.id AS invoice,i.number,c.id AS customer,c.external_id AS externalId,c.name,i.issue_date AS issuedOn,i.due_date AS dueOn,i.currency,
      i.total_cents AS totalCents,i.tax_cents AS taxCents,${BALANCE_SQL} AS owedCents,${WRITE_OFF_NET_SQL} AS writtenOffCents,
      COALESCE((SELECT SUM(COALESCE(applied_cents,amount_cents)) FROM nc_credit_notes WHERE invoice_id=i.id),0)+${CARRIED_APPLICATION_SQL}+${GOODWILL_APPLIED_SQL} AS creditedCents,
      COALESCE((SELECT SUM(amount_cents) FROM nc_allocations WHERE invoice_id=i.id),0)-${PROCESSOR_REVERSED_SQL} AS paidCents,${refusedCharge} AS refused,
      (SELECT pay_date FROM nc_cadence_promises WHERE invoice_id=i.id ORDER BY rowid DESC LIMIT 1) AS promisedThrough
      FROM ${open} ${own} ${from ? 'AND (i.due_date,i.id)>(?,?)' : ''} ORDER BY i.due_date,i.id LIMIT ?`, ...whose, ...(from ? [from.due_date, from.id] : []), OPEN_BILLS_PAGE + 1),
  ])
  const page = rows.slice(0, OPEN_BILLS_PAGE)
  return { available: true, asOf, nextAfter: rows.length > page.length ? page.at(-1)!.invoice : null, owed, bills: page.map(({ customer: id, externalId, name, refused, ...bill }) => {
    const charge = refused === null ? null : JSON.parse(refused) as { at: number; reason: string }
    return { ...bill, customer: { id, externalId, name }, daysOverdue: Math.max(0, daysBetween(bill.dueOn, asOf)),
      chargeRefused: charge && { on: today(timezone, charge.at), reason: charge.reason } }
  }) }
})
