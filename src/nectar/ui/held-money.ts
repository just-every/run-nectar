import { can, canRead, type Actor } from '../actor'
import { PENDING_KINDS } from '../balance-sql'
import type { Row } from '../core'
import { formatDate } from '../dates'
import { restOfCharge } from './charge-review'
import { cents, field, form, h, hidden, table } from './html'

const KINDS: Record<string, string> = { payment: 'Payment', remittance: 'Remittance to review', goodwill: 'Goodwill', staged: 'Transfer advice, not confirmed',
  processor: 'Transfer in Stripe, on no bill', applying: 'Transfer in Stripe, no clear answer yet' }

/** Each amount, whose it is and, for whoever can open it, where it is reviewed. */
function sourceTable(i: Row, actor: Actor) {
  const operator = actor.kind === 'member' && can(actor, 'receivables') && canRead(actor, 'customers')
  const whose = (row: Row) => row.whose === 'customer' ? '' : row.whose === 'unknown' ? h`<span class="sub">The advice names this bill, but no customer we know</span>`
    : h`<span class="sub">${row.customer_id ? h`Of <a href="/app/customers/${row.customer_id}">${row.customer_name}</a>, ` : 'Of '}${row.whose === 'branch' ? 'a branch on this bill' : 'the customer that pays this bill'}</span>`
  const review = (row: Row) => row.kind === 'staged' && operator ? h`<a href="/app/receivables?remittance=${row.id}#remittance-review">Review the advice</a>`
    : ['processor', 'applying'].includes(row.kind) && row.customer_id ? h`<a href="/app/processor-events?customer=${row.customer_id}">Review the transfer</a>` : ''
  return table(['Money', 'Date', 'Amount$', ''], i.heldMoney.sources.map((row: Row) => [
    h`${KINDS[row.kind]}${row.reference ? h`<span class="sub">${row.reference}</span>` : ''}${whose(row)}${row.kept_apart_by ? h`<span class="sub">Kept apart by ${row.kept_apart_by}</span>` : ''}`,
    row.received_on ? formatDate(row.received_on) : '', cents(row.cents, i.currency), review(row)]))
}

/** Before a bill is issued: the money that may already pay it. */
export const waitingMoneySection = (i: Row, actor: Actor) => !i.heldMoney ? '' : h`<section class="card" id="money-waiting"><h2>Money that may already pay this bill</h2>${sourceTable(i, actor)}
  <p>${i.creditPolicy.balance_application === 'automatic' && i.heldMoney.usableCents > 0 ? 'Your policy uses this customer’s own credit when the bill is issued. ' : ''}If you issue the bill while money waits, Nectar sends no bill email, reminder or charge for it until a person decides about the money on the bill.</p></section>`

/** Money that may already pay an open bill, and the one question it raises: is it for this bill? */
export function heldMoneySection(i: Row, actor: Actor) {
  const held = i.heldMoney, approver = actor.kind === 'member' && can(actor, 'approve'), operator = actor.kind === 'member' && can(actor, 'receivables')
  if (!held || !(i.balanceCents > 0)) return ''
  const money = (amount: number) => cents(amount, i.currency), back = `/app/invoices/${i.id}`
  const usable = Math.min(held.usableCents, i.balanceCents), left = i.balanceCents - usable
  const reviewed = h`${hidden('invoice', i.id)}${hidden('held', held.basis)}`
  const next = (row: Row) => {
    const own = row.whose === 'customer', owner = row.customer_name ?? 'another customer'
    if (row.kind === 'staged') return h`<p>Nobody has confirmed the ${money(row.cents)} yet, so it does not count as received. Check your bank, then review the advice. Confirm it if the money arrived. Set it aside there if it never did, or if it is recorded already.</p>`
    if (row.kind === 'applying') return h`<p>Stripe was asked to put ${money(row.cents)} on this bill and gave no clear answer. Review the transfer before you ask for anything.</p>`
    if (row.kind === 'processor') return own ? h`<p>Stripe holds ${money(row.cents)} for this customer. If it is for this bill, review the transfer and apply it. If an automatic charge is authorized for this bill, withdraw that first.</p>`
      : h`<p>Stripe holds ${money(row.cents)} for ${owner} and can put it only on a bill in their own name.</p>`
    if (row.kind === 'remittance') return h`<p>Review the remittance on <a href="/app/receivables#remittances">Receivables</a> to put it on the right bill.${own ? '' : ` It is recorded for ${owner} and cannot be moved to ${i.customer_name}.`}</p>`
    if (own) return ''
    if (!row.movable) return h`<p>This payment is recorded for ${owner} and cannot be moved here. A processor recorded it, a part was returned, or it pays another bill too.</p>`
    return operator && row.customer_id ? h`${form('payment.move', back, h`${hidden('payment', row.id)}${hidden('from', 'credit')}${hidden('invoice', i.id)}${field('Reason', 'reason', { value: `Paid for ${i.number}` })}`, `Move ${money(row.cents)} to ${i.customer_name} and use it here`, { layout: 'row-form', secondary: true })}
      <p class="hint">Do this if ${row.reference} is for this bill. The whole payment moves.${row.cents > i.balanceCents ? ` ${money(row.cents - i.balanceCents)} of it stays with ${i.customer_name} as credit.` : ''}</p>` : ''
  }
  return h`<h3 id="held-credit">Credit held${held.sources.some((row: Row) => row.whose !== 'customer' || PENDING_KINDS.includes(row.kind)) ? ' and money to check' : ''}</h3>
    ${sourceTable(i, actor)}
    ${held.undecided ? h`<p><strong>Is this money for this bill?</strong> The bill is issued. While you check, Nectar holds back bill emails, reminders, pay pages and new charges. Check for any payment already in progress.</p>`
      : h`<p>The money is kept apart from this bill. The customer still owes ${money(i.balanceCents)}.</p>`}
    ${approver && usable > 0 ? h`${form('balance.apply', back, reviewed, `${held.undecided ? 'Use this credit' : 'Use this credit instead'}: ${money(usable)}`, { primary: held.undecided, secondary: !held.undecided })}
      <p class="hint">Goodwill applies first, then the oldest payment. ${held.undecided ? 'Money already kept apart stays separate.' : 'This changes your earlier decision.'}
      ${left ? `${money(left)} will remain due.${restOfCharge(i.automaticCharge, left, money)}` : 'Nothing will remain due.'}</p>` : ''}
    ${held.sources.filter((row: Row) => !row.kept_apart_by).map(next)}
    ${approver && held.undecided ? h`${form('balance.keep_apart', back, reviewed, `Ask for this bill in full: ${money(i.balanceCents)}`, { secondary: true })}
      <p class="hint">Choose this only if the money is for something else, such as a deposit. It stays separate for this bill only. Queued mail can then go out.${i.automaticCharge ? ' The automatic charge stays paused until the owner releases it.' : ''} Check both billing histories first.</p>` : ''}`
}
