// What a Chargebee capture holds that the move leaves behind, said for a person to act on.
import type { Row } from '../core'
import type { Preview } from './capture'
import type { chargebeeBillingContacts } from './billing-contacts'
import { object } from './chargebee-fields'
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

/** The company's own words on a record: custom fields and metadata, such as an agreed uplift or a request not to be mailed. */
export function ownFields(row: Row): string[] {
  return [...Object.entries(row).filter(([name]) => name.startsWith('cf_')), ...Object.entries(object(row.meta_data) ? row.meta_data : {})]
    .filter(([, value]) => value !== null && value !== '').map(([name, value]) => `Your own Chargebee field ${name.slice(0, 60)} says “${(typeof value === 'string' ? value : JSON.stringify(value)).slice(0, 200)}”. It is not moved: act on it if it changes a price, a bill or who may be mailed.`)
}

/** Who else gets a customer's bills. They come along, and the owner reads whom Nectar will write to. */
export const billingContactNotes = ({ contacts, unusable }: ReturnType<typeof chargebeeBillingContacts>): string[] => [
  ...(contacts.length ? [`sends its bills to ${contacts.map(contact => contact.email).join(', ')} as well. ${contacts.length === 1 ? 'That contact comes' : 'Those contacts come'} along and will get a copy of each bill here`] : []),
  ...(unusable ? [`has ${unusable === 1 ? 'a billing contact' : `${unusable} billing contacts`} without a usable email address; not moved`] : []),
]

/** Days to pay, on a customer or on one subscription, said once for every record that has the same. */
export const paymentTerms = (record: Row): string[] => Number.isInteger(record.net_term_days) && record.net_term_days > 0
  ? [`Chargebee gives ${record.net_term_days} days to pay. That is not moved: bills here use your company’s terms, or the customer’s own invoice settings.`] : []

/** What Chargebee will still do to a subscription, or prints on its bills, that has no place in the import. */
export function subscriptionNotes(sub: Row, dateOf: (value: unknown) => string | null): string[] {
  const contract = sub.contract_term
  return [
    ...(sub.has_scheduled_changes ? [`Chargebee changes it${sub.changes_scheduled_at ? ` on ${dateOf(sub.changes_scheduled_at)}` : ' later'}; the change is not moved. Read it in Chargebee and schedule the same change here before that bill`] : []),
    ...(contract?.contract_end ? [`is under a contract until ${dateOf(contract.contract_end)}${contract.action_at_term_end ? ` (then: ${contract.action_at_term_end})` : ''}; the contract itself is not moved`] : []),
    ...(typeof sub.po_number === 'string' && sub.po_number ? [`carries purchase order ${sub.po_number}, which is not moved. Enter it in the customer’s invoice settings before the next bill`] : []),
  ]
}

/** Things to do come first. What is the same for many records, such as the list of fields that only the original file keeps, is said once. */
export function orderAttention(notes: Preview['attention'], kept: { file: string; location: string; reason: string }[]): Preview['attention'] {
  const groups = new Map<string, typeof kept>()
  for (const row of kept) groups.set(`${row.file}\n${row.reason}`, [...groups.get(`${row.file}\n${row.reason}`) ?? [], row])
  return [...notes, ...[...groups.values()].map(rows => ({ location: rows.length === 1 ? rows[0].location : `${rows[0].file}: ${rows.length} records`, reason: rows[0].reason }))]
}
