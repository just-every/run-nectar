// Subscription events, rather than paid invoice amounts, retain source run rates.
import type { Row } from '../core'
import { insist, parseJson } from '../core'
import { BILLING_CURRENCIES } from '../currency-codes'
import { localDate, zonedStart } from '../dates'
import { decimalText } from '../decimal'
import type { RatingInput, PriceIn, AmendmentIn } from '../rating'
import { historicalHref } from './history-reports'

export const usesCapturedContract = (sub: Row, asOf: string) => sub.origin === 'import' && (!sub.cutover_start || asOf < sub.cutover_start)

/** The first day a moved-in subscription's terms are known without its Stripe creation event: the day they were
 *  captured, or its cutover if that came first. Null where the event is retained or the terms are native. */
export function capturedOn(sub: Row, events: Row[], zone: string, today: string): string | null {
  if (sub.origin !== 'import' || sub.historical_only) return null
  if (events.some(row => row.customer_id === sub.customer_id && row.subscription_ref === sub.provider_ref
    && parseJson<Row>(row.payload_json, {}).type === 'customer.subscription.created')) return null
  // Never later than today, where a local clock runs behind the one that dates records.
  return [localDate(sub.created_at, zone), today, sub.cutover_start ?? today].sort()[0]
}

const ref = (value: any): string => typeof value === 'string' ? value : value?.id
const day = (value: unknown, zone: string): string | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? localDate(value * 1000, zone) : null

export function capturedNormalizedInput(sub: Row, events: Row[], through: string, zone: string) {
  const snapshots = events.filter(row => row.customer_id === sub.customer_id && row.subscription_ref === sub.provider_ref)
    .map(row => ({ row, event: parseJson<Row>(row.payload_json, {}) }))
    .filter(({ event }) => Number.isSafeInteger(event.created) && event.created * 1000 < zonedStart(through, zone))
    .sort((a, b) => a.event.created - b.event.created || a.row.id.localeCompare(b.row.id))
  // A creation snapshot establishes the first state. Missing history is refused,
  // rather than silently backfilling today's catalogue over an earlier month.
  insist(snapshots.some(({ event }) => event.type === 'customer.subscription.created'), 'normalized_history_evidence_required', 409)
  const { row, event } = snapshots.at(-1)!, source = event.data?.object
  insist(source?.id === sub.provider_ref && Array.isArray(source.items?.data) && source.items.has_more !== true, 'normalized_history_evidence_required', 409)
  const prices: Record<string, PriceIn> = {}, items: RatingInput['items'] = [], amendments: AmendmentIn[] = [], planPriceIds: string[] = []
  const asOf = localDate(zonedStart(through, zone) - 1, zone)
  const start = day(source.start_date, zone)
  insist(start, 'normalized_history_evidence_required', 409)
  for (const item of source.items.data) {
    const price = item.price
    insist(price && typeof price === 'object' && price.currency === source.items.data[0].price.currency && BILLING_CURRENCIES.includes(price.currency?.toUpperCase()) && price.recurring,'normalized_source_price_unsupported', 409)
    const priceId = ref(price)
    insist(typeof priceId === 'string', 'normalized_history_evidence_required', 409)
    // Membership includes usage prices even though usage contributes no run rate.
    planPriceIds.push(priceId)
    if (price.recurring.usage_type === 'metered') continue
    insist(price.billing_scheme !== 'tiered', 'normalized_source_price_unsupported', 409)
    const id = ref(price), unit = price.recurring.interval, count = price.recurring.interval_count ?? 1
    insist(typeof id === 'string' && ['day', 'week', 'month', 'year'].includes(unit) && Number.isSafeInteger(count) && count > 0, 'normalized_history_evidence_required', 409)
    const amount = price.unit_amount_decimal ?? price.unit_amount
    insist(typeof amount === 'number' && Number.isSafeInteger(amount) || typeof amount === 'string' && /^\d+(?:\.\d{1,4})?$/.test(amount), 'normalized_history_evidence_required', 409)
    // Stripe unit_amount_decimal is cents, while native unitAmount is dollars.
    const [whole, fraction = ''] = String(amount).split('.')
    const unitAmount = decimalText(BigInt(whole) * 10_000n + BigInt(fraction.padEnd(4, '0')))
    const kind = price.recurring.usage_type === 'metered' ? 'unit' : price.metadata?.nectar_kind === 'seat' ? 'seat' : 'flat'
    prices[id] = { id, kind, unitAmount, meterId: null, taxable: false, label: id, unitLabel: '',
      billing: { unit: unit === 'year' ? 'month' : unit, count: count * (unit === 'year' ? 12 : 1), timing: 'arrears' } }
    const quantity = item.quantity ?? 1
    insist(typeof item.id === 'string' && Number.isSafeInteger(quantity) && quantity >= 0, 'normalized_history_evidence_required', 409)
    items.push({ id: item.id, priceId: id, quantity, from: start, to: null })
  }
  const addDiscounts = (owner: Row, scopedItem: Row | null) => {
    const seen = new Set<string>()
    const discounts = [...(owner.discount ? [owner.discount] : []), ...(Array.isArray(owner.discounts) ? owner.discounts : [])]
    for (const discount of discounts) {
      const coupon = discount?.coupon ?? discount?.source?.coupon
      insist(discount && typeof discount === 'object' && coupon && typeof coupon === 'object', 'normalized_source_discount_evidence_required', 409)
      const id = discount.id ?? coupon.id
      insist(typeof id === 'string', 'normalized_source_discount_evidence_required', 409)
      if (seen.has(id)) continue
      seen.add(id)
      if (coupon.amount_off !== undefined && coupon.amount_off !== null) continue
      insist(typeof coupon.percent_off === 'number' && Number.isFinite(coupon.percent_off) && coupon.percent_off >= 0 && coupon.percent_off <= 100, 'normalized_source_discount_evidence_required', 409)
      const targets = coupon.applies_to?.products
      insist(targets === undefined || Array.isArray(targets), 'normalized_source_discount_evidence_required', 409)
      const covered = (scopedItem ? [scopedItem] : source.items.data).filter((item: Row) =>
        items.some(operand => operand.id === item.id) && (!targets || targets.includes(ref(item.price.product))))
      for (const item of covered) amendments.push({ id, itemId: item.id, kind: 'discount_percent', value: String(coupon.percent_off), priceId: ref(item.price),
        from: day(discount.start, zone) ?? start, to: day(discount.end, zone), note: '' })
    }
  }
  addDiscounts(source, null)
  for (const item of source.items.data) addDiscounts(item, item)
  const inactive = !['active', 'past_due'].includes(source.status)
  const ended = day(source.ended_at, zone) ?? (inactive ? row.occurred_on : null)
  const cancelAt = day(source.cancel_at ?? (source.cancel_at_period_end ? source.current_period_end : null), zone)
  const currency = source.items.data[0]?.price.currency.toUpperCase() ?? 'USD'
  const input: RatingInput = { version: 'nectar-rating-1', ...(currency === 'USD' ? {} : { currency }), timezone: zone, tax: { mode: 'no_tax', rate: '0', jurisdiction: '', exempt: false, exemptRef: '' },
    subscription: { id: sub.id, anchorDay: sub.anchor_day, startDate: start, trialEnd: day(source.trial_end, zone),
      endDate: [ended, cancelAt].filter((value): value is string => !!value).sort()[0] ?? null, billFrom: null },
    period: { start: asOf, end: through }, items, prices, amendments, events: [] }
  return { input, planPriceIds, source: { provider: 'stripe', reference: row.provider_ref, href: historicalHref(sub.customer_id, row.id), eventCreated: event.created,
    status: source.status, ...(source.pause_collection ? { collectionPaused: true } : {}) } }
}
