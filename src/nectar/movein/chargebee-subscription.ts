// One captured Chargebee subscription as a Nectar shadow subscription, or the
// reason it has to stay in Chargebee.
import { billingPeriodContaining, intervalBoundary, type BillingTerms } from '../billing-calendar'
import type { Row } from '../core'
import { captureDate, lineEnd } from './chargebee-invoice'
import { cents, chargebeeAnchor, chargebeeBillingTerms, chargebeeDiscounts, sameTerms, supportedCurrency } from './chargebee-terms'

export interface MappedPrice { kind: string; currency: string; terms: BillingTerms; /** Nectar's price for each amount in cents. */ amounts: Map<number, string>; list: number }
export interface MappedSubscription { id: string; anchor: string; terms: BillingTerms }
interface Capture {
  customers: Map<string, { id: string; currency: string }>; prices: Map<string, MappedPrice>; itemPrices: Map<string, Row>; coupons: Map<string, Row> | null
  zone: string; targetId: (kind: string, ref: string) => string; itemRef: (sub: string, price: string) => string
}
const every = ({ unit, count }: BillingTerms) => count === 1 ? unit : unit === 'month' && count % 12 === 0 ? count === 12 ? 'year' : `${count / 12} years` : `${count} ${unit}s`
const statuses = ['active', 'in_trial', 'non_renewing', 'cancelled', 'future']

/** Why one item of a subscription cannot be billed here, or the price it is billed at. */
function itemPrice(item: Row, seen: Set<string>, capture: Capture, terms: BillingTerms, currency: string): { reason: string } | { reason?: undefined; id: string; cents: number } {
  const ref = item?.item_price_id, price = capture.prices.get(ref), source = capture.itemPrices.get(ref)
  if (!price) return { reason: `its price ${ref} was not imported${source ? '' : ': it is not in item_prices.json'}; see that price for the reason` }
  if (item.charge_once || item.charge_on_event || item.billing_cycles != null || (item.charge_on_option && item.charge_on_option !== 'on_every_subscription_renewal'))
    return { reason: `${ref} is not charged at every renewal, which the import cannot keep` }
  if (seen.has(ref) || !cents(item.quantity) || item.quantity < 1 || item.quantity > 1_000_000 || (price.kind === 'flat' && item.quantity !== 1))
    return { reason: 'subscription needs distinct supported item prices with valid quantities' }
  if (item.unit_price_in_decimal != null) return { reason: `${ref} has a price finer than a cent` }
  if (price.currency !== currency) return { reason: `${ref} is priced in ${price.currency} and the subscription is billed in ${currency}` }
  if (!sameTerms(price.terms, terms)) return { reason: `${ref} is priced for every ${every(price.terms)} and the subscription is billed every ${every(terms)}; split it in Chargebee first` }
  const amount = item.unit_price ?? price.list, id = price.amounts.get(amount)
  return id ? { id, cents: amount } : { reason: `${ref} has an agreed price Nectar cannot read` }
}

export function mapSubscription(o: Row, capture: Capture): { reason: string } | { reason?: undefined; value: Row; mapped: MappedSubscription } {
  const { zone } = capture, date = (value: unknown) => captureDate(value, zone), customer = capture.customers.get(o.customer_id)
  if (!customer) return { reason: 'subscription needs its captured customer' }
  if (o.status === 'paused') return { reason: 'it is paused in Chargebee and stays there. Resume it there, then capture again to move it' }
  if (!statuses.includes(o.status)) return { reason: `subscription status is outside the supported shadow terms: ${String(o.status).slice(0, 40)}` }
  if (!supportedCurrency(o.currency_code)) return { reason: `Nectar does not bill in ${String(o.currency_code).slice(0, 10)}` }
  if (customer.currency !== o.currency_code) return { reason: `its customer is billed in ${customer.currency} here, and this subscription in ${o.currency_code}. Nectar bills each customer in one currency` }
  const terms = chargebeeBillingTerms(o.billing_period_unit, o.billing_period)
  if (!terms) return { reason: 'its billing period is not a number of days, weeks, months or years' }
  if (o.item_tiers?.length) return { reason: `${[...new Set((o.item_tiers as Row[]).map(tier => tier?.item_price_id))].join(', ')} is priced in tiers, which the import cannot keep. The subscription stays in Chargebee until it has a flat or per-unit price` }

  const start = date(o.started_at ?? o.start_date ?? o.activated_at), term = date(o.current_term_start ?? o.next_billing_at ?? o.started_at ?? o.start_date ?? o.activated_at)
  const trialEnd = date(o.trial_end)
  if (!start || !term || (o.status === 'in_trial' && (!trialEnd || trialEnd <= start))) return { reason: 'missing service dates' }
  const anchor = chargebeeAnchor(start, term, terms, lineEnd(o.current_term_end, zone)), day = Number(anchor.slice(8)), cycles = o.remaining_billing_cycles
  const limited = ['active', 'in_trial', 'future'].includes(o.status) && !o.contract_term && Number.isSafeInteger(cycles)
  const end = o.status === 'non_renewing' ? lineEnd(o.current_term_end, zone) : o.status === 'cancelled' ? date(o.cancelled_at)
    : limited ? intervalBoundary(anchor, terms, billingPeriodContaining(anchor, terms, term).index + (o.current_term_start ? 1 : 0) + cycles)
      : o.contract_term?.action_at_term_end === 'cancel' ? lineEnd(o.contract_term.contract_end, zone) : date(o.cancelled_at)
  if (['cancelled', 'non_renewing'].includes(o.status) && (!end || end <= start)) return { reason: 'missing service dates, or it ended on the day it started' }

  if (!Array.isArray(o.subscription_items) || o.subscription_items.length < 1 || o.subscription_items.length > 6) return { reason: 'capture between one and six subscription items' }
  const items = [], seen = new Set<string>()
  let period = 0n
  for (const item of o.subscription_items) {
    const price = itemPrice(item, seen, capture, terms, o.currency_code)
    if (price.reason !== undefined) return { reason: price.reason }
    seen.add(item.item_price_id)
    period += BigInt(price.cents) * BigInt(item.quantity)
    items.push({ id: capture.itemRef(o.id, item.item_price_id), priceId: price.id, quantity: item.quantity, from: start, to: null, providerRef: null })
  }
  if (period > BigInt(Number.MAX_SAFE_INTEGER)) return { reason: 'subscription charges exceed Nectar’s supported cent range' }
  const discounts = chargebeeDiscounts({ sub: o, coupons: capture.coupons, currency: o.currency_code, terms, anchor, start, dateOf: date,
    itemId: ref => capture.itemRef(o.id, ref), discountId: ref => capture.targetId('discount', `${o.id}\n${ref}`) })
  if (discounts.reason !== undefined) return { reason: discounts.reason }
  const plain = day <= 28 && terms.unit === 'month' && terms.count === 1
  return {
    mapped: { id: capture.targetId('subscription', o.id), anchor, terms },
    value: {
      customerId: customer.id, anchorDay: Math.min(day, 28), startDate: start, trialEnd: trialEnd && trialEnd > start ? trialEnd : null, endDate: end && end > start ? end : null,
      scheduleRef: o.has_scheduled_changes ? date(o.changes_scheduled_at) ?? 'date not captured' : null, collection: o.auto_collection === 'on' ? 'charge_automatically' : '',
      ...(plain ? {} : { billingAnchorDate: anchor }), items: items.sort((a, b) => a.id.localeCompare(b.id)), amendments: discounts.amendments,
      ...(discounts.amountCoupons.length ? { amountCoupons: discounts.amountCoupons } : {}),
    },
  }
}
