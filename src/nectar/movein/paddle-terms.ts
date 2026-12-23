// What one Paddle subscription bills, read as Nectar terms, or the reason it stays at Paddle.
import { intervalBoundary, type BillingTerms } from '../billing-calendar'
import type { Row } from '../core'
import { localDate } from '../dates'
import { decimalText, micros } from '../decimal'
import { boundaryFrom } from './stripe'

const MAX_ITEMS = 6
export const instant = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null
export const cents = (value: unknown) => typeof value === 'string' && /^\d{1,13}$/.test(value) ? Number(value) : null

export interface PaddleItem { price: Row; product: Row; quantity: number; amount: number; key: string }
export interface PaddleDiscount { ref: string; label: string; percent: string; from: string; to: string | null; itemKeys: string[] | null }
export interface PaddleTerms {
  terms: BillingTerms; start: string; anchor: string; trialEnd: string | null; end: string | null
  items: PaddleItem[]; discount: PaddleDiscount | null
}

/** Paddle bills every recurring item at the start of its period. */
export function paddleBillingTerms(cycle: Row | null | undefined): BillingTerms | null {
  const unit = cycle?.interval === 'year' ? 'month' : cycle?.interval, count = Number(cycle?.frequency) * (cycle?.interval === 'year' ? 12 : 1)
  return ['day', 'week', 'month'].includes(unit) && Number.isSafeInteger(count) && count >= 1 && count <= 1200 ? { unit, count, timing: 'advance' } : null
}

/** A price can carry its own amount for some countries; the customer's address decides which one Paddle charges. */
function chargedPrice(price: Row, country: string): Row | undefined {
  return (price.unit_price_overrides ?? []).find((row: Row) => row.country_codes?.includes(country))?.unit_price ?? price.unit_price
}

function discountOf(sub: Row, coupon: Row | undefined, items: PaddleItem[], anchor: number, anchorDate: string, start: string, terms: BillingTerms, zone: string): PaddleDiscount | string | null {
  const starts = instant(sub.discount.starts_at), ends = instant(sub.discount.ends_at)
  if (!coupon) return `its discount ${sub.discount.id} is not in discounts.json; without it the customer would be billed the full price`
  if (coupon.type !== 'percentage' || !/^\d{1,3}(\.\d{1,4})?$/.test(String(coupon.amount))) return `discount ${coupon.id} takes a fixed amount off, which this move cannot carry; the customer would lose it`
  if (starts === null) return `discount ${coupon.id} has no start date`
  // Paddle discounts whole bills raised while the discount runs, so its dates move to billing boundaries.
  const applies = boundaryFrom(anchor / 1000, anchorDate, terms, starts / 1000)
  const to = ends !== null ? boundaryFrom(anchor / 1000, anchorDate, terms, ends / 1000).date : coupon.recur ? null : intervalBoundary(anchorDate, terms, applies.index + 1)
  const from = starts <= (instant(sub.started_at ?? sub.first_billed_at) ?? starts) ? start : applies.date
  if (to && to <= from) return null
  const only: string[] | undefined = coupon.restrict_to?.length ? coupon.restrict_to : undefined
  const covered = only && items.filter(item => only.includes(item.price.id) || only.includes(item.product.id)).map(item => item.key)
  if (covered && !covered.length) return null
  return { ref: `${sub.id}:${coupon.id}`, label: `Paddle discount ${coupon.code ?? coupon.description ?? coupon.id}`.slice(0, 200), percent: decimalText(micros(String(coupon.amount))), from, to, itemKeys: covered ?? null }
}

/** Reads one subscription. A string is the reason it stays at Paddle. */
export function paddleTerms(sub: Row, address: Row | undefined, discounts: Map<string, Row>, currency: string, zone: string): PaddleTerms | string {
  if (sub.status === 'canceled') return `it ended at Paddle${instant(sub.canceled_at) ? ` on ${localDate(instant(sub.canceled_at)!, zone)}` : ''}, so there is nothing left to bill`
  if (sub.status === 'paused') return 'it is paused at Paddle. Resume it there, then capture again to move it'
  if (!['active', 'past_due', 'trialing'].includes(sub.status)) return `its status "${sub.status}" is not one this move knows`
  if (sub.currency_code !== currency) return `it is billed in ${sub.currency_code}, and this company moves in ${currency}`
  const change = sub.scheduled_change
  if (change && change.action !== 'cancel') return `Paddle will ${change.action} it on ${localDate(instant(change.effective_at) ?? NaN, zone)}. Settle that change there first`
  const terms = paddleBillingTerms(sub.billing_cycle)
  if (!terms) return 'its billing interval is not one Nectar has'
  const starts = instant(sub.started_at ?? sub.first_billed_at ?? sub.created_at), renews = instant(sub.current_billing_period?.ends_at ?? sub.next_billed_at)
  if (starts === null || renews === null) return 'the capture does not say when it started and when it renews'

  const listed = sub.items ?? [], items: PaddleItem[] = []
  if (!listed.length || listed.length > MAX_ITEMS) return `it has ${listed.length} items; the move takes 1 to ${MAX_ITEMS}`
  for (const item of listed) {
    const { price, product } = item
    if (!price?.id || !product?.id || product.id !== price.product_id) return 'an item is captured without its price and product'
    if (!item.recurring || !price.billing_cycle) return `price ${price.id} is billed once, not at each renewal`
    const own = paddleBillingTerms(price.billing_cycle)
    if (own?.unit !== terms.unit || own.count !== terms.count) return 'its items renew at different intervals'
    if (price.tax_mode === 'internal') return `price ${price.id} already includes tax, and Nectar adds tax on top. Give it a price without tax first`
    const charged = chargedPrice(price, address?.country_code ?? ''), amount = cents(charged?.amount)
    if (charged?.currency_code !== currency || amount === null) return `price ${price.id} has no ${currency} amount for this customer's country`
    if (!Number.isSafeInteger(item.quantity) || item.quantity < 1) return `price ${price.id} has no usable quantity`
    const key = `${price.id}:${amount}`
    if (items.some(row => row.key === key)) return `price ${price.id} appears twice`
    items.push({ price, product, quantity: item.quantity, amount, key })
  }

  // The renewal date moves by whole months from the day the customer began. Where Paddle has
  // moved it since, the period now running, or the renewal itself, is the day that counts.
  const renewal = localDate(renews, zone)
  const anchor = [starts, instant(sub.first_billed_at), instant(sub.current_billing_period?.starts_at), renews]
    .find(at => at !== null && boundaryFrom(at / 1000, localDate(at, zone), terms, renews / 1000).date === renewal)!
  const start = localDate(starts, zone), anchorDate = localDate(anchor, zone)
  const trialEnd = sub.status === 'trialing' && renewal > start ? renewal : null
  const end = change ? localDate(instant(change.effective_at) ?? NaN, zone) : null
  const discount = sub.discount ? discountOf(sub, discounts.get(sub.discount.id), items, anchor, anchorDate, start, terms, zone) : null
  if (typeof discount === 'string') return discount
  return { terms, start, anchor: anchorDate, trialEnd, end, items, discount }
}
