import type { Row } from '../core'
import { formatDate } from '../dates'
import { cents, h, table, type Html } from './html'

/** The owner's setting is one for every customer, so a person who keeps a deposit changes it before the bill issues. */
const keepIt = (customer: string | null) => h`<p class="hint"><strong>To keep a deposit unused</strong>, do this before the bill issues. The owner opens ${customer ? h`<a href="/app/customers/${customer}#balance">Credit balance</a>` : 'Credit balance on the customer'}, chooses “Let a person apply each credit” and confirms it under Policy changes. That covers every customer. Then issue the bill and choose “Ask for this bill in full” on it. If the setting is turned on again, the next bill to issue uses the deposit.</p>`

/** On a bill not issued yet: what the owner's automatic policy will take off it, before anyone presses issue. */
export function automaticCreditSection(i: Row) {
  const credit = i.automaticCredit
  if (!credit) return ''
  const money = (amount: number) => cents(amount, i.currency)
  return h`<section class="card" aria-labelledby="automatic-credit"><h2 id="automatic-credit">Credit used when this bill issues</h2>
    <p>Your policy uses credit held for a customer as each bill issues. It takes <strong>${money(credit.usedCents)}</strong> off this bill and leaves <strong>${money(credit.leftDueCents)}</strong> to pay. A deposit meant for something else is used too. Nectar reads the credit again at issue.</p>
    ${table(['Held for this customer', 'Received', 'Unused$', 'Used on this bill$'], credit.sources.map((row: Row) => [
      h`${row.kind === 'goodwill' ? 'Goodwill' : 'Payment'}${row.reference ? h`<span class="sub">${row.reference}</span>` : ''}${row.keptApartFrom.length ? h`<span class="sub">Kept apart from ${row.keptApartFrom.join(', ')} only</span>` : ''}`,
      row.receivedOn ? formatDate(row.receivedOn) : '', money(row.heldCents), money(row.usedCents)]))}
    ${keepIt(i.customer_id)}</section>`
}

/** The same before many bills issue at once, by hand or by the daily policy. */
export const automaticCreditHint = (customers: Row[], bill?: (customer: string) => string | undefined): Html | '' => customers.length ? h`<div class="notice">
    <p><strong>Credit is used as these bills issue.</strong> Your policy takes money held for a customer off the bill, a deposit included: ${customers.map((row, index) => { const href = bill?.(row.customer) ?? `/app/customers/${row.customer}#balance`
      return h`${index ? ', ' : ''}<a href="${href}">${row.name}</a> (${cents(row.heldCents, row.currency)} held)` })}.</p>
    ${keepIt(null)}</div>` : ''
