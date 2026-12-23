// How each receipt appears in the sales ledger. The earlier per-invoice link
// posted one Pantry payment for each allocation, with its own reference. Such a
// receipt keeps those pieces, so that Pantry recognises them, plus the rest.
import type { Row } from '../core'
import { moneyReference } from '../bank-reference'
import { localDate } from '../dates'
import { carries, type BooksSend } from './books-sent'
import type { SalesRecords } from './sales-records'
import type { Applied } from './sales-shape'

export interface PaymentPiece { id: string; reference: string; amount: number; applied: Applied[]; left: number }
/** `matched` is the day Nectar put the money against the invoice. */
export interface LaterApplication { id: string; of: string; date: string; matched: string; applied: Applied[] }
/** What the books are about to hear, or have heard. */
export interface Telling {
  /** The instant of the send about to go out. */
  sending?: number
  booksStart?: string
  /** The months closed in the books now. */
  closed?: string[]
  /** For books nobody sends to: every later match stays an entry of its own, so a receipt once read never changes. */
  apart?: boolean
}
/** `reopened` is the last day, before this allocation, on which money went back out of its invoice. */
export interface Target { id: string; date: string; reopened: string }

const latest = (...dates: string[]) => dates.reduce((a, b) => a > b ? a : b)

/** `billed` names the entry an allocation settles, or null when its invoice is not sent as one. */
export function paymentPieces(records: SalesRecords, payment: Row, timezone: string, telling: Telling, billed: (allocation: Row) => Target | null) {
  const later: LaterApplication[] = [], pieces: PaymentPiece[] = []
  const own: PaymentPiece = { id: `payment:${payment.id}`, reference: moneyReference(payment.reference), amount: payment.amount_cents, applied: [], left: 0 }
  const day = settledDay(records.sends, payment, telling)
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
    const matched = latest(localDate(allocation.allocated_at, timezone), target.date, payment.received_on)
    const { date, inPayment } = day(allocation, matched, latest(target.date, payment.received_on, target.reopened))
    if (inPayment && target.id.startsWith('invoice:')) {
      const same = own.applied.find(row => row.invoice === applied.invoice)
      if (same) same.amount += applied.amount
      else own.applied.push(applied)
    } else later.push({ id: `application:${allocation.id}`, of: own.id, date, matched, applied: [applied] })
  }
  if (own.amount > 0) pieces.push(own)
  for (const piece of pieces) piece.left = piece.amount
  return { pieces, later }
}

/** The day an allocation counts from, and whether the payment's own entry says it. Money settles an invoice on the
 *  day it came (`came`), however late somebody matched it. What the books were already told stays as it was. */
function settledDay(sends: BooksSend[], payment: Row, { sending = Infinity, booksStart = '', closed = [], apart = false }: Telling) {
  const told = (at: number) => (send: BooksSend) => send.at >= at && carries(send, payment)
  // A send that does not name the closed months is from when an allocation counted from the day it was made.
  const early = sends.filter(send => !send.closed), dated = sends.filter(send => send.closed)
  const firstEarly = early.find(send => send.at >= payment.recorded_at)?.at ?? Infinity
  const paymentTold = early.some(told(payment.recorded_at)) ? -Infinity : dated.find(told(payment.recorded_at))?.at ?? sending
  return (allocation: Row, matched: string, came: string) => {
    const at = allocation.allocated_at, onTheDay = matched === payment.received_on
    if (early.some(told(at))) return { date: matched, inPayment: onTheDay && at <= firstEarly }
    if (apart) return { date: came, inPayment: onTheDay }
    // The books hold what was open when they started, so nothing is settled before that.
    if (came < booksStart) return { date: matched, inPayment: onTheDay && at <= paymentTold }
    if (came === payment.received_on && at <= paymentTold) return { date: came, inPayment: true }
    // A closed month never changes. Which months were closed when the books heard of this decides, also later.
    const shut = dated.find(told(at))?.closed ?? closed
    return { date: shut.includes(came.slice(0, 7)) ? matched : came, inPayment: false }
  }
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
