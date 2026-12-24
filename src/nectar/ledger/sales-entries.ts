// Nectar's records as sales-ledger entries, in any currency. Everything that
// changes what a customer owes becomes an entry: with its own kind where the
// ledger has one, otherwise as `other` with the reason. The effects of all
// entries add up to the figure in sales-balance.ts, which reads the balances.
import type { Bindings } from '../../auth.server'
import { arrivedFrom, type Arrived } from '../bank-reference'
import { requireBusiness } from '../business'
import type { Row } from '../core'
import { addDays, localDate, zonedStart } from '../dates'
import { reversingTax } from '../payment-matching'
import { movedInStripe } from './books-clearing'
import type { BooksSend } from './books-sent'
import { paymentPieces, takeBack, type PaymentPiece, type Target, type Telling } from './sales-payments'
import { salesRecords, type SalesRecords } from './sales-records'
import { inOrder, type SalesCustomer, type SalesEntry, type SalesFact, type SalesLine } from './sales-shape'
import { creditLines, invoiceLines } from './sales-tax-lines'

/** `held` names entries of an erased customer: compared, never sent for recording.
 * `arrived` is what the bank took for a payment that settles bills in another currency.
 * `stripe` names payments and refunds whose money moved in Stripe.
 * `refundsFirst` names, for a credit note, the refunds that go before it. */
export interface SalesBook { entries: SalesEntry[]; held: Set<string>; arrived: Map<string, Arrived>; stripe: Set<string>; refundsFirst: Map<string, string[]>; sends: BooksSend[] }

/** Every entry dated up to `to`. `telling` says what the books already know, and when they are closed. */
export async function salesEntries(env: Bindings, to: string, telling: Telling): Promise<SalesBook> {
  const business = await requireBusiness(env)
  return buildEntries(await salesRecords(env, to, zonedStart(addDays(to, 1), business.timezone)), business, to, telling)
}

const latest = (a: string, b: string) => a > b ? a : b
const PREPAID = 'A prepaid purchase. The money is earned as it is used, so it is not an ordinary sale.'
const ENTITY = 'This belongs to a separate billing entity, not to this company’s books.'

export function buildEntries(records: SalesRecords, business: { timezone: string; tax_country: string; tax_label: string }, to: string, telling: Telling): SalesBook {
  const entries: SalesEntry[] = [], held = new Set<string>(), arrived = new Map<string, Arrived>(), stripe = new Set<string>()
  const day = (at: number) => localDate(at, business.timezone)
  const add = (row: { customer_id: string; currency: string }, id: string, date: string, fact: SalesFact) => {
    if (date > to) return
    const source = records.customers.get(row.customer_id)!
    const customer: SalesCustomer = { id: source.id, name: source.name,
      ...(source.billing_email && !source.erased_at ? { email: source.billing_email } : {}),
      ...(source.contact_id ? { contactId: source.contact_id } : {}) }
    if (source.erased_at) held.add(id)
    entries.push({ id, date, currency: row.currency, customer, ...fact } as SalesEntry)
  }
  const separate = (row: Row) => !!(row.billing_entity_id ?? records.customers.get(row.customer_id)!.billing_entity_id)

  // Invoices, and the lines a credit on each one is split over.
  const lines = new Map<string, SalesLine[]>()
  for (const invoice of records.invoices.values()) {
    // A bill for nothing changes nothing.
    if (invoice.total_cents === 0) continue
    const split = invoice.total_cents > 0 ? invoiceLines(invoice, business) : null
    const reason = separate(invoice) ? ENTITY : invoice.prepaid ? PREPAID
      : invoice.total_cents < 0 ? 'An invoice with a total below zero.'
      : !split ? 'Nectar cannot state this invoice’s tax as whole sales lines.' : null
    if (!reason) lines.set(invoice.id, split!)
    add(invoice as never, `invoice:${invoice.id}`, invoice.issue_date, reason
      ? { kind: 'other', number: invoice.number, amount: invoice.total_cents, reason }
      : { kind: 'invoice', number: invoice.number, due: latest(invoice.due_date ?? invoice.issue_date, invoice.issue_date), total: invoice.total_cents, lines: split! })
  }

  // Credit notes, voids included. An ordinary credit has no tax recorded on it, so it follows the invoice's own ratio.
  const credited = new Map<string, { amount: number; tax: number }>()
  const creditDate = new Map<string, string>(), ownCredit = new Set<string>()
  for (const credit of records.credits.values()) {
    const invoice = records.invoices.get(credit.invoice_id)
    if (!invoice) continue
    const before = credited.get(invoice.id) ?? { amount: 0, tax: 0 }
    const tax = credit.tax_cents ?? (invoice.tax_cents ? reversingTax({ total: invoice.total_cents, tax: invoice.tax_cents }, before, credit.amount_cents) : 0)
    credited.set(invoice.id, { amount: before.amount + credit.amount_cents, tax: before.tax + tax })
    const date = latest(day(credit.issued_at), invoice.issue_date)
    creditDate.set(credit.id, date)
    const billed = lines.get(invoice.id)
    const split = billed && creditLines(billed, `Credit ${credit.number}`, credit.amount_cents - tax, tax)
    if (split) ownCredit.add(credit.id)
    add(credit as never, `credit:${credit.id}`, date, split
      ? { kind: 'credit', number: credit.number, invoice: `invoice:${invoice.id}`, total: credit.amount_cents, lines: split, reason: credit.reason || 'Not recorded' }
      : { kind: 'other', number: credit.number, amount: -credit.amount_cents, reason: `A credit on ${invoice.number}, which is not sent as an invoice.` })
  }
  for (const row of records.carried) {
    const credit = records.credits.get(row.credit_id), invoice = records.invoices.get(row.invoice_id)
    if (!credit || !invoice || !ownCredit.has(credit.id) || !lines.has(invoice.id)) continue
    add(credit as never, `application:${row.id}`, latest(latest(day(row.applied_at), creditDate.get(credit.id)!), invoice.issue_date),
      { kind: 'application', of: `credit:${credit.id}`, applied: [{ invoice: `invoice:${invoice.id}`, amount: row.amount_cents }] })
  }

  // Bad debts and what is paid on them later.
  const recoveryOf = new Map<string, { id: string; date: string }>(), recovered = new Map<string, number>()
  for (const row of records.writeOffs) {
    const invoice = records.invoices.get(row.invoice_id)
    if (!invoice) continue
    add({ customer_id: row.customer_id, currency: invoice.currency }, `write-off:${row.id}`, latest(day(row.approved_at), invoice.issue_date), lines.has(invoice.id)
      ? { kind: 'bad_debt', invoice: `invoice:${invoice.id}`, amount: row.amount_cents, reason: row.reason || 'Not recorded' }
      : { kind: 'other', number: invoice.number, amount: -row.amount_cents, reason: `A write-off on ${invoice.number}, which is not sent as an invoice.` })
  }
  for (const row of records.recoveries) {
    const invoice = records.invoices.get(row.invoice_id)
    if (!invoice || !records.payments.has(row.payment_id)) continue
    const count = (recovered.get(invoice.id) ?? 0) + 1, id = `recovery:${row.id}`
    recovered.set(invoice.id, count)
    const date = latest(day(row.recorded_at), invoice.issue_date)
    if (lines.has(invoice.id)) recoveryOf.set(row.allocation_id, { id, date })
    add({ customer_id: row.customer_id, currency: invoice.currency }, id, date, lines.has(invoice.id)
      ? { kind: 'recovery', number: `${invoice.number}-R${count}`, invoice: `invoice:${invoice.id}`, amount: row.amount_cents }
      : { kind: 'other', number: invoice.number, amount: row.amount_cents, reason: `Money recovered on ${invoice.number}, which is not sent as an invoice.` })
  }

  // Receipts, then what was put against an invoice later.
  const pieces = new Map<string, PaymentPiece[]>(), wentBack = moneyBack(records, day)
  const target = (allocation: Row): Target | null => {
    const invoice = records.invoices.get(allocation.invoice_id), found = recoveryOf.get(allocation.id)
      ?? (invoice && lines.has(invoice.id) ? { id: `invoice:${invoice.id}`, date: invoice.issue_date as string } : null)
    return found && { ...found, reopened: (wentBack.get(allocation.invoice_id) ?? []).reduce((date, row) => row.at < allocation.allocated_at ? latest(date, row.date) : date, '') }
  }
  for (const payment of records.payments.values()) {
    const bank = arrivedFrom(payment.evidence)
    if (bank) arrived.set(`payment:${payment.id}`, bank)
    if (separate(payment)) {
      add(payment as never, `payment:${payment.id}`, payment.received_on, { kind: 'other', number: payment.reference, amount: -payment.amount_cents, reason: ENTITY })
      continue
    }
    const built = paymentPieces(records, payment, business.timezone, telling, target)
    pieces.set(payment.id, built.pieces)
    for (const { id, reference, amount, applied } of built.pieces) {
      add(payment as never, id, payment.received_on, { kind: 'payment', reference, amount, applied })
      if (movedInStripe(payment.reference)) stripe.add(id)
    }
    for (const { id, of, date, matched, applied } of built.later) add(payment as never, id, date, { kind: 'application', of, applied, ...(telling.apart && matched > date ? { matched } : {}) })
  }

  // Money that went back. It comes out of its payment and makes the invoice owed
  // again. Its credit note, sent after it, then closes that part. The credit alone
  // would first settle whatever a part-paid invoice still owes.
  const refundsFirst = new Map<string, string[]>()
  // `typed` is the reference a person gave when the money went back outside Nectar, perhaps by bank transfer.
  const refund = (id: string, paymentId: string, amount: number, date: string, reason: string, invoiceId?: string, creditId?: string | null, typed?: string | null) => {
    const payment = records.payments.get(paymentId)
    if (!payment || date > to) return false
    date = latest(date, payment.received_on)
    const parts = pieces.get(paymentId)
    if (!parts) add(payment as never, id, date, { kind: 'other', amount, reason: ENTITY })
    else {
      const invoice = invoiceId && lines.has(invoiceId) ? `invoice:${invoiceId}` : undefined
      takeBack(parts, amount, invoice).forEach((part, index) => {
        const partId = index ? `${id}:${index + 1}` : id
        add(payment as never, partId, date, { kind: 'refund', of: part.of, amount: part.amount, reason: reason || 'Not recorded', ...(invoice ? { invoice } : {}) })
        if (movedInStripe(payment.reference) && (!typed || movedInStripe(typed))) stripe.add(partId)
        if (creditId) refundsFirst.set(`credit:${creditId}`, [...refundsFirst.get(`credit:${creditId}`) ?? [], partId])
      })
    }
    return true
  }
  // Nectar settles a refund with its credit note. While only one of the two has
  // happened, its balances leave out the other, so name that difference. When the
  // other one is only dated later, both sides meet by themselves on its day.
  const pair = (id: string, payment: Row | undefined, amount: number, credit: Row | undefined, moneyBack: boolean, date: string) => {
    const issued = credit?.credit_id ? creditDate.get(credit.credit_id) : undefined
    if (!payment || !!issued === moneyBack) return
    const settles = (when: string) => `Nothing is left to do: issue no credit and post nothing by hand. A check up to ${when} or later has both.`
    if (issued) return add(payment as never, `unpaired:${id}`, issued, { kind: 'other', amount, reason: `Credit note ${credit!.credit_number} counts from ${issued}, and its money went back on ${date}.`, next: settles(date) })
    const later = credit?.credited_at ? day(credit.credited_at) : null
    add(payment as never, `unpaired:${id}`, date, later
      ? { kind: 'other', amount: -amount, reason: `Credit note ${credit!.credit_number} for this refund is issued and dated ${later}, so before that day Nectar shows the invoice as paid.`, next: settles(later) }
      : { kind: 'other', amount: -amount, reason: 'This refund has no credit note in Nectar, so Nectar still shows the invoice as paid. Issue the credit in Nectar.' })
  }
  // The processor later failed these refunds, so no money went back. Their credits stay.
  const made = new Set(records.processorRefunds.map(row => row.refund_ref))
  const failed = records.refunds.filter(row => row.failed || row.made_in_processor && !made.has(row.refund_ref))
  const lost = new Set(failed.map(row => row.refund_ref))
  const nameOf = (row: Row) => (row.made_in_processor ? row.refund_ref : row.id) as string
  const inProcessor = new Map(records.refunds.filter(row => row.made_in_processor).map(row => [row.refund_ref as string, row]))
  for (const row of records.refunds.filter(row => !row.made_in_processor && !row.failed)) {
    const date = countsOn(row, day)
    const done = refund(`refund:${row.id}`, row.payment_id, row.amount_cents, date, sentBack(row, date), row.invoice_id, row.credit_id, row.returned_reference)
    pair(row.id, records.payments.get(row.payment_id), row.amount_cents, row, done, date)
  }
  for (const row of records.processorRefunds) {
    if (lost.has(row.refund_ref)) continue
    let credit = inProcessor.get(row.refund_ref), name = row.refund_ref as string
    // A later refund of the same money takes the failed one's place, id and credit note. The books never hold two.
    const place = credit ? -1 : failed.findIndex(old => old.invoice_id === row.invoice_id && old.amount_cents === row.amount && row.at >= old.completed_at)
    if (place >= 0) { [credit] = failed.splice(place, 1); name = nameOf(credit!) }
    const done = refund(`refund:${name}`, row.payment_id, row.amount, day(row.at), 'Refunded in the payment processor', credit?.invoice_id ?? row.invoice_id, credit?.credit_id)
    // A person opened its bill again instead of crediting it. From that day the bill is owed on both sides.
    const reopened = !credit && row.reopened_at ? day(row.reopened_at) : null, payment = records.payments.get(row.payment_id)
    if (!reopened) pair(name, payment, row.amount, credit, done, day(row.at))
    else if (payment && done && reopened > to) add(payment as never, `unpaired:${name}`, day(row.at), { kind: 'other', amount: -row.amount,
      reason: `A person opened the invoice of this refund again on ${reopened}, so before that day Nectar shows it as paid.`, next: `Nothing is left to do: issue no credit and post nothing by hand. A check up to ${reopened} or later has both.` })
  }
  for (const row of failed) {
    const payment = records.payments.get(row.payment_id), date = creditDate.get(row.credit_id)
    if (payment && date) add(payment as never, `unpaired:${nameOf(row)}`, date, { kind: 'other', number: row.refund_ref, amount: row.amount_cents,
      reason: 'The payment processor failed this refund, so no money went back and it is not sent. Its credit note stays. If the books already hold this refund, reverse it there.' })
  }
  for (const row of records.prepaidRefunds) {
    const done = refund(`refund:${row.id}`, row.payment_id, row.amount_cents, row.refunded_on, row.reason)
    pair(row.id, records.payments.get(row.payment_id), row.amount_cents, row, done, row.refunded_on)
  }
  for (const row of records.reversals) refund(`reversal:${row.id}`, row.payment_id, row.amount_cents, day(row.occurred_at), 'The payment was returned or reversed', row.invoice_id)
  for (const row of records.balance) {
    if (row.kind === 'return') refund(`return:${row.id}`, row.payment_id, row.amount_cents, day(row.created_at), sentBack(row, day(row.created_at)), undefined, undefined, row.reference)
    else add({ customer_id: row.customer_id, currency: records.customers.get(row.customer_id)!.currency }, `goodwill:${row.id}`, day(row.created_at),
      { kind: 'other', amount: -row.amount_cents, reason: `Goodwill credit given in Nectar, which is not a sale or a receipt: ${row.reason || 'no reason recorded'}` })
  }
  // An entry in another currency stays what the books were told it is worth.
  for (const send of records.sends) if (send.inBooks.size) for (const entry of entries) {
    const books = send.inBooks.get(entry.id)
    if (books) entry.books = books
  }
  return { entries: inOrder(entries, refundsFirst), held, arrived, stripe, refundsFirst, sends: records.sends }
}

/** The day a refund counts on: with its credit note where a closed month moved both, else the day the money went. */
const countsOn = (row: Row, day: (at: number) => string): string => row.counts_on ?? row.returned_on ?? day(row.completed_at)
/** The reason, with the day the money left when the entry counts on another one. */
const sentBack = (row: Row, date: string): string => row.returned_on && row.returned_on !== date ? `${(row.reason || 'Not recorded').slice(0, 460)} (sent back on ${row.returned_on})` : row.reason

/** When Nectar heard of money going back out of each invoice, which opens it again, and the day it went. */
function moneyBack(records: SalesRecords, day: (at: number) => string) {
  const back = new Map<string, { at: number; date: string }[]>()
  const add = (invoice: string | null, at: number, date = day(at)) => { if (invoice) back.set(invoice, [...back.get(invoice) ?? [], { at, date }]) }
  for (const row of records.refunds) if (!row.failed) add(row.invoice_id, row.recorded_at, countsOn(row, day))
  for (const row of records.processorRefunds) add(row.invoice_id, row.at)
  for (const row of records.reversals) add(row.invoice_id, row.occurred_at)
  return back
}
