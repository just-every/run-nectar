// Send what Pantry does not hold yet. Pantry is the only record of what was
// sent, so a lost answer or a repeated call is harmless.
import type { Bindings } from '../../auth.server'
import { requireBusiness } from '../business'
import { clockInstant } from '../clock'
import { insist, NectarError, newId } from '../core'
import { isDate, today } from '../dates'
import { byAccount, stripeClearing } from './books-clearing'
import { lastMove, paymentsIn, paymentsNotSent, paymentsRefused, requireUnmoved } from './books-sent'
import { salesTaxCode } from './books-tax-code'
import { RECORD_LIMIT, salesClient, type Accounts, type BookAccount, type Books, type EntryResult } from './sales-client'
import { salesEntries } from './sales-entries'
import { entryMoney, namedEntries, type SalesEntry, type SalesKind } from './sales-shape'

export const SEND_LIMIT = 200

export interface SendChoices { incomeAccountId?: string; bankAccountId?: string; badDebtAccountId?: string; salesTaxCodeId?: string; recordLateOn?: string; after?: string }
export interface SendPlan {
  at: number
  /** The last payment move before the entries were read. */
  moveMark: number
  books: Books; recordLateOn: string | null
  /** This call's entries, in the order the books need them, and the same in the groups that leave together. */
  batch: SalesEntry[]; groups: { entries: SalesEntry[]; accounts: Accounts }[]
  more: boolean; after: string | null
  alreadyInBooks: number; attention: EntryNote[]; other: OtherNote[]
}
export interface EntryNote { id: string; kind: SalesKind; number: string | null; customer: string; date: string; status: string; code: string; message: string; next: string }
export interface OtherNote { id: string; number: string | null; customer: string; date: string; amount: number; currency: string; reason: string }

const numberOf = (entry: SalesEntry) => 'number' in entry && entry.number ? entry.number : entry.kind === 'payment' ? entry.reference : null
const note = (entry: SalesEntry, status: string, code: string, message: string, next: string): EntryNote =>
  ({ id: entry.id, kind: entry.kind, number: numberOf(entry), customer: entry.customer.name, date: entry.date, status, code, message, next })
const other = (entry: SalesEntry, amount: number, reason: string): OtherNote =>
  ({ id: entry.id, number: numberOf(entry), customer: entry.customer.name, date: entry.date, amount, currency: entry.currency, reason })

function chosen(kind: 'income' | 'bank' | 'badDebts', needed: boolean, accounts: BookAccount[], argument?: string, saved?: string): string | undefined {
  const argumentName = { income: 'incomeAccountId', bank: 'bankAccountId', badDebts: 'badDebtAccountId' }[kind]
  const choices = accounts.map(({ id, code, name }) => ({ id, name: code ? `${code} ${name}` : name }))
  insist(!argument || accounts.some(account => account.id === argument), 'books_account_unknown', 409, { argument: argumentName, choices })
  const id = argument ?? (accounts.some(account => account.id === saved) ? saved : undefined)
  // Like Pantry, never count a card processor's account as a second bank.
  insist(id || !needed || accounts.filter(account => !account.clearing).length < 2, 'books_choose_account', 409, { argument: argumentName, choices })
  return id
}

/** Reads only: what Pantry is missing, and what this call would send. */
export async function planSend(env: Bindings, choices: SendChoices): Promise<SendPlan> {
  insist(!choices.recordLateOn || isDate(choices.recordLateOn), 'invalid_record_late_on')
  const client = await salesClient(env)
  const books = await client.books()
  const at = clockInstant(env), moveMark = await lastMove(env)
  const { entries, held, stripe } = await salesEntries(env, today((await requireBusiness(env)).timezone, at), at)

  // From the day the books start, with the older records those entries refer to.
  const byId = new Map(entries.map(entry => [entry.id, entry])), wanted = new Set<string>()
  const want = (entry: SalesEntry | undefined) => {
    if (!entry || wanted.has(entry.id)) return
    wanted.add(entry.id)
    namedEntries(entry).forEach(id => want(byId.get(id)))
  }
  entries.filter(entry => entry.date >= books.booksStart).forEach(want)
  const inScope = entries.filter(entry => wanted.has(entry.id))
  const compared = inScope.filter(entry => entry.kind !== 'other' && entry.currency === books.currency)
  const statuses = await client.statuses(compared)

  const attention: EntryNote[] = [], missing: SalesEntry[] = [], others = inScope.flatMap(entry => entry.kind === 'other' ? [other(entry, entry.amount, entry.reason)] : [])
  let alreadyInBooks = 0
  for (const entry of inScope) {
    if (entry.kind === 'other') continue
    if (entry.currency !== books.currency) {
      attention.push(note(entry, 'refused', 'other_currency', `This is in ${entry.currency}. The books keep ${books.currency} and Pantry never converts.`, 'Keep it in Nectar and tell the owner.'))
      continue
    }
    const status = statuses.get(entry.id)!.status
    if (status === 'missing') {
      if (held.has(entry.id)) others.push(other(entry, 0, 'This customer was erased in Nectar before the entry was sent. It is not sent now.'))
      else missing.push(entry)
    } else if (status === 'changed') attention.push(note(entry, status, 'changed', 'Pantry holds this entry with different figures. Its record stays as it was.', 'Compare the two, then correct it in Nectar with a credit or a new entry.'))
    else if (status === 'reversed') attention.push(note(entry, status, 'reversed', 'Someone reversed this entry in Pantry.', 'Ask the person who keeps the books why, then correct the side that is wrong.'))
    else if (status === 'waiting') attention.push(note(entry, status, 'waiting', 'This bad debt waits as a draft in Pantry.', 'Ask the owner to approve it in Pantry.'))
    else alreadyInBooks += 1
  }
  // `after` moves past entries an earlier call tried and Pantry refused.
  const passed = new Set(choices.after ? inScope.slice(0, inScope.findIndex(entry => entry.id === choices.after) + 1).map(entry => entry.id) : [])
  const left = missing.filter(entry => !passed.has(entry.id))
  const batch = left.slice(0, SEND_LIMIT), more = left.length > batch.length
  const has = (...kinds: SalesKind[]) => batch.some(entry => kinds.includes(entry.kind))
  // An account named in the call takes all the money of that call.
  const clearing = choices.bankAccountId ? undefined : stripeClearing(books.bankAccounts)
  const banked = batch.some(entry => ['payment', 'refund'].includes(entry.kind) && !(clearing && stripe.has(entry.id)))
  const accounts: Accounts = {
    income: chosen('income', has('invoice', 'credit'), books.incomeAccounts, choices.incomeAccountId, client.mapping?.incomeAccountId),
    bank: chosen('bank', banked, books.bankAccounts, choices.bankAccountId, client.mapping?.bankAccountId),
    badDebts: chosen('badDebts', has('bad_debt', 'recovery'), books.badDebtAccounts, choices.badDebtAccountId),
    salesTax: salesTaxCode(batch, books.taxCodes, choices.salesTaxCodeId, client.mapping?.taxCodeId),
  }
  const groups = byAccount(batch, clearing ? stripe : new Set(), RECORD_LIMIT)
    .map(group => ({ entries: group.entries, accounts: group.inStripe ? { ...accounts, bank: clearing } : accounts }))
  return { at, moveMark, books, groups, recordLateOn: choices.recordLateOn ?? null, batch, more, after: more ? batch.at(-1)!.id : null, alreadyInBooks, attention, other: others }
}

export const planMoney = (plan: SendPlan) => plan.batch.reduce((sum, entry) => sum + entryMoney(entry), 0)
export function kindCounts(entries: SalesEntry[]) {
  const counts: Partial<Record<SalesKind, number>> = {}
  for (const entry of entries) counts[entry.kind] = (counts[entry.kind] ?? 0) + 1
  return counts
}

/** `authorize` runs before each group of entries leaves, and records it in the history. */
export async function sendBooks(env: Bindings, startedBy: 'agent' | 'person', plan: SendPlan, authorize: (detail: { at: number; entries: number; send: string; payments: string[] }) => Promise<void>) {
  const client = await salesClient(env)
  const recorded: SalesEntry[] = [], late: { id: string; number: string | null; date: string; recordedOn: string }[] = []
  const attention = [...plan.attention]
  let already = 0, stopped: string | null = null
  for (const [index, { entries: group, accounts }] of plan.groups.entries()) {
    const send = newId()
    let results: EntryResult[]
    try {
      const payments = paymentsIn(group)
      await authorize({ at: plan.at, entries: group.length, send, payments })
      try {
        await requireUnmoved(env, payments, plan.moveMark)
        results = await client.record(group, startedBy, accounts, plan.recordLateOn)
      } catch (error) {
        // A move seen here, or a request Pantry turned away whole, left nothing in the books.
        // A lost or failed answer may have, so those payments stay marked.
        if (error instanceof NectarError && (error.code === 'books_payment_moved' || /^pantry_http_4(?!08)\d\d$/.test(error.code))) await paymentsNotSent(env, send, payments)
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
    await paymentsNotSent(env, send, paymentsRefused(group, results))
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
