// One Paddle transaction as the previous biller's read-only bill. Paddle sold it in its own name:
// the number is Paddle's, and so is the tax on it.
import type { Json } from '../../modules/import-kit/src/d1/index'
import type { Row } from '../core'
import { localDate } from '../dates'
import { cents, instant } from './paddle-terms'

const statuses: Record<string, string> = { completed: 'paid', paid: 'paid', billed: 'open', past_due: 'open', canceled: 'void' }

/** Whether this bill took its tax out of the price, instead of adding it on top. Paddle decides that per
 * account and country, so a subscription's own price does not always say it. */
export function taxInsidePrice(transaction: Row, items: { price: Row; quantity: number; amount: number }[]) {
  return (transaction.details?.line_items ?? []).some((line: Row) => {
    const item = items.find(row => row.price.id === line.price_id && row.quantity === line.quantity)
    const [subtotal, tax] = [cents(line.totals?.subtotal), cents(line.totals?.tax)]
    return !!item && !line.proration && subtotal !== null && !!tax && subtotal + tax === item.amount * item.quantity
  })
}

export function paddleInvoice(transaction: Row, currency: string, zone: string): Record<string, Json> | string {
  const status = Object.hasOwn(statuses, transaction.status) ? statuses[transaction.status] : null
  if (!status) return `its status is "${transaction.status}", so it was never a bill`
  if (transaction.currency_code !== currency) return `it is in ${transaction.currency_code}, and this company moves in ${currency}`
  const totals = transaction.details?.totals, issued = instant(transaction.billed_at ?? transaction.created_at)
  const [total, tax, balance] = [totals?.grand_total, totals?.tax, totals?.balance].map(cents)
  if (total === null || tax === null || balance === null || issued === null) return 'its date or totals are missing'
  const period = [transaction.billing_period?.starts_at, transaction.billing_period?.ends_at].map(instant).map(at => at === null ? null : localDate(at, zone))
  const lines: Record<string, Json>[] = []
  for (const line of transaction.details.line_items ?? []) {
    const subtotal = cents(line.totals?.subtotal), discount = cents(line.totals?.discount)
    if (subtotal === null || discount === null) return 'a line has no amounts'
    const shared = { period_start: period[0], period_end: period[1], proration: !!line.proration }
    // Revenue and MRR read the amount before tax and how often it is billed.
    const cycle = (transaction.items ?? []).find((item: Row) => (item.price?.id ?? item.price_id) === line.price_id)?.price?.billing_cycle
    lines.push({ ...shared, source_id: line.id ?? null, description: String(line.product?.name ?? ''), amount_cents: subtotal, amount_excluding_tax_cents: subtotal, quantity: line.quantity ?? null, price_ref: line.price_id ?? null,
      kind: 'imported_line', recurring: !!cycle, ...(cycle ? { interval_unit: cycle.interval, interval_count: cycle.frequency } : {}) })
    if (discount) lines.push({ ...shared, description: 'Discount', amount_cents: -discount, quantity: null, price_ref: null, kind: 'discount' })
  }
  if (!lines.length) return 'it has no lines'
  return {
    status, number: String(transaction.invoice_number ?? ''), periodStart: period[0], periodEnd: period[1],
    issueDate: localDate(issued, zone), dueDate: null, currency: currency.toLowerCase(), totalCents: total, taxCents: tax,
    paidCents: status === 'paid' ? total - balance : 0, remainingCents: status === 'open' ? balance : 0,
    lines: JSON.stringify(lines), sourceJson: JSON.stringify({ tax, collection_mode: transaction.collection_mode ?? null }),
  }
}
