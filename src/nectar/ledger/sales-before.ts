// What belongs to a time before the books start. The books hold what was open
// then in their opening balances, not record by record, and refuse any record of
// that time. So an entry that names one can never follow it: a person records it.
import { plainMoney } from '../decimal'
import { namedEntries, owedChange, type SalesEntry } from './sales-shape'

/** Why an entry is not sent, and what a person does in the books instead. */
export interface ByHand { message: string; next: string }

const nameOf = (entry: SalesEntry) => entry.kind === 'payment' ? `payment ${entry.reference}`
  : 'number' in entry && entry.number ? entry.number : `the ${entry.kind.replace('_', ' ')} of ${entry.date}`

/** The entries the books can never take: each one dated before their start, and each one that names such an entry.
 * `entries` has every entry after the ones it names. `inBooks` is true for what Pantry holds all the same. */
export function beforeBooks(entries: SalesEntry[], booksStart: string, inBooks: (entry: SalesEntry) => boolean) {
  const byId = new Map(entries.map(entry => [entry.id, entry])), out = new Map<string, ByHand>()
  for (const entry of entries) {
    if (entry.kind === 'other' || inBooks(entry)) continue
    const named = namedEntries(entry), causes = named.filter(id => out.has(id)).map(id => byId.get(id)!)
    if (!causes.length && entry.date >= booksStart) continue
    const money = (minor: number) => `${entry.currency} ${plainMoney(minor)}`, customer = entry.customer.name
    const applied = 'applied' in entry ? entry.applied : [], total = entry.kind === 'application' ? applied.reduce((sum, row) => sum + row.amount, 0) : Math.abs(owedChange(entry))
    const split = applied.map(row => `${money(row.amount)} for ${nameOf(byId.get(row.invoice)!)}`).join(', ')
    out.set(entry.id, {
      message: causes.map(cause => cause.date < booksStart ? `${nameOf(cause)} is from before the books start on ${booksStart}, so Pantry has it only inside its opening balances.`
        : `It belongs to ${nameOf(cause)}, which a person records in Pantry by hand.`).join(' '),
      next: entry.kind === 'payment'
        ? `Ask the person who keeps the books to record this receipt in Pantry once: ${money(total)} into the bank on ${entry.date}, against the opening receivable of ${customer} (${split}). It is money received, not a new sale. Then leave the payment on its invoice in Nectar.`
        : `Ask the person who keeps the books to record it in Pantry once, against the opening balance of ${customer}: ${entry.kind.replace('_', ' ')} of ${money(total)} on ${entry.date}${split ? ` (${split})` : ''}.`,
    })
  }
  return out
}
