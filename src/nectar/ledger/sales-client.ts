// The three sales-ledger calls to Pantry. Its own record of `source` and entry
// id decides what is in the books, so repeating any call is harmless.
import type { Bindings } from '../../auth.server'
import { insist } from '../core'
import type { TaxCode } from './books-tax-code'
import { pantryClient, pantryRecord } from './pantry'
import { pantryMapping } from './pantry-mapping'
import { SHAPE, SOURCE, type SalesEntry } from './sales-shape'

export const RECORD_LIMIT = 20
export const CHECK_LIMIT = 5000

/** `clearing` marks an account for money a card processor still holds. */
export interface BookAccount { id: string; code: string | null; name: string; clearing?: boolean }
export interface Books {
  currency: string; booksStart: string; closedMonths: string[]
  incomeAccounts: BookAccount[]; bankAccounts: BookAccount[]; badDebtAccounts: BookAccount[]
  /** Null when this Pantry takes nothing in another currency. */
  exchangeAccounts: BookAccount[] | null
  taxCodes: TaxCode[]
}
export interface EntryResult { id: string; status: string; recordedOn?: string; code?: string; message?: string; next?: string }
export interface Accounts { income?: string; bank?: string; badDebts?: string; salesTax?: string; exchange?: string }
export interface Owed { customersOwe: number; customersOweBefore: number }

const text = (value: unknown) => {
  insist(typeof value === 'string' && value, 'pantry_invalid_response', 502)
  return value
}
const optional = (value: unknown) => typeof value === 'string' ? value : undefined
function rows<T>(value: unknown, read: (row: Record<string, unknown>) => T): T[] {
  insist(Array.isArray(value), 'pantry_invalid_response', 502)
  return value.map(row => read(pantryRecord(row)))
}

/** Pantry keeps 80 characters of a reference and refuses a longer one. A bank line's words end with the mark that tells it apart. */
const wire = (entry: SalesEntry): SalesEntry => entry.kind === 'payment' && entry.reference.length > 80
  ? { ...entry, reference: entry.reference.slice(0, 69) + entry.reference.slice(-11) } : entry

export async function salesClient(env: Bindings) {
  const client = pantryClient(env)
  // Saved accounts belong to one set of books. A changed connection is confirmed by a person first.
  const mapping = await pantryMapping(env)
  insist(!mapping || mapping.origin === client.origin, 'pantry_origin_changed', 409)
  insist(!mapping || mapping.connectionHash === await client.credentialHash(), 'pantry_mapping_required', 409)

  const call = async (path: string, body?: object) => pantryRecord(await client.call(path,
    body && { body: JSON.stringify({ shape: SHAPE, source: SOURCE, ...body }) }, { timeout: 30_000, explain: true }))
  const results = (answer: Record<string, unknown>, entries: SalesEntry[]) => {
    const list = rows(answer.results, (row): EntryResult => ({ id: text(row.id), status: text(row.status),
      recordedOn: optional(row.recordedOn), code: optional(row.code), message: optional(row.message), next: optional(row.next) }))
    insist(list.length === entries.length && list.every((row, index) => row.id === entries[index].id), 'pantry_invalid_response', 502)
    return list
  }

  return {
    mapping,
    async books(): Promise<Books> {
      const answer = await call('sales-ledger')
      const accounts = (value: unknown) => rows(value, row => ({ id: text(row.id), code: optional(row.code) ?? null, name: text(row.name), clearing: row.clearing === true }))
      return { currency: text(answer.currency), booksStart: text(answer.booksStart),
        closedMonths: Array.isArray(answer.closedMonths) ? answer.closedMonths.map(String) : [],
        incomeAccounts: accounts(answer.incomeAccounts), bankAccounts: accounts(answer.bankAccounts), badDebtAccounts: accounts(answer.badDebtAccounts),
        exchangeAccounts: Array.isArray(answer.exchangeAccounts) ? accounts(answer.exchangeAccounts) : null,
        taxCodes: rows(answer.taxCodes, row => ({ id: text(row.id), name: text(row.name), country: text(row.country), rate: optional(row.rate) ?? null })) }
    },
    /** Pantry's own tools name a bank account by its account in the ledger; the sales ledger has another ID for it. */
    async bankOf(ledgerAccount: string) {
      const state = await call('state')
      return Array.isArray(state.bankAccounts) ? state.bankAccounts.map(pantryRecord).filter(row => row.account_id === ledgerAccount).map(row => optional(row.id)) : []
    },
    async record(entries: SalesEntry[], startedBy: 'agent' | 'person', accounts: Accounts, recordLateOn: string | null) {
      return results(await call('sales-ledger', { startedBy, accounts, recordLateOn, entries: entries.map(wire) }), entries)
    },
    async statuses(entries: SalesEntry[]) {
      const list: EntryResult[] = []
      for (let at = 0; at < entries.length; at += CHECK_LIMIT) {
        const part = entries.slice(at, at + CHECK_LIMIT)
        list.push(...results(await call('sales-ledger/check', { entries: part.map(wire) }), part))
      }
      return new Map(list.map(row => [row.id, row]))
    },
    check: (from: string, to: string, figures: Owed & { currencies?: (Owed & { currency: string })[] }, entries: SalesEntry[]) =>
      call('sales-ledger/check', { from, to, figures, entries: entries.map(wire) }),
  }
}
