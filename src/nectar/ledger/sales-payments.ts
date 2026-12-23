// How each receipt appears in the sales ledger. The earlier per-invoice link
// posted one Pantry payment for each allocation, with its own reference. Such a
// receipt keeps those pieces, so that Pantry recognises them, plus the rest.
import type { Row } from '../core'
import { localDate } from '../dates'
import type { SalesRecords } from './sales-records'
import type { Applied } from './sales-shape'

export interface PaymentPiece { id: string; reference: string; amount: number; applied: Applied[]; left: number }
export interface LaterApplication { id: string; of: string; date: string; applied: Applied[] }

const latest = (...dates: string[]) => dates.reduce((a, b) => a > b ? a : b)

/** Nectar files a payment it read from Stripe as stripe:ACCOUNT:PAYMENT. Stripe's payout names only the
 * payment, and the books match the two by that ID, so they are given the ID alone. */
const processorId = (reference: string) => /^stripe:[^:]+:(.+)$/.exec(reference)?.[1] ?? reference

/** `billed` names the entry an allocation settles, or null when its invoice is not sent as one. */
export function paymentPieces(records: SalesRecords, payment: Row, timezone: string, billed: (allocation: Row) => { id: string; date: string } | null) {
  const later: LaterApplication[] = [], pieces: PaymentPiece[] = []
  const own: PaymentPiece = { id: `payment:${payment.id}`, reference: processorId(payment.reference), amount: payment.amount_cents, applied: [], left: 0 }
  // What Pantry was already told stays as it was: an allocation made after a
  // send that included this payment is a later application, even on the same day.
  const told = records.sends.find(at => at >= payment.recorded_at) ?? Infinity
  for (const allocation of records.allocations.filter(row => row.payment_id === payment.id)) {
    const target = billed(allocation)
    const reference = `nectar-payment-${allocation.id}`
    if (records.posted.has(reference)) {
      pieces.push({ id: reference, reference, amount: allocation.amount_cents, applied: target ? [{ invoice: target.id, amount: allocation.amount_cents }] : [], left: 0 })
      own.amount -= allocation.amount_cents
      continue
    }
    if (!target) continue
    const applied = { invoice: target.id, amount: allocation.amount_cents }
    const date = localDate(allocation.allocated_at, timezone)
    if (latest(date, target.date) <= payment.received_on && allocation.allocated_at <= told && target.id.startsWith('invoice:')) {
      const same = own.applied.find(row => row.invoice === applied.invoice)
      if (same) same.amount += applied.amount
      else own.applied.push(applied)
    } else later.push({ id: `application:${allocation.id}`, of: own.id, date: latest(date, target.date, payment.received_on), applied: [applied] })
  }
  if (own.amount > 0) pieces.push(own)
  for (const piece of pieces) piece.left = piece.amount
  return { pieces, later }
}

/** Take money going back out of the pieces it came in, the ones that paid this invoice first. */
export function takeBack(pieces: PaymentPiece[], amount: number, invoice?: string) {
  const paid = (piece: PaymentPiece) => Number(piece.applied.some(row => row.invoice === invoice))
  const order = pieces.toSorted((a, b) => invoice ? paid(b) - paid(a) : Number(b.id.startsWith('payment:')) - Number(a.id.startsWith('payment:')))
  const parts: { of: string; amount: number }[] = []
  for (const piece of order) {
    const part = Math.min(amount, piece.left)
    if (part <= 0) continue
    piece.left -= part; amount -= part
    parts.push({ of: piece.id, amount: part })
  }
  // Processor evidence can exceed the receipt. The excess still names it.
  if (amount > 0 && parts.length) parts[0].amount += amount
  else if (amount > 0) parts.push({ of: order[0].id, amount })
  return parts
}
