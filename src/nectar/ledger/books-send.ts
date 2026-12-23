// Send what Pantry does not hold yet. Pantry is the only record of what was
// sent, so a lost answer or a repeated call is harmless.
import type { Bindings } from '../../auth.server'
import { requireBusiness } from '../business'
import { clockInstant } from '../clock'
import { insist, NectarError, newId } from '../core'
import { isDate, today } from '../dates'
import { plainMoney } from '../decimal'
import { byAccount, stripeClearing } from './books-clearing'
import { lastMove, notSent, paymentsIn, paymentsRefused, requireUnmoved, type SendNote } from './books-sent'
import { salesTaxCode } from './books-tax-code'
import { RECORD_LIMIT, salesClient, type Accounts, type BookAccount, type Books, type EntryResult } from './sales-client'
import { beforeBooks } from './sales-before'
import { bringIntoBooks, givenInBooks, moneyInBooks, type GivenInBooks } from './sales-currency'
import { salesEntries } from './sales-entries'
import { namedEntries, owedChange, type SalesEntry, type SalesKind } from './sales-shape'

export const SEND_LIMIT = 200
const GROUP_LIMIT = 40

export interface SendChoices { incomeAccountId?: string; bankAccountId?: string; badDebtAccountId?: string; salesTaxCodeId?: string; exchangeAccountId?: string; inBooks?: GivenInBooks[]; recordLateOn?: string; after?: string }
export interface SendPlan {
  at: number
  /** The last payment move before the entries were read. */
  moveMark: number
  books: Books; recordLateOn: string | null
  /** This call's entries, in the order the books need them, and the same in the groups that leave together. */
  batch: SalesEntry[]; groups: { entries: SalesEntry[]; accounts: Accounts }[]
  /** Stripe payments and refunds in it that go to the bank account, because Pantry keeps none for Stripe yet. */
  stripeInBank: number
  /** The size of the batch in the currency of the books. */
  money: number
  more: boolean; after: string | null
  alreadyInBooks: number; attention: EntryNote[]; other: OtherNote[]
}
export interface EntryNote { id: string; kind: SalesKind; number: string | null; customer: string; date: string; amount: number; currency: string; status: string; code: string; message: string; next: string }
export interface OtherNote { id: string; number: string | null; customer: string; date: string; amount: number; currency: string; reason: string; next?: string }

const numberOf = (entry: SalesEntry) => 'number' in entry && entry.number ? entry.number : entry.kind === 'payment' ? entry.reference : null
const note = (entry: SalesEntry, status: string, code: string, message: string, next: string): EntryNote =>
  ({ id: entry.id, kind: entry.kind, number: numberOf(entry), customer: entry.customer.name, date: entry.date, amount: owedChange(entry), currency: entry.currency, status, code, message, next })
/** The bills left out because the books keep another currency, by number and amount, so nobody has to find them. */
export function leftAbroad({ attention, currency }: { attention: EntryNote[]; currency: string }) {
  const bills = attention.filter(row => row.kind === 'invoice' && row.currency !== currency && row.status === 'refused')
  if (!bills.length) return ''
  const [one, needs] = [bills.length === 1, new Set(bills.map(row => row.code))]
  const why = [needs.has('rate_needed') ? 'nobody has recorded a rate for the day of the bill' : '', needs.has('other_currency') ? 'this Pantry takes no other currency' : ''].filter(Boolean).join(', or ')
  return ` ${one ? 'One bill in another currency is' : `${bills.length} bills in another currency are`} not in the books${why ? `, because ${why}` : ''}: ${bills.slice(0, 20).map(row => `${row.number ?? row.id} (${row.customer}, ${row.currency} ${plainMoney(row.amount)})`).join(', ')}${bills.length > 20 ? ` and ${bills.length - 20} more in attention` : ''}. Until then the books show less owed and sold than Nectar.`
}
const other = (entry: SalesEntry, amount: number, reason: string): OtherNote =>
  ({ id: entry.id, number: numberOf(entry), customer: entry.customer.name, date: entry.date, amount, currency: entry.currency, reason })

const ARGUMENT = { income: 'incomeAccountId', bank: 'bankAccountId', badDebts: 'badDebtAccountId', exchange: 'exchangeAccountId' } as const
const NOT_SALES = /\b(interest|dividends?|exchange|currency|fx|gains?|loss(es)?|rebates?|grants?|donations?|other|sundry|misc\w*)\b/i, EXCHANGE = /\b(exchange|currency|fx)\b/i
/** The one account named for sales, when every other is named for interest, gains or other income. Nobody is asked then. */
function onlySales(accounts: BookAccount[]) {
  const [first, ...rest] = accounts.filter(account => !NOT_SALES.test(account.name))
  return first && !rest.length && /\b(sales?|revenue|turnover|fees|services)\b/i.test(first.name) ? first.id : undefined
}
/** The likely accounts first, with the reason, so that nobody books sales as interest. */
function offered(kind: keyof typeof ARGUMENT, accounts: BookAccount[]) {
  const last = kind === 'income' ? (account: BookAccount) => NOT_SALES.test(account.name) : kind === 'exchange' ? (account: BookAccount) => !EXCHANGE.test(account.name) : () => false
  const sorted = accounts.toSorted((a, b) => Number(last(a)) - Number(last(b))), mixed = last(sorted[0]) !== last(sorted.at(-1)!)
  const why = kind === 'income' ? 'Accounts for sales come first. Those named for interest, gains or other income come last, because an invoice is a sale.' : 'Accounts named for exchange differences come first.'
  return { argument: ARGUMENT[kind], choices: sorted.map(({ id, code, name }) => ({ id, name: code ? `${code} ${name}` : name })), ...(mixed ? { why } : {}) }
}
/** `argument` is an ID from choices, the account's code, or the ID that Pantry's own tools give a bank account. */
async function chosen(client: Pick<Awaited<ReturnType<typeof salesClient>>, 'bankOf'>, kind: keyof typeof ARGUMENT, needed: boolean, accounts: BookAccount[], argument?: string, saved?: string): Promise<string | undefined> {
  if (argument) {
    const named = accounts.filter(account => account.id === argument || account.code === argument).map(account => account.id)
    const found = named.length || kind !== 'bank' ? named : (await client.bankOf(argument)).filter(id => accounts.some(account => account.id === id))
    insist(found.length === 1, 'books_account_unknown', 409, accounts.length ? offered(kind, accounts) : { argument: ARGUMENT[kind], choices: [] })
    return found[0]
  }
  const id = accounts.some(account => account.id === saved) ? saved : kind === 'income' && needed && accounts.length > 1 ? onlySales(accounts) : undefined
  // Pantry books an exchange difference only on an account the owner named, also when there is one.
  // It never takes a processor's clearing account by default, so that is no second bank to ask about.
  insist(id || !needed || accounts.filter(account => !account.clearing).length < (kind === 'exchange' ? 1 : 2), 'books_choose_account', 409, accounts.length ? offered(kind, accounts) : undefined)
  return id
}

/** Reads only: what Pantry is missing, and what this call would send. */
export async function planSend(env: Bindings, choices: SendChoices): Promise<SendPlan> {
  insist(!choices.recordLateOn || isDate(choices.recordLateOn), 'invalid_record_late_on')
  const client = await salesClient(env)
  const books = await client.books()
  const at = clockInstant(env), moveMark = await lastMove(env)
  const book = await salesEntries(env, today((await requireBusiness(env)).timezone, at), { sending: at, booksStart: books.booksStart, closed: books.closedMonths })
  const { entries, held, stripe } = book

  // From the day the books start, with the older records those entries refer to.
  const byId = new Map(entries.map(entry => [entry.id, entry])), wanted = new Set<string>()
  const want = (entry: SalesEntry | undefined) => {
    if (!entry || wanted.has(entry.id)) return
    wanted.add(entry.id)
    namedEntries(entry).forEach(id => want(byId.get(id)))
  }
  entries.filter(entry => entry.date >= books.booksStart).forEach(want)
  const inScope = entries.filter(entry => wanted.has(entry.id))
  const statuses = await client.statuses(inScope.filter(entry => entry.kind !== 'other' && (books.exchangeAccounts || entry.currency === books.currency)))
  const statusOf = (entry: SalesEntry) => statuses.get(entry.id)?.status ?? 'missing'
  const byHand = beforeBooks(inScope, books.booksStart, entry => statusOf(entry) !== 'missing')
  // A rate or an amount given again for what the books already hold changes nothing.
  const given = givenInBooks(entries, books.currency, choices.inBooks ?? [])
  const gaps = await bringIntoBooks(env, book, books, new Map([...given].filter(([id]) => statusOf(byId.get(id)!) === 'missing')))

  const attention: EntryNote[] = [], missing: SalesEntry[] = [], others = inScope.flatMap(entry => entry.kind === 'other' ? [{ ...other(entry, entry.amount, entry.reason), ...(entry.next ? { next: entry.next } : {}) }] : [])
  let alreadyInBooks = 0
  for (const entry of inScope) {
    if (entry.kind === 'other') continue
    const status = statusOf(entry), gap = gaps.get(entry.id), hand = byHand.get(entry.id)
    if (status === 'missing') {
      // What is older than the books is in their opening balances already.
      if (hand && entry.date < books.booksStart) continue
      if (held.has(entry.id)) others.push(other(entry, 0, 'This customer was erased in Nectar before the entry was sent. It is not sent now.'))
      else if (hand) others.push({ ...other(entry, owedChange(entry), hand.message), next: hand.next })
      else if (gap) attention.push(note(entry, 'refused', gap.code, gap.message, gap.next))
      else missing.push(entry)
    } else if (status === 'changed') attention.push(note(entry, status, 'changed', 'Pantry holds this entry with different figures. Its record stays as it was.', 'Compare the two, then correct it in Nectar with a credit or a new entry.'))
    else if (status === 'reversed') attention.push(note(entry, status, 'reversed', 'Someone reversed this entry in Pantry.', 'Ask the person who keeps the books why, then correct the side that is wrong.'))
    else if (status === 'waiting') attention.push(note(entry, status, 'waiting', 'This bad debt waits as a draft in Pantry.', 'Ask the owner to approve it in Pantry.'))
    else alreadyInBooks += 1
  }
  // `after` moves past entries an earlier call tried and Pantry refused.
  const passed = new Set(choices.after ? inScope.slice(0, inScope.findIndex(entry => entry.id === choices.after) + 1).map(entry => entry.id) : [])
  const left = missing.filter(entry => !passed.has(entry.id))
  // An account named in the call takes all the money of that call.
  const clearing = choices.bankAccountId ? undefined : stripeClearing(books.bankAccounts)
  // Bank and Stripe money can alternate from line to line. A call stays short enough to finish.
  const leaving = byAccount(left.slice(0, SEND_LIMIT), clearing ? stripe : new Set(), RECORD_LIMIT).slice(0, GROUP_LIMIT)
  const batch = leaving.flatMap(group => group.entries), more = left.length > batch.length
  const has = (...kinds: SalesKind[]) => batch.some(entry => kinds.includes(entry.kind))
  const banked = batch.some(entry => ['payment', 'refund'].includes(entry.kind) && !(clearing && stripe.has(entry.id)))
  const accounts: Accounts = {
    income: await chosen(client, 'income', has('invoice', 'credit'), books.incomeAccounts, choices.incomeAccountId, client.mapping?.incomeAccountId),
    bank: await chosen(client, 'bank', banked, books.bankAccounts, choices.bankAccountId, client.mapping?.bankAccountId),
    badDebts: await chosen(client, 'badDebts', has('bad_debt', 'recovery'), books.badDebtAccounts, choices.badDebtAccountId),
    salesTax: salesTaxCode(batch, books.taxCodes, choices.salesTaxCodeId, client.mapping?.taxCodeId),
    exchange: await chosen(client, 'exchange', batch.some(movedAbroad), books.exchangeAccounts ?? [], choices.exchangeAccountId, book.sends.findLast(send => send.exchange)?.exchange ?? undefined),
  }
  const money = batch.map(moneyInBooks(entries, books.currency)).reduce((sum, value) => sum + value, 0)
  const groups = leaving.map(group => ({ entries: group.entries, accounts: group.inStripe ? { ...accounts, bank: clearing } : accounts }))
  const stripeInBank = clearing || choices.bankAccountId ? 0 : batch.filter(entry => stripe.has(entry.id)).length
  return { at, moveMark, books, recordLateOn: choices.recordLateOn ?? null, batch, groups, stripeInBank, money, more, after: more ? batch.at(-1)!.id : null, alreadyInBooks, attention, other: others }
}

/** Money in another currency, whose difference from the invoice's own rate is an exchange gain or loss. */
const movedAbroad = (entry: SalesEntry) => !!entry.books && 'amount' in entry.books
export function kindCounts(entries: SalesEntry[]) {
  const counts: Partial<Record<SalesKind, number>> = {}
  for (const entry of entries) counts[entry.kind] = (counts[entry.kind] ?? 0) + 1
  return counts
}

/** `authorize` runs before each group of entries leaves, and records it in the history. */
export async function sendBooks(env: Bindings, startedBy: 'agent' | 'person', plan: SendPlan, authorize: (detail: SendNote) => Promise<void>) {
  const client = await salesClient(env)
  const recorded: SalesEntry[] = [], late: { id: string; number: string | null; date: string; recordedOn: string }[] = []
  const attention = [...plan.attention]
  let already = 0, stopped: string | null = null
  for (const [index, { entries: group, accounts }] of plan.groups.entries()) {
    const send = newId()
    let results: EntryResult[]
    try {
      const payments = paymentsIn(group), abroad = group.flatMap(entry => entry.books ? [[entry.id, entry.books] as const] : [])
      await authorize({ at: plan.at, entries: group.length, send, payments, closed: plan.books.closedMonths,
        ...(abroad.length ? { inBooks: Object.fromEntries(abroad) } : {}), ...(accounts.exchange && group.some(movedAbroad) ? { exchange: accounts.exchange } : {}) })
      try {
        await requireUnmoved(env, payments, plan.moveMark)
        results = await client.record(group, startedBy, accounts, plan.recordLateOn)
      } catch (error) {
        // A move seen here, or a request Pantry turned away whole, left nothing in the books.
        // A lost or failed answer may have, so those payments stay marked.
        if (error instanceof NectarError && (error.code === 'books_payment_moved' || /^pantry_http_4(?!08)\d\d$/.test(error.code))) await notSent(env, send, payments, group)
        throw error
      }
    } catch (error) {
      // Say what was recorded before the stop. Nothing at all is an ordinary refusal.
      if (!index || !(error instanceof Error && 'code' in error)) throw error
      stopped = String(error.code)
      break
    }
    results.forEach((result, at) => {
      const entry = group[at]
      if (result.status === 'recorded') {
        recorded.push(entry)
        if (result.recordedOn && result.recordedOn !== entry.date) late.push({ id: entry.id, number: numberOf(entry), date: entry.date, recordedOn: result.recordedOn })
      } else if (result.status === 'already') already += 1
      else attention.push(note(entry, result.status, result.code ?? result.status, result.message ?? 'Pantry gave no reason.',
        result.next ?? (result.status === 'waiting' ? 'Ask the owner to approve it in Pantry.' : 'Read the message, correct the cause and send again.')))
    })
    // Money Pantry refused is not in the books.
    await notSent(env, send, paymentsRefused(group, results), group.filter((_, index) => results[index].status === 'refused'))
  }
  const count = (status: string) => attention.filter(row => row.status === status).length
  return {
    currency: plan.books.currency, booksStart: plan.books.booksStart,
    recorded: recorded.length, already: already + plan.alreadyInBooks, waiting: count('waiting'), refused: attention.length - count('waiting'),
    recordedKinds: kindCounts(recorded), attention, late, other: plan.other, stopped,
    more: plan.more || stopped !== null, after: stopped === null ? plan.after : null,
  }
}
export type SendAnswer = Awaited<ReturnType<typeof sendBooks>>
