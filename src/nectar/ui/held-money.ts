import type { Row } from '../core'
import { formatDate } from '../dates'
import { cents, form, h, hidden, table } from './html'

const KINDS: Record<string, string> = { payment: 'Payment', remittance: 'Remittance to review', goodwill: 'Goodwill' }

/** Money held for the customer of an open bill, and the one question it raises: is it for this bill? */
export function heldMoneySection(i: Row, approver: boolean) {
  const held = i.heldMoney
  if (!held || !(i.balanceCents > 0)) return ''
  const money = (amount: number) => cents(amount, i.currency), back = `/app/invoices/${i.id}`
  const usable = Math.min(i.heldCreditCents, i.balanceCents), left = i.balanceCents - usable
  const apart = [...new Set<string>(held.sources.map((row: Row) => row.kept_apart_by).filter(Boolean))].join(' and ')
  return h`<h3 id="held-credit">Credit held</h3>
    ${table(['Held for this customer', 'Received', 'Unused$'], held.sources.map((row: Row) => [h`${KINDS[row.kind]}${row.reference ? h`<span class="sub">${row.reference}</span>` : ''}`, row.received_on ? formatDate(row.received_on) : '', money(row.cents)]))}
    ${held.undecided ? h`<p><strong>Is this money for this bill?</strong> Until you say, Nectar does not ask the customer to pay it: no bill email, reminder, pay page or charge goes out, so nobody pays twice.</p>`
      : h`<p>Kept apart from this bill by ${apart}. The bill is asked for in full, and its email and page say that the money is held separately.</p>`}
    ${approver && usable > 0 ? h`${form('balance.apply', back, hidden('invoice', i.id), `Use this credit: ${money(usable)}`, { primary: held.undecided, secondary: !held.undecided })}
      <p class="hint">${left ? `The customer is then asked for the other ${money(left)} only.` : 'The bill is then paid, and its email says so.'}</p>` : ''}
    ${held.sources.some((row: Row) => row.kind === 'remittance') ? h`<p>A remittance is put on its bills on <a href="/app/receivables#remittances">Receivables</a>.</p>` : ''}
    ${approver && held.undecided ? h`${form('balance.keep_apart', back, h`${hidden('invoice', i.id)}${hidden('held', held.basis)}`, `Ask for this bill in full: ${money(i.balanceCents)}`, { secondary: true })}
      <p class="hint">For money that is not for this bill, such as a deposit. It stays held, and the customer is asked for the whole bill.</p>` : ''}`
}
