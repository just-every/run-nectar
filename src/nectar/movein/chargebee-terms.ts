// What a Chargebee subscription costs and when it renews, in Nectar's own terms:
// its billing interval and anchor, the price each customer agreed, and the
// coupons and discounts that take something off its bills.
import { billingPeriodContaining, intervalBoundary, type BillingTerms } from '../billing-calendar'
import { type Row } from '../core'
import { decimalText, micros } from '../decimal'
import { BILLING_CURRENCIES } from '../currency-codes'

export const cents = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < 100_000_000_000_000
export const dollars = (value: number) => decimalText(BigInt(value) * 10_000n)
export const supportedCurrency = (value: unknown): value is string => typeof value === 'string' && (BILLING_CURRENCIES as readonly string[]).includes(value)

const EVERY: Record<string, string> = { 'day 1': 'Daily', 'week 1': 'Weekly', 'month 1': 'Monthly', 'month 3': 'Quarterly', 'month 6': 'Every 6 months', 'month 12': 'Yearly' }
/** The name a customer reads beside the product on a bill. Chargebee's own price id stays the provider reference. */
export const periodName = (terms: BillingTerms) => EVERY[`${terms.unit} ${terms.count}`] ?? (terms.unit === 'month' && terms.count % 12 === 0 ? `Every ${terms.count / 12} years` : `Every ${terms.count} ${terms.unit}s`)

/** Chargebee bills a plan and its add-ons at the start of every period. A year is twelve months. */
export function chargebeeBillingTerms(unit: unknown, count: unknown): BillingTerms | null {
  const every = Number.isSafeInteger(count) ? (count as number) * (unit === 'year' ? 12 : 1) : 0, base = unit === 'year' ? 'month' : unit
  if (!['day', 'week', 'month'].includes(base as string) || every < 1 || every > 1200) return null
  return { unit: base as BillingTerms['unit'], count: every, timing: 'advance' }
}
export const sameTerms = (left: BillingTerms, right: BillingTerms) => left.unit === right.unit && left.count === right.count

/** The start date is the anchor while today's term still follows from it, so a 31st or 29 February keeps its day. */
export function chargebeeAnchor(start: string, termStart: string, terms: BillingTerms, termEnd: string | null) {
  // A term from 28 February to 31 March renews on the last day of the month, not the 28th: there the end tells the day.
  const from = (anchor: string) => billingPeriodContaining(anchor, terms, termStart)
  if (termEnd && termEnd > termStart && from(termEnd).start === termStart && from(termEnd).end === termEnd && from(termStart).end !== termEnd && from(start).end !== termEnd) return termEnd
  return start <= termStart && billingPeriodContaining(start, terms, termStart).start === termStart ? start : termStart
}

/** Why an item price stays in Chargebee, or null when it can arrive. */
export function itemPriceRefusal(o: Row): string | null {
  if (!supportedCurrency(o.currency_code)) return `Nectar does not bill in ${String(o.currency_code ?? '').trim().slice(0, 10)}`
  if (!['plan', 'addon'].includes(o.item_type)) return 'a one-time charge is not a subscription price; bill it here when it is due'
  if (!chargebeeBillingTerms(o.period_unit, o.period)) return 'its period is not a number of days, weeks, months or years'
  if (!['flat_fee', 'per_unit'].includes(o.pricing_model) || o.is_metered)
    return `${o.is_metered ? 'metered' : String(o.pricing_model ?? '').trim().slice(0, 40)} pricing is not imported; only flat-fee and per-unit plan or add-on prices are`
  return cents(o.price) && o.price_in_decimal == null ? null : 'the item price must be captured in integer cents'
}

/** Subscriptions keep the price agreed when they renewed, which may differ from today's list price.
 * Each such amount becomes one further version of that item price. */
export function agreedAmounts(subscriptions: Iterable<Row>, prices: Map<string, Row>) {
  const amounts = new Map<string, Set<number>>()
  for (const sub of subscriptions) for (const item of Array.isArray(sub.subscription_items) ? sub.subscription_items : []) {
    const price = prices.get(item?.item_price_id)
    if (!price || !cents(item.unit_price) || item.unit_price === price.price) continue
    amounts.set(price.id, (amounts.get(price.id) ?? new Set()).add(item.unit_price))
  }
  return new Map([...amounts].map(([ref, values]) => [ref, [...values].sort((a, b) => a - b)]))
}

interface DiscountScope { sub: Row; coupons: Map<string, Row> | null; currency: string; terms: BillingTerms; anchor: string; start: string; dateOf: (value: unknown) => string | null
  itemId: (ref: string) => string; discountId: (ref: string) => string }
type Discounts = { reason: string } | { reason?: undefined; amendments: Row[]; amountCoupons: Row[] }

/** A discount left behind would raise the customer's price, so one that cannot be kept exactly keeps the subscription in Chargebee. */
export function chargebeeDiscounts({ sub, coupons, currency, terms, anchor, start, dateOf, itemId, discountId }: DiscountScope): Discounts {
  const amendments: Row[] = [], amountCoupons: Row[] = [], found: { ref: string; name: string; rule: Row; till: unknown; applied: number }[] = []
  for (const held of sub.coupons ?? []) {
    const coupon = coupons?.get(held.coupon_id)
    if (!coupon) return { reason: `its coupon ${held.coupon_id} is only named; add coupons.json (GET /api/v2/coupons) to the capture` }
    found.push({ ref: `coupon:${coupon.id}`, name: `Chargebee coupon ${coupon.invoice_name ?? coupon.name ?? coupon.id}`, till: held.apply_till, applied: held.applied_count ?? 0,
      rule: { ...coupon, type: coupon.discount_type, percentage: coupon.discount_percentage, amount: coupon.discount_amount } })
  }
  for (const discount of sub.discounts ?? []) {
    found.push({ ref: `discount:${discount.id}`, name: `Chargebee discount ${discount.invoice_name ?? discount.id}`, till: discount.apply_till, applied: discount.applied_count ?? 0, rule: discount })
  }
  const first = billingPeriodContaining(anchor, terms, start)
  for (const { ref, name, till, applied, rule } of found) {
    // It ran out with the bill it was given for.
    if (rule.duration_type === 'one_time' && applied > 0) continue
    const last = dateOf(till), scoped = rule.apply_on === 'specific_item_price'
    if (!['forever', 'limited_period'].includes(rule.duration_type) || (rule.duration_type === 'limited_period' && !last)
      || !(rule.apply_on === 'invoice_amount' || (scoped && typeof rule.item_price_id === 'string')))
      return { reason: `${name} has terms Nectar cannot apply; the customer would lose the discount` }
    // A bill raised on or before the last day still has it, so it ends at the renewal after that day.
    const end = rule.duration_type === 'limited_period' ? billingPeriodContaining(anchor, terms, last!) : null
    if (end && end.end <= start) continue
    const id = discountId(ref)
    if (rule.type === 'percentage' && rule.percentage > 0 && rule.percentage <= 100) {
      amendments.push({ id, ...(scoped ? { itemId: itemId(rule.item_price_id) } : {}), kind: 'discount_percent', value: decimalText(micros(String(rule.percentage))), from: start, to: end?.end ?? null, note: name, status: 'approved' })
    } else if (rule.type === 'fixed_amount' && cents(rule.amount) && rule.amount > 0 && !scoped && (rule.currency_code ?? currency) === currency && terms.unit === 'month') {
      amountCoupons.push({ id, ref: `chargebee:${sub.id}:${ref}`, value: dollars(rule.amount), duration: end ? 'repeating' : 'forever', months: end ? (end.index + 1 - first.index) * terms.count : null,
        from: end ? intervalBoundary(anchor, terms, first.index) : start, priceIds: '[]', note: name })
    } else return { reason: `${name} has terms Nectar cannot apply; the customer would lose the discount` }
  }
  const order = (rows: Row[]) => rows.sort((a, b) => a.id.localeCompare(b.id))
  return { amendments: order(amendments), amountCoupons: order(amountCoupons) }
}
