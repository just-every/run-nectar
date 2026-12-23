// Card money lies with Stripe until its payout reaches the bank. Once Pantry has
// recorded a Stripe payout it keeps an account for that money, so a Stripe
// payment and its refund are booked there, and the bank account in the books
// reads what the bank itself shows.
import type { BookAccount } from './sales-client'
import type { SalesEntry } from './sales-shape'

/** Nectar's own reading of Stripe, or the ID of a payment or refund that a person copied from Stripe. */
const STRIPE_REFERENCE = /^(stripe:|(pi|ch|py|re|pyr)_)/

export const movedInStripe = (reference: string) => STRIPE_REFERENCE.test(reference)

/** The one account Pantry keeps for Stripe's payouts, or undefined while it has none. */
export function stripeClearing(accounts: BookAccount[]): string | undefined {
  const found = accounts.filter(account => account.clearing && /^stripe\b/i.test(account.name))
  return found.length === 1 ? found[0].id : undefined
}

const movesMoney = ({ kind }: SalesEntry) => kind === 'payment' || kind === 'refund'

/** Groups of at most `limit` entries, in their order. The money in one group belongs to one account. */
export function byAccount(entries: SalesEntry[], stripe: Set<string>, limit: number) {
  const groups: { entries: SalesEntry[]; inStripe?: boolean }[] = []
  for (const entry of entries) {
    const inStripe = movesMoney(entry) ? stripe.has(entry.id) : undefined, last = groups.at(-1)
    if (last && last.entries.length < limit && (inStripe === undefined || last.inStripe === undefined || last.inStripe === inStripe)) {
      last.entries.push(entry)
      last.inStripe ??= inStripe
    } else groups.push({ entries: [entry], inStripe })
  }
  return groups
}
