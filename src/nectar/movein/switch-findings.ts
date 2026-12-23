// Words and figures for a switch replay: its measures, its worst cases and its
// one-sentence headline. Every case is described without naming anyone.
import type { Bindings } from '../../auth.server'
import type { Business } from '../business'
import { all, parseJson, type Row } from '../core'
import { formatPeriod, zonedStart } from '../dates'
import { money } from '../decimal'
import { invoiceDeliverySettings, invoiceDeliveryTransportAvailable } from '../invoice-delivery'
import type { CaseKind, SwitchCase } from './switch-replay'
import type { MoveRecords } from './switch-records'

export type Better = 'old' | 'new' | 'same' | null
export interface Measure { label: string; old: string | null; new: string | null; better: Better }
export interface Example { at: string; title: string; old: string | null; new: string | null; better: Better; note?: string; url?: string }

export const many = (n: number, one: string, more = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : more}`
export const total = (rows: number[]) => rows.reduce((sum, value) => sum + value, 0)
export const iso = (at: number) => new Date(at).toISOString()

/** Payments Stripe could not take in the period: one row per invoice, or per payment outside any. */
export async function failures(env: Bindings, from: string, to: string) {
  const [tries, invoices, captured] = await Promise.all([
    all(env, `SELECT h.* FROM nc_incumbent_history h JOIN nc_customers c ON c.id = h.customer_id WHERE h.provider = 'stripe' AND h.kind = 'payment' AND h.status = 'failed' AND h.occurred_on >= ? AND h.occurred_on < ? AND c.erased_at IS NULL ORDER BY h.occurred_on, h.id`, from, to),
    all(env, `SELECT i.* FROM nc_incumbent_invoices i JOIN nc_customers c ON c.id = i.customer_id WHERE i.provider = 'stripe' AND i.document_kind = 'invoice' AND c.erased_at IS NULL`),
    all(env, "SELECT 1 FROM nc_incumbent_history WHERE provider = 'stripe' AND kind = 'payment' LIMIT 1"),
  ])
  const byRef = new Map(invoices.map(row => [row.provider_ref, row])), found = new Map<string, { row: Row; invoice: Row | null; cents: number; day: string }>()
  for (const row of tries) if (!found.has(row.invoice_ref ?? row.id)) found.set(row.invoice_ref ?? row.id, { row, invoice: byRef.get(row.invoice_ref) ?? null, cents: row.amount_cents, day: row.occurred_on })
  // An unpaid invoice whose card was tried says so itself, with or without its payments.
  for (const invoice of invoices) if (invoice.status === 'open' && invoice.issue_date >= from && invoice.issue_date < to && !found.has(invoice.provider_ref)) {
    const source = parseJson<Row>(invoice.source_json, {})
    if (source.attempt_count > 0 && source.collection_method !== 'send_invoice') found.set(invoice.provider_ref, { row: invoice, invoice, cents: invoice.remaining_cents, day: invoice.issue_date })
  }
  const rows = [...found.values()].map(entry => ({ ...entry, paid: entry.invoice?.status === 'paid', next: parseJson<Row>(entry.invoice?.source_json, {}).next_payment_attempt as number | null | undefined }))
  return { rows, known: captured.length > 0 }
}

/** The mails that Nectar's present settings would send with these bills. */
export async function mails(env: Bindings, cases: SwitchCase[]) {
  const settings = await invoiceDeliverySettings(env)
  const others = await all(env, "SELECT kind FROM nc_billing_notice_settings WHERE sender = 'nectar' AND kind <> 'invoice_issued' ORDER BY kind")
  const bills = cases.filter(row => row.nectar?.totalCents), reachable = bills.filter(row => row.customer.mailable).length
  const invoices = settings.sender === 'nectar' && invoiceDeliveryTransportAvailable(env)
    ? `${many(reachable, 'invoice mail')}${reachable < bills.length ? `; ${many(bills.length - reachable, 'bill')} without a billing address` : ''}` : '0: invoice mail is switched off here'
  return `${invoices}${others.length ? `. Also on: ${others.map(row => String(row.kind).replaceAll('_', ' ')).join(', ')}` : ''}`
}

const change = (row: SwitchCase) => row.nectar?.totalCents === null ? 0 : (row.nectar?.totalCents ?? 0) - (row.stripe?.totalCents ?? 0)

export function caseTitle(row: SwitchCase, currency: string) {
  const by = money(Math.abs(change(row)), currency)
  return { same: 'Billed the same', twice: 'Stripe billed a customer twice for one period', not_here: 'Stripe billed a customer, and Nectar would not have', not_there: 'Nectar would have billed a customer, and the files hold no Stripe invoice',
    no_figure: 'Nectar could not have priced a bill', more: change(row) ? `A customer billed ${by} more by Nectar` : 'The same total with a different tax', less: `A customer billed ${by} less by Nectar` }[row.kind]
}
export const caseSides = (row: SwitchCase, currency: string) => ({
  old: row.stripe ? `${money(row.stripe.totalCents, currency)}${row.stripe.invoices.length > 1 ? ` on ${row.stripe.invoices.length} invoices` : ''}` : 'No invoice in the files',
  new: !row.nectar ? 'No bill' : row.nectar.totalCents === null ? 'Held, no figure' : money(row.nectar.totalCents, currency),
})

/** Whose amount differs, and whose cannot be told because Nectar holds no figure. */
function customersOf(cases: SwitchCase[]) {
  const of = (rows: SwitchCase[]) => new Set(rows.map(row => row.customer.id)), differ = of(cases.filter(row => !['same', 'no_figure'].includes(row.kind)))
  return { all: of(cases).size, differ: differ.size, unknown: [...of(cases.filter(row => row.kind === 'no_figure'))].filter(id => !differ.has(id)).length }
}

/** The worst of every kind first, then the largest of what is left. */
function worst(cases: SwitchCase[], room: number) {
  const size = (row: SwitchCase) => Math.abs(change(row)) || row.stripe?.totalCents || 0
  const order: CaseKind[] = ['twice', 'not_there', 'not_here', 'more', 'less', 'no_figure']
  const ranked = order.map(kind => cases.filter(row => row.kind === kind).sort((a, b) => size(b) - size(a)))
  const first = ranked.flatMap(rows => rows.slice(0, 1)), rest = ranked.flatMap(rows => rows.slice(1)).sort((a, b) => size(b) - size(a))
  return [...first, ...rest].slice(0, room)
}

export interface Findings { business: Business; period: { from: string; to: string }; cases: SwitchCase[]; records: MoveRecords; failed: Awaited<ReturnType<typeof failures>>; mail: string
  /** The files say nothing about this period, which is not the same as nothing having happened. */
  silent: boolean }

export function measuresOf({ business, cases, records, failed, mail, silent }: Findings): Measure[] {
  const cash = (value: number) => money(value, business.currency), billed = cases.filter(row => row.stripe), priced = cases.filter(row => row.nectar && row.nectar.totalCents !== null), unpriced = cases.filter(row => row.nectar?.totalCents === null)
  const alike = cases.length > 0 && cases.every(row => row.kind === 'same'), same = alike ? 'same' as const : null
  const plus = unpriced.length ? `, and ${unpriced.length} held without a figure` : '', differ = cases.filter(row => !['same', 'no_figure'].includes(row.kind))
  const customers = customersOf(cases), changes = differ.map(change), more = total(changes.filter(value => value > 0)), less = -total(changes.filter(value => value < 0))
  const theirs = total(differ.map(row => row.stripe?.totalCents ?? 0)), ours = total(differ.map(row => row.nectar?.totalCents ?? 0))
  const staying = total(records.staying.map(row => row.count)), retried = failed.rows.filter(row => row.next).length, paid = failed.rows.filter(row => row.paid).length
  const sent = total(billed.map(row => row.stripe!.invoices.filter(invoice => invoice.source.collection_method === 'send_invoice').length))
  const stays: Measure[] = [
    { label: 'Subscriptions that stay in Stripe', old: staying ? `${staying}: ${records.staying.map(row => `${row.count} ${row.kind}`).join(', ')}` : 'None', new: staying ? 'Nectar does not take them, and bills none of them' : 'None refused', better: staying ? 'old' : null },
    { label: 'Saved cards', old: 'Kept in Stripe, which charges them', new: 'None move. Charging a saved card is set up here customer by customer', better: 'old' },
  ]
  if (silent && !cases.length) return stays
  return [
    { label: 'Invoices for the subscriptions that moved', old: String(total(billed.map(row => row.stripe!.invoices.length))), new: `${priced.length}${plus}`, better: same },
    { label: 'Their total, tax included', old: cash(total(billed.map(row => row.stripe!.totalCents))), new: `${cash(total(priced.map(row => row.nectar!.totalCents!)))}${plus}`, better: same },
    { label: 'Tax in that total', old: cash(total(billed.map(row => row.stripe!.taxCents))), new: `${cash(total(priced.map(row => row.nectar!.taxCents!)))}${plus}`, better: same },
    { label: `Customers whose amount differs: ${customers.differ} of ${customers.all}${customers.unknown ? `, and ${customers.unknown} unknown` : ''}`, old: cash(theirs), new: differ.length ? `${cash(ours)}: ${cash(more)} more and ${cash(less)} less, ${cash(more + less)} in all` : cash(ours), better: same },
    { label: 'Payments that failed, and what happens next',
      old: failed.rows.length ? `${many(failed.rows.length, 'payment')}, ${cash(total(failed.rows.map(row => row.cents)))}. Stripe tries the card again by itself: ${paid} paid since, ${retried} with a next try set` : failed.known ? 'None in the files' : null,
      new: 'For these customers nothing is charged or tried again by itself after the move. The bill stays open until the customer pays or the owner sets up collection', better: failed.rows.length ? 'old' : null },
    { label: 'Mails to customers', old: `Not in the files. ${many(sent, 'invoice was', 'invoices were')} set to be sent for payment`, new: mail, better: null },
    ...stays,
  ]
}

export function examplesOf({ business, cases, failed }: Findings, origin: string): Example[] {
  const failures = failed.rows.slice().sort((a, b) => b.cents - a.cents).slice(0, 2), cash = (value: number) => money(value, business.currency), page = (id: string) => `${origin}/app/customers/${id}`
  return [
    ...worst(cases, 12 - failures.length).map((row): Example => ({ at: iso(row.at), title: caseTitle(row, business.currency), ...caseSides(row, business.currency), better: row.better,
      note: `${row.why}${row.stripe ? ` Stripe invoice${row.stripe.invoices.length > 1 ? 's' : ''} ${row.stripe.invoices.map(invoice => invoice.number || invoice.provider_ref).join(', ')}.` : ''}`, url: page(row.customer.id) })),
    ...failures.map((row): Example => ({ at: iso(zonedStart(row.day, business.timezone)), title: 'A customer’s payment failed', better: 'old',
      old: `${cash(row.cents)} refused. ${row.paid ? 'Paid since' : row.next ? 'Stripe has a next try set' : 'Still unpaid in the files, with no next try set'}`,
      new: 'Nothing charged by itself. The bill stays open', url: page(row.row.customer_id) })),
  ]
}

export function headlineOf({ business, period, cases, silent }: Findings) {
  const when = `${formatPeriod(period.from, period.to)}`.replaceAll('\u00a0', ' '), cash = (value: number) => money(value, business.currency)
  if (!cases.length) return silent ? `Nothing can be said for ${when}: the files brought in do not cover it.`
    : `For ${when} the files hold no Stripe bill of a subscription that moved, and Nectar would have billed none.`
  const billed = cases.filter(row => row.stripe), priced = cases.filter(row => row.nectar && row.nectar.totalCents !== null), held = cases.filter(row => row.nectar?.totalCents === null)
  const { all: customers, differ, unknown } = customersOf(cases)
  return `For ${when} Stripe billed ${cash(total(billed.map(row => row.stripe!.totalCents)))} on ${many(total(billed.map(row => row.stripe!.invoices.length)), 'invoice')} and Nectar would have billed ${cash(total(priced.map(row => row.nectar!.totalCents!)))} on ${priced.length}`
    + `${held.length ? `, with ${held.length} more held without a figure where Stripe billed ${cash(total(held.map(row => row.stripe?.totalCents ?? 0)))}` : ''}; ${differ ? `${differ} of ${many(customers, 'customer')} would have seen a different amount` : 'no customer’s amount differs'}${unknown ? `, and for ${unknown} it is unknown` : ''}.`
}
