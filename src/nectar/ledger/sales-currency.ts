// What a bill in another currency, and the money that paid it, are worth in the
// books. The rate is one somebody recorded or published, and the money is what
// the bank took. Without them the entry stays out and says what is missing.
import type { Bindings } from '../../auth.server'
import { all, insist } from '../core'
import { micros, plainMoney, roundHalfAway, SCALE } from '../decimal'
import type { Books } from './sales-client'
import type { SalesBook } from './sales-entries'
import { owedChange, type InBooks, type SalesEntry } from './sales-shape'

/** One answer to a `rate_needed` or an `amount_needed`. */
export interface GivenInBooks { entry: string; rate?: string; source?: string; amount?: number }
/** Why an entry in another currency cannot be sent, and what to do. */
export interface Gap { code: 'rate_needed' | 'amount_needed' | 'waits_for' | 'not_supported' | 'other_currency'; message: string; next: string }
/** What an agent can still settle. The rest has no place in these books. */
export const canSettle = (gap: Gap) => gap.code !== 'not_supported' && gap.code !== 'other_currency'

const RATE = 100_000_000n, RATE_TEXT = /^\d{1,4}(\.\d{1,8})?$/
const rateUnits = (text: string) => { const [whole, part = ''] = text.split('.'); return BigInt(whole) * RATE + BigInt(part.padEnd(8, '0')) }
const rateText = (units: bigint) => `${units / RATE}.${(units % RATE).toString().padStart(8, '0')}`.replace(/\.?0+$/, '')
const worth = (minor: number, rate: string) => Number(roundHalfAway(BigInt(minor) * rateUnits(rate), RATE))
const isMoney = (entry: SalesEntry) => entry.kind === 'payment' || entry.kind === 'refund'

/** Check what a caller gave against the entries it names. */
export function givenInBooks(entries: SalesEntry[], currency: string, given: GivenInBooks[]) {
  const byId = new Map(entries.map(entry => [entry.id, entry])), read = new Map<string, InBooks>()
  for (const { entry: id, rate, source, amount } of given) {
    const entry = byId.get(id), abroad = entry && entry.currency !== currency
    insist(abroad && (entry.kind === 'invoice' || isMoney(entry)) && !read.has(id), 'books_worth_unknown', 409, { entry: id })
    if (entry.kind === 'invoice') insist(rate !== undefined && RATE_TEXT.test(rate) && rateUnits(rate) > 0n && source?.trim() && amount === undefined, 'books_worth_invalid', 409, { entry: id, needs: `rate, as ${currency} for one ${entry.currency}, and source` })
    else insist(amount !== undefined && rate === undefined && source === undefined, 'books_worth_invalid', 409, { entry: id, needs: `amount, in the smallest unit of ${currency}` })
    read.set(id, entry.kind === 'invoice' ? { rate: rate!, source: source!.trim() } : { amount: amount! })
  }
  return read
}

/** The company's own recorded rates, in Nectar as USD for one unit of each currency on one day. */
async function recordedRates(env: Bindings, entries: SalesEntry[], currency: string) {
  const days = [...new Set(entries.filter(entry => entry.kind === 'invoice' && !entry.books).map(entry => entry.date))]
  const rows = days.length ? await all<{ currency: string; rate_date: string; usd_per_unit: string; source: string }>(env,
    'SELECT currency,rate_date,usd_per_unit,source FROM nc_currency_rates WHERE rate_date IN (SELECT value FROM json_each(?))', JSON.stringify(days)) : []
  return (entry: SalesEntry): InBooks | undefined => {
    const usd = (code: string) => code === 'USD' ? { units: SCALE, said: '' } : rows.filter(row => row.currency === code && row.rate_date === entry.date)
      .map(row => ({ units: micros(row.usd_per_unit), said: `${row.source}: 1 ${code} was ${row.usd_per_unit} USD on ${entry.date}` }))[0]
    const theirs = usd(entry.currency), ours = usd(currency)
    if (!theirs || !ours) return undefined
    const units = roundHalfAway(theirs.units * RATE, ours.units), rate = rateText(units)
    return units > 0n && RATE_TEXT.test(rate) ? { rate, source: [theirs.said, ours.said].filter(Boolean).join('; ').slice(0, 300) } : undefined
  }
}

/**
 * Give each entry in another currency what it is worth in the books, and name each one that cannot go there.
 * `given` wins over an earlier send, so it holds only entries the books do not have.
 */
export async function bringIntoBooks(env: Bindings, { entries, arrived, refundsFirst }: SalesBook, books: Books, given = new Map<string, InBooks>()) {
  const abroad = entries.filter(entry => entry.kind !== 'other' && entry.currency !== books.currency), gaps = new Map<string, Gap>()
  const byId = new Map(entries.map(entry => [entry.id, entry])), rates = await recordedRates(env, abroad, books.currency)
  const number = (id: string) => { const entry = byId.get(id); return entry?.kind === 'payment' ? `payment ${entry.reference}` : entry?.kind === 'refund' ? `the refund of ${entry.date}` : entry && 'number' in entry && entry.number ? entry.number : id }
  const gap = (entry: SalesEntry): Gap | null => {
    if (!books.exchangeAccounts) return { code: 'other_currency', message: `This is in ${entry.currency}. The books keep ${books.currency}, and this Pantry records nothing in another currency.`, next: 'Tell the owner. A newer Pantry takes it: once Pantry is updated, send again.' }
    if (entry.kind === 'application' || entry.kind === 'recovery' || entry.kind === 'payment' && entry.applied.reduce((sum, row) => sum + row.amount, 0) !== entry.amount) return {
      code: 'not_supported', message: `This is in ${entry.currency}. Pantry takes a payment in another currency only when all of it settles invoices dated by the day it came, and takes no credit applied later and no recovery.`,
      next: 'If part of the money is still on account, put it against its invoice in Nectar and send again. Otherwise tell the owner: the accountant posts it in Pantry by hand.' }
    if (entry.kind === 'invoice' && !entry.books) return { code: 'rate_needed', message: `This is in ${entry.currency}. The books keep ${books.currency}, and nobody has recorded a rate for ${entry.date}.`,
      next: `Find the rate published for that day, or ask the owner which one the company uses. Never estimate one. Then send again with inBooks: [{ "entry": "${entry.id}", "rate": "<${books.currency} for one ${entry.currency}>", "source": "<where it is published, and for which day>" }]. A rate the owner records for that day at /app/reports/currency is used by itself.` }
    // A credit note follows its refund, or it would stand beside a bill the books show as owed again. One that never goes holds nothing up.
    const refunds = (refundsFirst.get(entry.id) ?? []).filter(id => gaps.has(id) && canSettle(gaps.get(id)!))
    const waits = (entry.kind === 'payment' ? entry.applied.map(row => row.invoice) : entry.kind === 'refund' ? [entry.of] : 'invoice' in entry && entry.invoice ? [entry.invoice, ...refunds] : [])
      .find(id => gaps.has(id) || !byId.get(id)?.books)
    const cause = waits && gaps.get(waits)
    if (cause && !canSettle(cause)) return { ...cause, message: `It belongs to ${number(waits)}. ${cause.message}` }
    if (waits) return { code: 'waits_for', message: `It belongs to ${number(waits)}, which cannot go to the books yet.`, next: `Do what is said for ${number(waits)}. This then follows in the same send.` }
    if (isMoney(entry) && !entry.books) return { code: 'amount_needed', message: `This is in ${entry.currency}. Nectar does not know how much ${books.currency} ${entry.kind === 'payment' ? 'reached' : 'left'} the bank for it.`,
      next: `Read the amount on the company’s own bank statement. Then send again with inBooks: [{ "entry": "${entry.id}", "amount": <whole minor units of ${books.currency}> }].` }
    return null
  }
  for (const entry of abroad) {
    // What the books may already hold is always compared with them.
    if (entry.books && !given.has(entry.id)) continue
    const bank = arrived.get(entry.id)
    const value = given.get(entry.id) ?? (entry.kind === 'invoice' ? rates(entry) : bank?.currency === books.currency ? { amount: bank.amount } : undefined)
    if (value) entry.books = value
    const found = gap(entry)
    if (found) gaps.set(entry.id, found)
  }
  return gaps
}

/** The size of each entry in the currency of the books, for a policy limit. */
export function moneyInBooks(entries: SalesEntry[], currency: string) {
  const byId = new Map(entries.map(entry => [entry.id, entry]))
  return (entry: SalesEntry): number => {
    const own = Math.abs(owedChange(entry))
    if (entry.currency === currency) return own
    const books = entry.books ?? ('invoice' in entry && entry.invoice ? byId.get(entry.invoice)?.books : undefined)
    return !books ? own : 'amount' in books ? books.amount : worth(own, books.rate)
  }
}
/** What an entry was given, in words for a person who approves it. */
export const inBooksWords = (entry: SalesEntry, currency: string) => !entry.books ? null
  : `${entry.currency} ${plainMoney(Math.abs(owedChange(entry)))} ${'amount' in entry.books ? `as the ${currency} ${plainMoney(entry.books.amount)} the bank moved` : `at ${entry.books.rate} ${currency} (${entry.books.source})`}`
