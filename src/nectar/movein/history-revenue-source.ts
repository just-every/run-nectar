// Reads captured invoices, credit notes and overlapping native lines for
// revenue. Originals are several times larger than the facts that decide
// revenue, so a whole book is read in pages of those facts alone. Only the
// evidence of one invoice, or one customer's retention, reads full originals.
import type { Bindings } from '../../auth.server'
import { all, type Row } from '../core'
import { addDays } from '../dates'

const PAGE = 1000
const field = (name: string) => `'${name}',json(l.value->'$.${name}')`
/** A price arrives as its id or as the whole object; both keep their shape. */
const price = (name: string) => `'${name}',json(CASE json_type(l.value,'$.${name}') WHEN 'object' THEN json_object(${['id', 'recurring', 'interval', 'interval_count', 'tax_behavior']
  .map(key => `'${key}',json(l.value->'$.${name}.${key}')`).join(',')}) ELSE l.value->'$.${name}' END)`
const lines = (source: string, fields: string[]) => `(SELECT json_group_array(json_object(${fields.join(',')})) FROM json_each(${source}) l)`

const NORMALIZED = lines('i.lines_json', [...['id', 'source_id', 'kind', 'period_start', 'period_end', 'amount_cents', 'amount_excluding_tax_cents', 'discount_amount_cents', 'price_ref', 'recurring', 'interval_unit', 'interval_count'].map(field), price('price_source')])
const ORIGINAL = lines("i.source_json,'$.lines.data'", [...['id', 'amount', 'amount_excluding_tax', 'discount_amounts', 'pricing', 'taxes', 'tax_amounts'].map(field), price('price'), price('plan')])

/** Every captured invoice revenue counts, oldest first, a page at a time. */
export async function* capturedInvoices(env: Bindings, invoice: string | null, customer: string | null, originals: boolean): AsyncGenerator<Row[]> {
  const ids = (await all<{ id: string }>(env, `SELECT i.id FROM nc_incumbent_invoices i JOIN nc_customers c ON c.id=i.customer_id LEFT JOIN nc_incumbent_revenue r ON r.invoice_id=i.id AND r.customer_id=i.customer_id
    WHERE ((c.erased_at IS NULL AND i.source_json<>'{}' AND i.issue_date IS NOT NULL) OR (c.erased_at IS NOT NULL AND r.invoice_id IS NOT NULL))
      AND i.document_kind='invoice' AND i.status IN ('paid','open','uncollectible') AND (? IS NULL OR i.id=?) AND (? IS NULL OR i.customer_id=?) ORDER BY i.issue_date,i.id`, invoice, invoice, customer, customer)).map(row => row.id)
  for (let at = 0; at < ids.length; at += PAGE) yield await all(env, `SELECT i.id,i.provider,i.provider_ref,i.customer_id,i.subscription_id,i.number,i.document_kind,i.status,i.currency,i.issue_date,i.due_date,i.period_start,i.period_end,i.total_cents,i.tax_cents,i.paid_cents,i.remaining_cents,
      ${originals ? 'i.lines_json,i.source_json' : `${NORMALIZED} AS lines_json,json_object('lines',json_object('data',json(${ORIGINAL}))) AS source_json`},
      s.billing_mode,c.name AS customer_name,c.erased_at,r.schedules_json AS retained_schedules_json,r.credits_json AS retained_credits_json,r.source_fingerprint AS retained_source_fingerprint,r.policy_version AS retained_policy_version
    FROM nc_incumbent_invoices i JOIN nc_customers c ON c.id=i.customer_id LEFT JOIN nc_subscriptions s ON s.id=i.subscription_id LEFT JOIN nc_incumbent_revenue r ON r.invoice_id=i.id AND r.customer_id=i.customer_id
    WHERE i.id IN (SELECT value FROM json_each(?)) ORDER BY i.issue_date,i.id`, JSON.stringify(ids.slice(at, at + PAGE)))
}

const grouped = (rows: Row[], key: (row: Row) => string) => {
  const groups = new Map<string, Row[]>()
  for (const row of rows) { const group = groups.get(key(row)); if (group) group.push(row); else groups.set(key(row), [row]) }
  return groups
}

/** Issued credit notes by customer and the captured invoice they reduce. */
export async function capturedCredits(env: Bindings, customer: string | null, originals: boolean) {
  const rows = await all(env, `SELECT id,provider,provider_ref,customer_id,number,currency,issue_date,total_cents,tax_cents,lines_json,${originals ? 'source_json,' : ''}
      COALESCE(source_json->>'$.invoice.id',source_json->>'$.invoice',lines_json->>'$.invoice.id',lines_json->>'$.invoice') AS invoice_ref
    FROM nc_incumbent_invoices WHERE document_kind='credit-note' AND status='issued' AND (? IS NULL OR customer_id=?) ORDER BY issue_date,id`, customer, customer)
  const credits = grouped(rows, row => `${row.customer_id}|${row.invoice_ref}`)
  return (invoice: Row) => credits.get(`${invoice.customer_id}|${invoice.provider_ref}`) ?? []
}

/** Finds a native bill for service the captured invoice already covers.
 * Cutover lets the first bill here start one day before the last bill there
 * ends, because Stripe renews at an instant and Nectar on a date. Another
 * moved-in subscription on the same price is its own service, as is one bought
 * here after the captured one started here. A bill voided or credited in full
 * adds nothing, so it no longer counts as a second bill. */
export async function nativeOverlap(env: Bindings, customer: string | null) {
  const native = grouped(await all(env, `SELECT i.subscription_id,i.customer_id,l.period_start,l.period_end,p.provider_ref,s.origin FROM nc_invoice_lines l JOIN nc_invoices i ON i.id=l.invoice_id JOIN nc_prices p ON p.id=l.price_id LEFT JOIN nc_subscriptions s ON s.id=i.subscription_id
    WHERE i.status='issued' AND i.invoice_kind='recurring' AND p.provider_ref IS NOT NULL AND (? IS NULL OR i.customer_id=?)
      AND COALESCE((SELECT SUM(n.amount_cents) FROM nc_credit_notes n WHERE n.invoice_id=i.id),0)<i.total_cents`, customer, customer), row => `${row.customer_id}|${row.provider_ref}`)
  return (invoice: Row, priceRef: string | null, start: string, end: string) => !!priceRef && (native.get(`${invoice.customer_id}|${priceRef}`) ?? []).some(line =>
    line.period_start < end && line.period_end > start && !(line.period_start > start && line.period_start >= addDays(end, -1))
    && (line.subscription_id === invoice.subscription_id || line.origin !== 'import' && invoice.billing_mode !== 'live'))
}
