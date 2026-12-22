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
import { salesEntries } from './sales-entries'

const FIGURES = ['customersOwe', 'taxOnSales', 'sales', 'money'] as const
export interface Figure { tool: number; pantry: number; elsewhere: number; difference: number }
/** `currency` is the record's own, which for a record in another currency is not the books'. */
export interface Difference { problem: string; id: string | null; kind: string | null; date: string | null; number: string | null; customer: string | null; amount: number | null; currency: string; message: string }

const whole = (value: unknown) => {
  insist(Number.isSafeInteger(value), 'pantry_invalid_response', 502)
  return value as number
}
const text = (value: unknown) => typeof value === 'string' ? value : null
const amount = (value: unknown) => typeof value === 'number' ? value : null
const named = (value: unknown) => typeof value === 'string' ? value : text((value as { name?: unknown } | null)?.name)

export async function requirePeriod(env: Bindings, from: string, to: string) {
  insist(isDate(from) && isDate(to) && from <= to, 'books_period_invalid', 409)
  insist(to <= today((await requireBusiness(env)).timezone, clockInstant(env)), 'books_period_ahead', 409)
}

export async function checkBooks(env: Bindings, from: string, to: string) {
  await requirePeriod(env, from, to)
  const client = await salesClient(env)
  const { currency, booksStart } = await client.books()
  insist(to >= booksStart, 'books_period_before_books', 409, { booksStart })
  const entries = (await salesEntries(env, to)).entries.filter(entry => entry.date >= booksStart)
  insist(entries.length <= CHECK_LIMIT, 'books_check_too_large', 409, { entries: entries.length, limit: CHECK_LIMIT })
  const [owe, before] = await Promise.all([customersOwe(env, currency, to), customersOwe(env, currency, addDays(booksStart, -1))])
  const answer = await client.check(from, to, { customersOwe: owe, customersOweBefore: before }, entries)
  insist(typeof answer.agrees === 'boolean' && Array.isArray(answer.differences) && Array.isArray(answer.elsewhere), 'pantry_invalid_response', 502)
  const figures = pantryRecord(answer.figures)
  const own = new Map(entries.map(entry => [entry.id, entry.currency]))
  return {
    from, to, currency, booksStart, agrees: answer.agrees, entries: entries.length,
    figures: Object.fromEntries(FIGURES.map(name => {
      const row = pantryRecord(figures[name])
      return [name, { tool: whole(row.tool), pantry: whole(row.pantry), elsewhere: whole(row.elsewhere), difference: whole(row.difference) }]
    })) as Record<typeof FIGURES[number], Figure>,
    differences: answer.differences.map((value): Difference => {
      const row = pantryRecord(value)
      return { problem: text(row.problem) ?? 'unknown', id: text(row.id), kind: text(row.kind), date: text(row.date), number: text(row.number),
        customer: named(row.customer), amount: amount(row.amount), currency: own.get(text(row.id) ?? '') ?? currency, message: text(row.message) ?? '' }
    }),
    // Records made in Pantry itself or by another tool, as Pantry describes them.
    elsewhere: answer.elsewhere.map(pantryRecord), elsewhereCount: amount(answer.elsewhereCount) ?? answer.elsewhere.length,
  }
}
export type CheckAnswer = Awaited<ReturnType<typeof checkBooks>>
