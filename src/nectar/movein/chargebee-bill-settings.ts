// The days to pay and the order number Chargebee puts on a customer's bills, as that customer's own bill settings here.
import type { Business } from '../business'
import type { Row } from '../core'
import { invoiceSettings } from '../invoice-content'
import { text } from './chargebee-fields'

const CHOICES = [15, 30, 45, 60]
const days = (value: unknown) => Number.isInteger(value) && (value as number) >= 0 ? value as number : null
const each = (values: (string | number)[]) => values.join(' and ')

/** A subscription's own terms come before its customer's, as in Chargebee. `own` names this customer; `shared` is said once for all it holds for. */
export function chargebeeBillSettings(customer: Row, subscriptions: Row[], business: Business): { value: { invoiceSettings?: string }; own: string[]; shared: string[] } {
  const own: string[] = [], shared: string[] = [], running = subscriptions.filter(sub => sub.status !== 'cancelled' && !sub.deleted)
  const terms = [...new Set((running.length ? running : [{}] as Row[]).map(sub => days(sub.net_term_days) ?? days(customer.net_term_days)))].filter(value => value !== null).sort((a, b) => a - b)
  const orders = [...new Set(running.map(sub => text(sub.po_number)))], numbers = orders.filter(Boolean), usual = business.payment_terms_days
  let paymentTermsDays: number | null = null, poNumber = ''
  if (terms.length > 1) own.push(`has ${each(terms)} days to pay on different subscriptions. A customer has one setting here, so none is moved: choose it on the customer before the first bill`)
  else if (CHOICES.includes(terms[0])) {
    paymentTermsDays = terms[0]
    shared.push(`Chargebee gives ${terms[0]} days to pay. That comes along: bills here give this customer ${terms[0]} days too.`)
  } else if (terms.length && terms[0] !== usual) shared.push(`Chargebee gives ${terms[0]} days to pay, and bills here would give your usual ${usual}. A customer’s own terms here are 15, 30, 45 or 60 days. If most of your customers have ${terms[0]}, set Payment terms (days) to ${terms[0]} under Business and tax.`)
  if (numbers.length === 1 && orders.length === 1 && numbers[0].length <= 120) {
    poNumber = numbers[0]
    shared.push('The purchase order number of the subscription comes along, and each bill here prints it.')
  } else if (numbers.length) own.push(`has purchase order ${numbers.map(number => number.slice(0, 120)).join(' and ')} on ${numbers.length > 1 || orders.length > 1 ? 'only some of its subscriptions. A customer has one number here' : 'its subscription, longer than the 120 characters a bill here holds'}, so it is not moved: enter it in the customer’s invoice settings before the first bill`)
  return { value: paymentTermsDays || poNumber ? { invoiceSettings: JSON.stringify(invoiceSettings({ paymentTermsDays, poNumber })) } : {}, own, shared }
}
