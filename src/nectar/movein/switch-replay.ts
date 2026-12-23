// One case per bill: what Stripe billed a moved-in subscription, beside what
// Nectar's own calendar and rating make of the same period. Writes nothing.
import type { Bindings } from '../../auth.server'
import { composeBillingWindows } from '../billing-composition'
import { dueBillingWindows, type BillingWindow, type CalendarBasis } from '../billing-calendar'
import { subscriptionCalendar } from '../billing-plan'
import { BLOCKING, missesUsage } from '../billruns'
import type { Business } from '../business'
import { clockInstant } from '../clock'
import { all, parseJson, readsTogether, type Row } from '../core'
import { addDays, daysBetween, localDate, periodContaining, today, zonedStart } from '../dates'
import { ratingInputs } from '../inputs'
import { rate } from '../rating'
import type { MoveRecords } from './switch-records'

export type CaseKind = 'same' | 'more' | 'less' | 'twice' | 'not_here' | 'not_there' | 'no_figure'
export interface SwitchCase {
  kind: CaseKind
  customer: { id: string; name: string; mailable: boolean }
  day: string
  /** When Stripe finalized its invoice, or the start of the day Nectar's bill falls due. */
  at: number
  stripe: { invoices: Row[]; totalCents: number; taxCents: number } | null
  /** Null cents: Nectar would hold the bill, and `held` says why. */
  nectar: { totalCents: number | null; taxCents: number | null } | null
  held: string[]
  why: string
  better: 'old' | 'new' | 'same' | null
}
export interface Replay { cases: SwitchCase[]; uncovered: number; afterFiles: number }

interface Bill { due: string; start: string; period: { start: string; end: string }; window?: BillingWindow; ends: string | null }
interface Invoice extends Row { day: string; at: number; start: string | null; lines: Row[] }

/** Stripe's own recurring charge for a whole period: never a proration, a one-off item or a discount. */
const recurring = (line: Row) => line.recurring === true && !line.proration && !!line.price_ref && !!line.period_start
const sum = (rows: Row[], key: string) => rows.reduce((total, row) => total + row[key], 0)

export function stripeInvoice(row: Row, zone: string): Invoice {
  const source = parseJson<Row>(row.source_json, {}), lines = parseJson<Row[]>(row.lines_json, [])
  const at = (source.status_transitions?.finalized_at ?? source.created) * 1000
  return { ...row, source, lines, at, day: row.issue_date ?? localDate(at, zone), start: lines.filter(recurring).map(line => line.period_start).sort().at(-1) ?? null }
}

/** Every bill due in [from, to) if Nectar had billed all along: a cutover here, or an end recorded after a bill was due, changes nothing then. */
function billsDue(sub: Row, calendar: { basis: CalendarBasis; enabled: boolean }, from: string, to: string): Bill[] {
  const due = (endDate: string | null) => {
    const basis = { ...calendar.basis, subscription: { ...calendar.basis.subscription, billFrom: null, endDate } }
    return composeBillingWindows(dueBillingWindows(basis, from, to)).map((window): Bill => ({ due: window.dueDate, start: window.components.map(part => part.from).sort().at(-1)!, ends: endDate,
      ...(calendar.enabled ? { period: window.period, window } : { period: periodContaining(sub.anchor_day, window.nominalStart) }) }))
  }
  const end = calendar.basis.subscription.endDate
  return end ? [...due(null).filter(bill => bill.due < end), ...due(end).filter(bill => bill.due >= end)] : due(null)
}

async function price(env: Bindings, business: Business, sub: Row, bill: Bill, usageBilled: boolean) {
  const input = await ratingInputs(env, business, sub.id, bill.period, undefined, bill.window)
  input.subscription = { ...input.subscription, billFrom: null, endDate: bill.ends }
  const rating = rate(input), held = rating.exceptions.filter(exception => BLOCKING.has(exception.code)).map(exception => exception.code)
  if (usageBilled && missesUsage(input, rating, bill.period, bill.window)) held.push('missing_usage')
  return { rating, held }
}

/** Why the two amounts differ, as far as the records show it. */
function reason(sub: Row, invoices: Invoice[], rating: Awaited<ReturnType<typeof price>>['rating'], items: Row[]): string {
  const lines = invoices.flatMap(invoice => invoice.lines), extra = lines.filter(line => line.kind !== 'discount' && !recurring(line))
  const plan = (rows: Row[]) => rows.filter(row => !row.metered).map(row => `${row.price_ref}:${row.quantity ?? 1}`).sort().join()
  const metered = new Set(items.filter(item => item.metered).map(item => item.price_ref))
  if (extra.length) return 'Stripe’s invoice also carries a mid-period change or an added item. The replay bills the plan alone.'
  if (plan(lines.filter(line => recurring(line) && !metered.has(line.price_ref))) !== plan(items)) return 'Stripe billed a price or a quantity the subscription no longer had when the files were taken.'
  if (sum(invoices, 'total_cents') - sum(invoices, 'tax_cents') === rating.subtotalCents) return 'The two agree before tax. Only the tax differs.'
  if (lines.some(line => line.kind === 'discount') !== rating.lines.some(line => line.amountCents < 0)) return 'Only one of the two applies a discount to this bill.'
  return 'Price and quantity are the same, and the amounts still differ.'
}

/** Two invoices that charge the same price for the same period. */
function repeated(invoices: Invoice[]) {
  const seen = new Set<string>()
  return invoices.some(invoice => {
    const keys = invoice.lines.filter(recurring).map(line => `${line.price_ref}:${line.period_start}`), again = keys.some(key => seen.has(key))
    keys.forEach(key => seen.add(key))
    return again
  })
}

export async function replay(env: Bindings, business: Business, from: string, to: string, records: MoveRecords): Promise<Replay> {
  const zone = business.timezone, together = readsTogether(env)
  const [subs, documents, items, returned] = await Promise.all([
    all(env, `SELECT s.*, c.name AS customer_name, c.billing_email FROM nc_subscriptions s JOIN nc_customers c ON c.id = s.customer_id
      WHERE s.created_by = 'import:stripe' AND c.erased_at IS NULL ORDER BY s.id`),
    all(env, "SELECT * FROM nc_incumbent_invoices WHERE provider = 'stripe' AND document_kind = 'invoice' AND subscription_id IS NOT NULL ORDER BY issue_date, id"),
    all(env, `SELECT i.subscription_id, i.quantity, p.provider_ref AS price_ref, p.kind = 'unit' AS metered FROM nc_items i JOIN nc_prices p ON p.id = i.price_id WHERE i.effective_to IS NULL`),
    all(env, `SELECT invoice_ref AS ref FROM nc_incumbent_history WHERE provider = 'stripe' AND kind = 'refund' AND status = 'succeeded' AND invoice_ref IS NOT NULL
      UNION SELECT json_extract(lines_json, '$.invoice') FROM nc_incumbent_invoices WHERE provider = 'stripe' AND document_kind = 'credit-note' AND status = 'issued'`),
  ])
  const group = (rows: Row[]) => { const groups = new Map<string, Row[]>(); for (const row of rows) groups.set(row.subscription_id, [...groups.get(row.subscription_id) ?? [], row]); return groups }
  const billed = group(documents), plans = group(items), givenBack = new Set(returned.map(row => row.ref))
  const cases: SwitchCase[] = [], day = today(zone, clockInstant(env))
  let uncovered = 0, afterFiles = 0

  async function compare(sub: Row) {
    const history = (billed.get(sub.id) ?? []).map(row => stripeInvoice(row, zone)), raised = history.filter(invoice => invoice.status !== 'void'), plan = plans.get(sub.id) ?? []
    const inside = raised.filter(invoice => invoice.day >= from && invoice.day < to)
    // Bills near the edges are looked at too, so that a renewal around midnight still meets its invoice.
    const earliest = addDays([from, ...inside.flatMap(invoice => invoice.start ?? [])].sort()[0], -2)
    const calendar = await subscriptionCalendar(together, sub)
    const unpaidTrial = sub.trial_payment === 'none' && !sub.trial_outcome && sub.trial_end <= day
    const bills = unpaidTrial ? [] : billsDue(sub, calendar, earliest, addDays(to, 2))
    const tolerance = Object.values(calendar.basis.prices).some(terms => terms.billing?.unit === 'day') ? 0 : 1
    const paired = new Map<Bill, Invoice[]>(), alone: Invoice[] = []
    for (const invoice of raised) {
      const near = invoice.start === null ? [] : bills.filter(bill => Math.abs(daysBetween(bill.start, invoice.start!)) <= tolerance)
      const bill = near.sort((a, b) => Math.abs(daysBetween(a.due, invoice.day)) - Math.abs(daysBetween(b.due, invoice.day)))[0]
      if (bill) paired.set(bill, [...paired.get(bill) ?? [], invoice])
      else if (inside.includes(invoice)) alone.push(invoice)
    }
    const customer = { id: sub.customer_id, name: sub.customer_name, mailable: !!sub.billing_email }
    const stripeSide = (invoices: Invoice[]) => ({ invoices, totalCents: sum(invoices, 'total_cents'), taxCents: sum(invoices, 'tax_cents') })
    for (const invoice of alone) if (invoice.total_cents !== 0) cases.push({ kind: 'not_here', customer, day: invoice.day, at: invoice.at, stripe: stripeSide([invoice]), nectar: null, held: [], better: null,
      why: invoice.start === null ? 'Stripe charged a mid-period change or an added item. The replay bills the plan alone; here a person records such a change.'
        : unpaidTrial ? 'The trial ended without a payment method, so Nectar would have ended it unpaid.' : 'No bill of the plan as it moved covers the period on this invoice.' })
    await Promise.all(bills.map(async bill => {
      const invoices = paired.get(bill) ?? [], when = invoices[0]?.day ?? bill.due
      if (when < from || when >= to) return
      if (!invoices.length) {
        if (bill.due >= (records.takenFor.get(sub.provider_ref) ?? records.takenOn!)) { afterFiles++; return }
        // Without an earlier invoice, or the start itself, the files may simply begin later.
        const starts = [sub.start_date, sub.trial_end].some(date => date && Math.abs(daysBetween(date, bill.start)) <= 1)
        if (!starts && !history.some(invoice => invoice.day < bill.due)) { uncovered++; return }
      }
      const usage = new Set(plan.filter(item => item.metered).map(item => item.price_ref))
      const usageBilled = !invoices.length || invoices.some(invoice => invoice.lines.some(line => usage.has(line.price_ref) && line.amount_cents !== 0))
      const { rating, held } = await price(together, business, sub, bill, usageBilled)
      const stripe = invoices.length ? stripeSide(invoices) : null, difference = rating.totalCents - (stripe?.totalCents ?? 0)
      if (!held.length && !difference && !(stripe?.totalCents)) return
      const base = { customer, day: when, at: invoices[0]?.at ?? zonedStart(bill.due, zone), stripe, held }
      const nectar = held.length ? { totalCents: null, taxCents: null } : { totalCents: rating.totalCents, taxCents: rating.taxCents }
      if (invoices.length > 1 && repeated(invoices)) {
        const settled = invoices.some(invoice => givenBack.has(invoice.provider_ref))
        cases.push({ ...base, nectar, kind: 'twice', better: held.length || settled ? null : 'new', why: `Stripe raised ${invoices.length} invoices for the same price and period${settled ? ', and the files show a credit note or refund for one of them' : ', and the files show no credit note or refund for them'}. Nectar bills a period once.` })
      } else if (held.length) cases.push({ ...base, nectar, kind: 'no_figure', better: stripe ? 'old' : null, why: held.includes('missing_usage') ? 'It is billed on usage, and Nectar holds none for that period.'
        : held.includes('tax_undeclared') ? 'Nectar would hold it: no tax policy is declared here yet.' : 'Nectar would hold it until a person settles an open question on it.' })
      else if (!stripe) cases.push({ ...base, nectar, kind: 'not_there', better: null, why: history.some(invoice => invoice.status === 'void' && invoice.start && Math.abs(daysBetween(invoice.start, bill.start)) <= 1)
        ? 'Stripe voided its invoice for this period and the files hold no other.' : 'The files hold no Stripe invoice for this period, and do not say why.' })
      else if (!difference && stripe.taxCents === rating.taxCents) cases.push({ ...base, nectar, kind: 'same', better: 'same', why: '' })
      else cases.push({ ...base, nectar, kind: difference < 0 ? 'less' : 'more', better: null, why: reason(sub, invoices, rating, plan) })
    }))
  }
  for (let at = 0; at < subs.length; at += 100) await Promise.all(subs.slice(at, at + 100).map(compare))
  cases.sort((a, b) => a.at - b.at || a.customer.id.localeCompare(b.customer.id) || a.kind.localeCompare(b.kind))
  return { cases, uncovered, afterFiles }
}
