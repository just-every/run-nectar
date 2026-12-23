// What a Chargebee capture holds that the move leaves behind, said for a person to act on.
import type { Row } from '../core'
import type { Preview } from './capture'
import { cents } from './chargebee-terms'

const amount = (value: number, currency: string) => `${currency} ${(value / 100).toFixed(2)}`

/** Money Chargebee holds for a customer, or has not billed yet, in each currency it holds it in. */
export function customerMoney(customer: Row, currency: string): string[] {
  const balances: Row[] = Array.isArray(customer.balances) && customer.balances.length ? customer.balances : [customer]
  return balances.flatMap(balance => {
    const held = String(balance.balance_currency_code ?? balance.currency_code ?? currency)
    const credit = [['promotional_credits', 'promotional credit'], ['refundable_credits', 'credit left from a credit note'], ['excess_payments', 'overpaid']]
      .flatMap(([field, name]) => cents(balance[field]) && balance[field] > 0 ? [`${amount(balance[field], held)} ${name}`] : [])
    return [
      ...(credit.length ? [`holds ${credit.join(' and ')} in Chargebee; it is not moved. Grant the same credit in Nectar with balance.prepare, for a person to approve, before the next bill, and clear it in Chargebee the same day`] : []),
      ...(cents(balance.unbilled_charges) && balance.unbilled_charges > 0 ? [`has ${amount(balance.unbilled_charges, held)} of charges Chargebee has not billed yet; they are not moved. Bill them in Chargebee, or add them here`] : []),
    ]
  })
}

/** What Chargebee will still do to a subscription, or prints on its bills, that has no place in the import. */
export function subscriptionNotes(sub: Row, dateOf: (value: unknown) => string | null): string[] {
  const contract = sub.contract_term
  return [
    ...(sub.has_scheduled_changes ? [`Chargebee changes it${sub.changes_scheduled_at ? ` on ${dateOf(sub.changes_scheduled_at)}` : ' later'}; the change is not moved. Read it in Chargebee and schedule the same change here before that bill`] : []),
    ...(contract?.contract_end ? [`is under a contract until ${dateOf(contract.contract_end)}${contract.action_at_term_end ? ` (then: ${contract.action_at_term_end})` : ''}; the contract itself is not moved`] : []),
    ...(typeof sub.po_number === 'string' && sub.po_number ? [`carries purchase order ${sub.po_number}, which is not moved. Enter it in the customer’s invoice settings before the next bill`] : []),
  ]
}

/** Things to do come first. Lists of fields that only the original file keeps are the same for many records, so each is said once. */
export function orderAttention(notes: Preview['attention'], kept: { file: string; location: string; reason: string }[]): Preview['attention'] {
  const groups = new Map<string, typeof kept>()
  for (const row of kept) groups.set(`${row.file}\n${row.reason}`, [...groups.get(`${row.file}\n${row.reason}`) ?? [], row])
  return [...notes, ...[...groups.values()].map(rows => ({ location: rows.length === 1 ? rows[0].location : `${rows[0].file}: ${rows.length} records`, reason: rows[0].reason }))]
}
