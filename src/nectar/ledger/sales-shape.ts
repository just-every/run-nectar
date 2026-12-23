// The sales-ledger/1 entries Pantry reads (its docs/sales-ledger.md). Amounts are
// whole numbers in the currency's smallest unit. Ids are permanent.
export const SHAPE = 'sales-ledger/1'
export const SOURCE = 'nectar'

export interface SalesTax {
  amount: number; country: string; name: string
  treatment: 'standard' | 'reduced' | 'zero' | 'exempt' | 'reverse-charge'; rate: string
}
export interface SalesLine { description: string; net: number; tax: SalesTax | null; parts?: number }
export interface SalesCustomer { id: string; name: string; email?: string; contactId?: string }
export interface Applied { invoice: string; amount: number }

/** What an entry in another currency is worth in the books: the rate of the invoice's day with where it is
 * published, or the whole minor units the bank moved. The books never choose either. */
export type InBooks = { rate: string; source: string } | { amount: number }

interface Common { id: string; date: string; currency: string; customer: SalesCustomer; books?: InBooks }
export type SalesEntry = Common & (
  | { kind: 'invoice'; number: string; due: string; total: number; lines: SalesLine[] }
  | { kind: 'credit'; number: string; invoice: string; total: number; lines: SalesLine[]; reason: string }
  | { kind: 'payment'; amount: number; reference: string; applied: Applied[] }
  /** `matched` is given only to books nobody sends to, when Nectar matched the money after `date`. */
  | { kind: 'application'; of: string; applied: Applied[]; matched?: string }
  | { kind: 'refund'; of: string; amount: number; reason: string; invoice?: string }
  | { kind: 'bad_debt'; invoice: string; amount: number; reason: string }
  | { kind: 'recovery'; number: string; invoice: string; amount: number }
  /** `next` is given only when it settles by itself on a later day. No books take it. */
  | { kind: 'other'; amount: number; reason: string; number?: string; next?: string })
export type SalesKind = SalesEntry['kind']
/** An entry before its date, currency and customer are known to be common. */
export type SalesFact = SalesEntry extends infer E ? E extends SalesEntry ? Omit<E, keyof Common> : never : never

/** What one entry changes in what the customer owes. */
export function owedChange(entry: SalesEntry): number {
  if (entry.kind === 'invoice') return entry.total
  if (entry.kind === 'credit') return -entry.total
  if (entry.kind === 'payment' || entry.kind === 'bad_debt') return -entry.amount
  if (entry.kind === 'application') return 0
  return entry.amount
}

/** The entries this one names, which the books must hold first. */
export function namedEntries(entry: SalesEntry): string[] {
  if (entry.kind === 'payment') return entry.applied.map(row => row.invoice)
  if (entry.kind === 'application') return [entry.of, ...entry.applied.map(row => row.invoice)]
  if (entry.kind === 'refund') return entry.invoice ? [entry.of, entry.invoice] : [entry.of]
  return 'invoice' in entry ? [entry.invoice] : []
}

const DAY_ORDER: SalesKind[] = ['invoice', 'credit', 'payment', 'recovery', 'application', 'refund', 'bad_debt', 'other']

/** By date, then by kind on one day, with every entry after the ones it names.
 * `first` lists, for an entry, others that must go before it. */
export function inOrder(entries: SalesEntry[], first = new Map<string, string[]>()): SalesEntry[] {
  const sorted = entries.toSorted((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1
    : DAY_ORDER.indexOf(a.kind) - DAY_ORDER.indexOf(b.kind) || (a.id < b.id ? -1 : 1))
  const byId = new Map(entries.map(entry => [entry.id, entry]))
  const badDebts = new Map<string, SalesEntry[]>(), applications = new Map<string, SalesEntry[]>()
  for (const entry of sorted) if (entry.kind === 'application') applications.set(entry.of, [...applications.get(entry.of) ?? [], entry])
  for (const entry of sorted) if (entry.kind === 'bad_debt') badDebts.set(entry.invoice, [...badDebts.get(entry.invoice) ?? [], entry])
  const placed = new Set<string>(), result: SalesEntry[] = []
  const place = (entry: SalesEntry) => {
    if (placed.has(entry.id)) return
    placed.add(entry.id)
    for (const id of [...namedEntries(entry), ...first.get(entry.id) ?? []]) if (byId.has(id)) place(byId.get(id)!)
    // Money goes back out of an invoice only after it was put against it.
    if (entry.kind === 'refund') for (const applied of applications.get(entry.of) ?? []) if (applied.date <= entry.date) place(applied)
    // A recovery reopens part of a bad debt, so that bad debt goes first.
    if (entry.kind === 'recovery') for (const debt of badDebts.get(entry.invoice) ?? []) if (debt.date <= entry.date) place(debt)
    result.push(entry)
  }
  sorted.forEach(place)
  return result
}
