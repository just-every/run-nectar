import type { Row } from '../core'
import { formatDate } from '../dates'
import { restOfCharge } from './charge-review'
import { cents, form, h, hidden, table } from './html'

const KINDS: Record<string, string> = { payment: 'Payment', remittance: 'Remittance to review', goodwill: 'Goodwill' }

/** Money held for the customer of an open bill, and the one question it raises: is it for this bill? */
export function heldMoneySection(i: Row, approver: boolean) {
  const held = i.heldMoney
  if (!held || !(i.balanceCents > 0)) return ''
  const money = (amount: number) => cents(amount, i.currency), back = `/app/invoices/${i.id}`
  const usable = Math.min(held.usableCents, i.balanceCents), left = i.balanceCents - usable
  const reviewed = h`${hidden('invoice', i.id)}${hidden('held', held.basis)}`
  const remittance = held.sources.some((row: Row) => row.kind === 'remittance' && !row.kept_apart_by)
  return h`<h3 id="held-credit">Credit held</h3>
    ${table(['Held for this customer', 'Received', 'Unused$'], held.sources.map((row: Row) => [
      h`${KINDS[row.kind]}${row.reference ? h`<span class="sub">${row.reference}</span>` : ''}${row.kept_apart_by ? h`<span class="sub">Kept apart by ${row.kept_apart_by}</span>` : ''}`,
      row.received_on ? formatDate(row.received_on) : '', money(row.cents)]))}
    ${held.undecided ? h`<p><strong>Is this money for this bill?</strong> The bill is issued. While you check, Nectar holds back bill emails, reminders, pay pages and new charges. Check for any payment already in progress.</p>`
      : h`<p>The money is kept apart from this bill. The customer still owes ${money(i.balanceCents)}.</p>`}
    ${approver && usable > 0 ? h`${form('balance.apply', back, reviewed, `${held.undecided ? 'Use this credit' : 'Use this credit instead'}: ${money(usable)}`, { primary: held.undecided, secondary: !held.undecided })}
      <p class="hint">Goodwill applies first, then the oldest payment. ${held.undecided ? 'Money already kept apart stays separate.' : 'This changes your earlier decision.'}
      ${left ? `${money(left)} will remain due.${restOfCharge(i.automaticCharge, left, money)}` : 'Nothing will remain due.'}</p>` : ''}
    ${remittance ? h`<p>Review the remittance on <a href="/app/receivables#remittances">Receivables</a> to put it on the right bills.</p>` : ''}
    ${approver && held.undecided ? h`${form('balance.keep_apart', back, reviewed, `Ask for this bill in full: ${money(i.balanceCents)}`, { secondary: true })}
      <p class="hint">Choose this only if the money is for something else, such as a deposit. It stays separate for this bill only. Queued mail can then go out.${i.automaticCharge ? ' The automatic charge stays paused until the owner releases it.' : ''} Check both billing histories first.</p>` : ''}`
}
