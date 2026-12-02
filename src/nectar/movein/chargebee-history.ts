// Captured receipts and credits are historical evidence. They never create a
// native receipt, allocate a payment, or change a captured invoice's balance.
import type { Row } from '../core'
import { isDate, localDate } from '../dates'
import { historyReference } from './history-reports'
import { chargebeeReference } from './sources'

export const chargebeeInteger = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
export const chargebeeTimestamp = (value: unknown): value is number => chargebeeInteger(value) && value <= 253402300799

export function chargebeeDate(value: unknown, zone: string) {
  const date = chargebeeTimestamp(value) ? localDate(value * 1000, zone) : null
  return isDate(date) ? date : null
}

export function chargebeeCredit(row: Row, customerId: string, zone: string, site: string, invoices: Map<string, string>) {
  const issueDate = chargebeeDate(row.date, zone)
  if (row.line_items_next_offset) return 'credit note has more line items; capture the remaining lines before moving it'
  if (row.currency_code !== 'USD' || !issueDate || !chargebeeInteger(row.total) || !chargebeeInteger(row.tax) || row.tax > row.total
    || !['adjusted', 'refunded', 'refund_due', 'voided'].includes(row.status))
    return 'credit note needs a supported status, date and USD amounts in integer cents'
  if (invoices.get(row.reference_invoice_id) !== customerId) return 'credit note needs its captured reference invoice for the same customer'

  return {
    provider: 'chargebee', providerRef: `chargebee-credit:${site}:${row.id}`,
    customerId, subscriptionId: null, number: row.id, issueDate, dueDate: null, currency: 'usd',
    status: row.status === 'voided' ? 'void' : 'issued', periodStart: issueDate, periodEnd: null,
    totalCents: row.total, taxCents: row.tax, paidCents: 0, remainingCents: 0,
    lines: JSON.stringify({ invoice: chargebeeReference(site, row.reference_invoice_id) }),
    sourceJson: JSON.stringify({ status: row.status }),
  }
}

export function chargebeeTransaction(row: Row, customerId: string, zone: string, site: string,
  invoices: Map<string, string>, subscriptions: Map<string, Row>) {
  const occurredOn = chargebeeDate(row.date, zone)
  const status = row.status === 'success' ? 'succeeded' : row.status === 'failure' ? 'failed' : null
  if (!['payment', 'refund'].includes(row.type) || !status || !occurredOn || row.currency_code !== 'USD' || !chargebeeInteger(row.amount))
    return 'transaction needs a final payment or refund status, date and USD amount in integer cents'

  const refs = row.linked_invoices ?? []
  if (!Array.isArray(refs) || refs.length > 1)
    return 'transaction has multiple invoice allocations; reconcile the split before moving it'
  if (refs.length && invoices.get(refs[0]?.invoice_id) !== customerId)
    return 'transaction needs its captured linked invoice for the same customer'
  if (row.subscription_id != null && (!historyReference(row.subscription_id) || subscriptions.get(row.subscription_id)?.customer_id !== row.customer_id))
    return 'transaction needs its captured subscription for the same customer'
  return {
    provider: 'chargebee', providerRef: chargebeeReference(site, row.id),
    customerId, kind: row.type, occurredOn, amountCents: row.amount, currency: 'usd', status,
    invoiceRef: refs.length ? chargebeeReference(site, refs[0].invoice_id) : null,
    subscriptionRef: row.subscription_id != null ? chargebeeReference(site, row.subscription_id) : null,
    payloadJson: '{}',
  }
}
