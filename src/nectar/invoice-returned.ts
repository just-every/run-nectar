// Whether everything a customer paid on an issued invoice already went back.
// Ending its service then owes no unused-day credit: the refund was that credit.
// Every fact is read from Nectar's own records; anything unsettled is not a
// full return.
import type { Bindings } from '../auth.server'
import { collectibleInvoice } from './cadence-holds'
import { all, type Row } from './core'
import { invoiceRefunds, refundRecords } from './invoice-refunds'
import { collectionUnresolved } from './invoice-voids'
import { uncreditedRefunds } from './refund-credits'

type Refund = Awaited<ReturnType<typeof invoiceRefunds>>[number]
export type ReturnedInvoice = {
  invoice: string; number: string; totalCents: number; period: { start: string; end: string }
  refunds: { id: string; amountCents: number; destination: 'original' | 'balance'; completedAt: number; reference: string | null; credit: string }[]
  /** The items whose refunded service a reactivation would bill again. */
  items: string[]
}

/** A refund was sent and its answer is not known, so crediting the same days could give them back twice. */
export const refundUnconfirmed = async (env: Bindings, invoice: string) =>
  (await refundRecords(env, invoice)).some(refund => refund.delivery === 'unconfirmed')

/** The completed refunds that returned the whole invoice, or null when any part did not go back or is not settled. */
export async function returnedInFull(env: Bindings, invoice: Row): Promise<ReturnedInvoice['refunds'] | null> {
  const notes = await all(env, 'SELECT number,amount_cents,invoice_refund_id FROM nc_credit_notes WHERE invoice_id=?', invoice.id)
  const refunds: Refund[] = await refundRecords(env, invoice.id)
  const settled = refunds.filter(refund => refund.status === 'completed' && ['sent', 'credited'].includes(refund.delivery))
  const credited = new Map(notes.map(note => [note.invoice_refund_id, note]))
  const sum = (rows: Row[], key: string) => rows.reduce((total, row) => total + row[key], 0)
  if (!notes.length || notes.length !== settled.length || settled.some(refund => !credited.has(refund.id)) ||
    sum(settled, 'amountCents') !== invoice.total_cents || sum(notes, 'amount_cents') !== invoice.total_cents ||
    refunds.some(refund => refund.delivery === 'unconfirmed')) return null
  const held = await collectibleInvoice(env, invoice.id)
  if (held.balance_cents !== 0 || held.disputedCents || held.disputes.length || await collectionUnresolved(env, invoice.id) || (await uncreditedRefunds(env, invoice.id)).length) return null
  return settled.map(refund => ({ id: refund.id, amountCents: refund.amountCents, destination: refund.destination, completedAt: refund.completedAt,
    reference: refund.refundRef ?? null, credit: credited.get(refund.id)!.number }))
}
