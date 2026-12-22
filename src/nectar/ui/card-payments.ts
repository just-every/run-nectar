import type { Row } from '../core'
import { foreignBill } from '../currency'
import { formatDate } from '../dates'
import { money, namedMoney } from '../decimal'
import { h, table } from './html'

const NOT_SEEN = 'Nectar did not see any card charge. Compare this with your card machine’s own list or the payment page before you say yes.'
const amountOf = (own: string, currency: string) => (cents: number) => foreignBill(currency, own) ? namedMoney(cents, currency) : money(cents, currency)

/** What stands in the way of one payment, or what became of it. */
function standing(line: Row, amount: (cents: number) => string) {
  const payment = line.payment as Row | undefined
  return line.state === 'fits' ? 'Will be recorded' : line.state === 'recorded' ? 'Recorded'
    : line.state === 'already_recorded' ? `Already recorded${payment ? ` on ${formatDate(payment.receivedOn)} as ${payment.reference}` : ''}. Not recorded again.`
    : line.state === 'rejected' ? 'Not recorded: the list was rejected'
    : line.state === 'not_recorded' ? h`<strong>Not recorded.</strong> ${WHY[line.code] ?? 'It does not fit this bill.'}${line.detail?.owed_cents === undefined ? '' : ` It owes ${amount(line.detail.owed_cents)}.`}`
    : 'Erased'
}
const WHY: Record<string, string> = {
  invoice_not_found: 'The bill or its customer is no longer here.', invoice_not_issued: 'The bill is not issued.', invoice_already_settled: 'The bill is already paid with other money. Ask whether the customer paid twice.',
  invoice_not_owed: 'The bill was voided, credited or written off.', invoice_payment_in_progress: 'The customer is paying the bill online now.', currency_mismatch: 'The bill is in another currency.',
  card_payment_waiting: 'Another card payment in this list already covers it.', exceeds_balance: 'It is more than the bill still owes.', reference_in_use: 'This reference already names another payment.', payment_may_be_recorded: 'The same amount from this customer is already in and may be this money.',
}

export function cardPaymentsBody(p: Row, own: string) {
  const lines = p.cardPayments as Row[], fitting = lines.filter(line => line.state === 'fits').length
  return h`<h2>Card payments taken outside Nectar</h2><p>${NOT_SEEN}</p>
    ${table(['Bill', 'Customer', 'Amount$', 'Paid on', 'Receipt reference', 'What was said', p.status === 'pending' ? 'If you approve' : 'Result'], lines.map(line => {
      const amount = amountOf(own, line.currency)
      return [line.number ? h`<a href="/app/invoices/${line.invoice}">${line.number}</a>` : 'Erased', line.customerName, amount(line.amountCents), line.receivedOn ? formatDate(line.receivedOn) : '', line.reference, line.told ? `${line.toldBy}: “${line.told}”` : '', standing(line, amount)]
    }))}
    ${p.status === 'pending' ? h`<p>${fitting === lines.length ? 'One approval records every payment on its bill.' : `One approval records ${fitting} of ${lines.length}. The others are left out and named here with the reason.`} No customer is charged or written to. A bill whose email already left still said it was due; its page and PDF then say paid.</p>` : ''}`
}

/** The card payment a bill was prepared with. */
export function billCardNote(p: Row, amount: (cents: number) => string) {
  const card = p.cardPayment as Row | null | undefined
  if (!card) return ''
  return h`<h3>Paid by card outside Nectar</h3><p>${amount(card.amountCents)} on ${formatDate(card.receivedOn)}, receipt reference ${card.reference}. ${card.toldBy}: “${card.told}”</p>
    <p>${card.state === 'waiting' ? `${NOT_SEEN} Your approval issues the bill and records this payment on it together.` : standing(card, amount)}</p>`
}
