// Compare a period in Nectar with Pantry. Nectar's own figure goes with the
// entries, so an entry nobody sent shows as a difference by name.
import type { Bindings } from '../../auth.server'
import { requireBusiness } from '../business'
import { clockInstant } from '../clock'
import { insist } from '../core'
import { addDays, isDate, today } from '../dates'
import { pantryRecord } from './pantry'
import { customersOwe } from './sales-balance'
import { CHECK_LIMIT, salesClient } from './sales-client'
import { bringIntoBooks, canSettle } from './sales-currency'
import { salesEntries } from './sales-entries'
import { owedChange, type SalesEntry } from './sales-shape'

const FIGURES = ['customersOwe', 'taxOnSales', 'sales', 'money'] as const
export interface Figure { tool: number; pantry: number; elsewhere: number; difference: number }
/** `currency` is the record's own, which for a record in another currency is not the books'. */
export interface Difference { problem: string; id: string | null; kind: string | null; date: string | null; number: string | null; customer: string | null; amount: number | null; currency: string; message: string }
/** A record that has no place in these books, with what to do instead. It is no difference. */
export interface Outside { id: string; kind: string; date: string; number: string | null; customer: string; amount: number; currency: string; message: string; next: string }

const whole = (value: unknown) => {
  insist(Number.isSafeInteger(value), 'pantry_invalid_response', 502)
  return value as number
}
const text = (value: unknown) => typeof value === 'string' ? value : null
const amount = (value: unknown) => typeof value === 'number' ? value : null
const named = (value: unknown) => typeof value === 'string' ? value : text((value as { name?: unknown } | null)?.name)

/** One currency: what is owed in it, and what the books hold for the same records in their own. */
function abroadFigures(value: unknown) {
  const row = pantryRecord(value), books = pantryRecord(row.inBooks)
  const compared = (side: unknown) => { const { tool, pantry, difference } = pantryRecord(side); return { tool: whole(tool), pantry: amount(pantry), difference: amount(difference) } }
  return { currency: text(row.currency) ?? '', customersOwe: compared(row.customersOwe),
    inBooks: { currency: text(books.currency) ?? '', billed: compared(books.billed), money: compared(books.money), customersOwe: whole(books.customersOwe), fees: whole(books.fees), exchangeGain: whole(books.exchangeGain) } }
}

export async function requirePeriod(env: Bindings, from: string, to: string) {
  insist(isDate(from) && isDate(to) && from <= to, 'books_period_invalid', 409)
  insist(to <= today((await requireBusiness(env)).timezone, clockInstant(env)), 'books_period_ahead', 409)
}

export async function checkBooks(env: Bindings, from: string, to: string) {
  await requirePeriod(env, from, to)
  const client = await salesClient(env)
  const books = await client.books(), { currency, booksStart } = books
  insist(to >= booksStart, 'books_period_before_books', 409, { booksStart })
  const book = await salesEntries(env, to, { booksStart, closed: books.closedMonths }), gaps = await bringIntoBooks(env, book, books)
  const since = book.entries.filter(entry => entry.date >= booksStart)
  // What Pantry cannot compare is named here. Only what somebody can still settle and send is a difference.
  const left = (entry: SalesEntry) => entry.currency !== currency && (entry.kind === 'other' || gaps.has(entry.id))
  const open: Difference[] = [], outsideBooks: Outside[] = []
  for (const entry of since.filter(left)) {
    const gap = gaps.get(entry.id), row = { id: entry.id, kind: entry.kind, date: entry.date, number: 'number' in entry && entry.number ? entry.number : entry.kind === 'payment' ? entry.reference : null, customer: entry.customer.name, amount: owedChange(entry), currency: entry.currency }
    if (gap && canSettle(gap)) open.push({ problem: gap.code, ...row, message: `${gap.message} ${gap.next}` })
    else outsideBooks.push({ ...row, message: gap?.message ?? (entry.kind === 'other' ? entry.reason : ''), next: gap?.next ?? 'Pantry has no record for this. The accountant posts it by hand if the books need it.' })
  }
  const entries = since.filter(entry => !left(entry))
  insist(entries.length <= CHECK_LIMIT, 'books_check_too_large', 409, { entries: entries.length, limit: CHECK_LIMIT })
  const owed = async (code: string) => {
    const [now, before] = await Promise.all([customersOwe(env, code, to), customersOwe(env, code, addDays(booksStart, -1))])
    return { customersOwe: now - since.filter(entry => entry.currency === code && left(entry)).reduce((sum, entry) => sum + owedChange(entry), 0), customersOweBefore: before }
  }
  const abroad = [...new Set(entries.map(entry => entry.currency))].filter(code => code !== currency).sort()
  const currencies = await Promise.all(abroad.map(async code => ({ currency: code, ...await owed(code) })))
  const answer = await client.check(from, to, { ...await owed(currency), ...(currencies.length ? { currencies } : {}) }, entries)
  insist(typeof answer.agrees === 'boolean' && Array.isArray(answer.differences) && Array.isArray(answer.elsewhere), 'pantry_invalid_response', 502)
  const figures = pantryRecord(answer.figures)
  const own = new Map(entries.map(entry => [entry.id, entry.currency]))
  return {
    from, to, currency, booksStart, agrees: answer.agrees && !open.length, entries: entries.length,
    figures: Object.fromEntries(FIGURES.map(name => {
      const row = pantryRecord(figures[name])
      return [name, { tool: whole(row.tool), pantry: whole(row.pantry), elsewhere: whole(row.elsewhere), difference: whole(row.difference) }]
    })) as Record<typeof FIGURES[number], Figure>,
    currencies: Array.isArray(answer.currencies) ? answer.currencies.map(abroadFigures) : [],
    differences: [...answer.differences.map((value): Difference => {
      const row = pantryRecord(value)
      return { problem: text(row.problem) ?? 'unknown', id: text(row.id), kind: text(row.kind), date: text(row.date), number: text(row.number),
        customer: named(row.customer), amount: amount(row.amount), currency: own.get(text(row.id) ?? '') ?? text(row.currency) ?? currency, message: text(row.message) ?? '' }
    }), ...open],
    outsideBooks,
    // Records made in Pantry itself or by another tool, as Pantry describes them.
    elsewhere: answer.elsewhere.map(pantryRecord), elsewhereCount: amount(answer.elsewhereCount) ?? answer.elsewhere.length,
  }
}
export type CheckAnswer = Awaited<ReturnType<typeof checkBooks>>
