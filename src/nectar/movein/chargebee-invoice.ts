// One captured Chargebee invoice as read-only history, and whether it bills one
// whole period of one subscription, so that Nectar's own bill can stand beside it.
import { billingPeriodContaining, type BillingTerms } from '../billing-calendar'
import type { Row } from '../core'
import { isDate, localDate, zonedStart } from '../dates'
import { historyReference } from './history-reports'
import { cents } from './chargebee-terms'
import { chargebeeReference } from './sources'

export const sourceRef = (value: unknown): value is string => historyReference(value) && value.length <= 125
export const timestamp = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 253402300799
export const captureDate = (value: unknown, zone: string) => {
  const date = timestamp(value) ? localDate(value * 1000, zone) : null
  return isDate(date) ? date : null
}
// Chargebee day-based billing can report the inclusive last second of a term.
export const lineEnd = (value: unknown, zone: string) => timestamp(value) ? captureDate(value + 1, zone) : null

export function invoiceLines(invoice: Row, prices: Map<string, Row>, zone: string, site: string): Row[] | null {
  if (!Array.isArray(invoice.line_items) || !invoice.line_items.length) return null
  const seen = new Set<string>()
  const lines: Row[] = []
  for (const line of invoice.line_items) {
    if (!line || !historyReference(line.id) || seen.has(line.id) || !Number.isSafeInteger(line.amount)
      || (line.subscription_id != null && !sourceRef(line.subscription_id))) return null
    const start = captureDate(line.date_from, zone), end = lineEnd(line.date_to, zone), discount = line.discount_amount ?? 0
    if (!start || !end || line.date_to < line.date_from || end < start) return null
    seen.add(line.id)
    const recurring = ['plan_item_price', 'addon_item_price'].includes(line.entity_type)
    const price = recurring ? prices.get(line.entity_id) : undefined
    if (recurring && (!price || !['day', 'week', 'month', 'year'].includes(price.period_unit) || !cents(price.period) || price.period < 1)) return null
    if (!cents(discount) || discount > line.amount || (line.unit_amount != null && !Number.isSafeInteger(line.unit_amount))) return null
    lines.push({
      source_id: line.id, price_ref: historyReference(line.entity_id) ? line.entity_id : null,
      subscription_ref: line.subscription_id == null ? null : chargebeeReference(site, line.subscription_id),
      quantity: cents(line.quantity) ? line.quantity : null, amount_cents: line.amount, unit_amount_cents: line.unit_amount ?? null,
      period_start: start, period_end: end, recurring,
      proration: typeof line.is_prorated === 'boolean' ? line.is_prorated : null,
      amount_excluding_tax_cents: line.amount - discount, discount_amount_cents: discount,
      interval_unit: price?.period_unit ?? null, interval_count: price?.period ?? null,
    })
  }
  return lines
}

/** Every recurring line runs from the same moment for one whole period. One-time charges may stand beside them. */
export function billsWholePeriod(invoice: Row, lines: Row[], sub: { anchor: string; terms: BillingTerms }, mapped: (ref: string) => boolean, zone: string) {
  const recurring = lines.flatMap((line, index) => line.recurring ? [{ line, original: invoice.line_items[index] as Row }] : [])
  if (!recurring.length || invoice.status === 'voided' || new Set(recurring.map(({ line }) => line.price_ref)).size !== recurring.length) return false
  const [{ original: { date_from: from, date_to: to } }] = recurring
  const period = billingPeriodContaining(sub.anchor, sub.terms, recurring[0].line.period_start)
  // Chargebee starts a period at the time of day the subscription began, and an hour can go or come with the season.
  const span = (zonedStart(period.end, zone) - zonedStart(period.start, zone)) / 1000
  return Math.abs(to - from - span) <= 3601 && recurring.every(({ line, original }) =>
    original.date_from === from && original.date_to === to && line.period_start === period.start && line.period_end === period.end
    && (invoice.subscription_id || line.subscription_ref) && !line.proration && line.quantity > 0 && mapped(line.price_ref))
}
