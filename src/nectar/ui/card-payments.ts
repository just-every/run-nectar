import type { Actor } from '../actor'
import type { Row } from '../core'
import { foreignBill } from '../currency'
import { formatDate } from '../dates'
import { money, namedMoney } from '../decimal'
import type { SharedReceipt } from '../card-payments'
import { asideSeen, type SetAside } from '../set-aside'
import { field, form, h, hidden, select, table, when, type Html } from './html'
import { paymentMethodName } from './payment-method-name'
import { personName } from './shell'

export const NOT_SEEN = 'Nectar did not see any card charge. Compare this with your card machine’s own list or the payment page before you say yes.'
type Amount = (cents: number) => string
const amountOf = (own: string, currency: string): Amount => cents => foreignBill(currency, own) ? namedMoney(cents, currency) : money(cents, currency)

/** Money already in, by how it was paid, so nobody takes a transfer for a card payment. */
const paid = (payment: Row, amount: Amount) => `${paymentMethodName(payment.method) ?? 'Payment'} of ${amount(payment.amountCents)} on ${formatDate(payment.receivedOn)}, reference ${payment.reference}${payment.customerName ? `, from ${payment.customerName}` : ''}`
const inBooks = (line: Row, amount: Amount) => (line.detail?.payments ?? (line.detail?.payment ? [line.detail.payment] : [])).map((payment: Row) => paid(payment, amount)).join('; ')

/** The part above the bill. */
export function creditNote(line: Row, amount: Amount, done = false) {
  if (!line.creditCents) return ''
  const rest = line.amountCents - line.creditCents
  return h` ${rest ? `${amount(rest)} ${done ? 'went' : 'goes'} on this bill and ` : 'The bill is already paid, so '}<strong>${amount(line.creditCents)} ${done ? 'stayed' : 'stays'} as the customer’s credit</strong>. ${line.creditUse === 'automatic' ? 'Your credit policy uses it on their next bill by itself.' : 'It pays another bill only when you open that bill and choose “Use this customer’s credit”.'}`
}

/** What does not add up about a slip that could be recorded. It stands in bold, and its line starts at "Not now". */
function odd(line: Row, amount: Amount): Html | '' {
  const says = line.amountCents === line.owedCents ? [] : [`The slip says ${amount(line.amountCents)}, the bill asks for ${amount(line.owedCents)}.${line.amountCents < line.owedCents ? ` ${amount(line.owedCents - line.amountCents)} stays unpaid.` : ''}`]
  says.push(...(line.sharedReceipt ?? []).map((row: SharedReceipt) => `Receipt ${line.reference} is also given for ${row.bill}, ${row.customer}. One receipt is one payment, so look whose it is.`))
  return says.length ? h`<strong>${says.join(' ')}</strong> ` : ''
}
export const cardNeedsLook = (line: Row) => ['fits', 'waiting'].includes(line.state) && (line.amountCents !== line.owedCents || !!line.sharedReceipt?.length || !!line.beside?.length)

export type AsideNote = (mark?: SetAside) => Html | ''
export const asideNote = (actor: Actor, zone: string): AsideNote => mark => mark ? h`<strong>Set aside by ${personName(actor, mark.by)}, ${when(mark.at, zone)}.</strong> It stays so until you change the answer. ` : ''

/** What stands in the way of one payment, or what became of it. */
function standing(line: Row, amount: Amount): Html | string {
  const payment = line.payment as Row | undefined, seen = inBooks(line, amount)
  return line.state === 'fits' ? h`${odd(line, amount)}Will be recorded.${creditNote(line, amount)}${line.beside?.length ? ` Said to be other money than what is already in: ${line.beside.map((row: Row) => paid(row, amount)).join('; ')}.` : ''}`
    : line.state === 'recorded' ? h`Recorded.${creditNote(line, amount, true)}`
    : line.state === 'already_recorded' ? `Already recorded${payment ? ` on ${formatDate(payment.receivedOn)} as ${payment.reference}` : ''}. Not recorded again.`
    : line.state === 'rejected' ? line.why ? h`<strong>A person said no.</strong> “${line.why}”` : 'Not recorded: a person said no'
    : line.state === 'moved' ? h`Not decided. It waits in <a href="/app/proposals/${line.proposal}">another list</a>.`
    : line.state === 'not_recorded' ? h`<strong>Not recorded.</strong> ${WHY[line.code] ?? 'It does not fit this bill.'}${line.detail?.owed_cents === undefined || !line.detail.owed_cents ? '' : ` It owes ${amount(line.detail.owed_cents)}.`}${seen ? ` Already in: ${seen}.` : ''}${ASK[line.code] ? ` ${ASK[line.code]}` : ''}`
    : 'Erased'
}
const WHY: Record<string, string> = {
  invoice_not_found: 'The bill or its customer is no longer here.', invoice_not_issued: 'The bill is not issued.', invoice_already_settled: 'The bill is already paid with other money.',
  invoice_not_owed: 'The bill was voided, credited or written off.', invoice_payment_in_progress: 'The customer is paying the bill online now.', currency_mismatch: 'The bill is in another currency.',
  bill_cancelled: 'The bill was cancelled before it was issued, so this payment was not recorded.',
  card_payment_waiting: 'Another card payment in this list already covers it.', exceeds_balance: 'It is more than the bill still owes.', credit_changed: 'The bill owes something else than when this was brought.', not_offered: 'It did not fit when the list was opened, so nobody said yes to it.', reference_in_use: 'This reference already names another payment.', payment_may_be_recorded: 'The same amount from this customer is already in and may be this money.',
}
const TWICE = 'Did the customer pay twice? If so, tell whoever brought this that it is other money. They send it again, and it then stays as the customer’s credit.'
const ASK: Record<string, string> = { invoice_already_settled: TWICE, payment_may_be_recorded: 'Is it the same money? If it is not, tell whoever brought this, and they send it again.', exceeds_balance: 'Whoever brought it can send it again; the new page shows what would stay as credit.', credit_changed: 'Whoever brought it can send it again; the new page shows the right part.' }

/** One answer for one line. Without `yes` the line can only be refused or left waiting. */
export const answerFields = ({ start = 'yes', yes = true } = {}) =>
  h`<div class="line-answer">${select('Answer', 'answer', [...(yes ? [{ value: 'yes', label: 'Yes' }] : []), { value: 'no', label: 'No' }, { value: 'later', label: 'Not now' }], start)}${field('Why not (optional)', 'why', { required: false })}</div>`

/** The answer to one card payment. A line that does not fit is only named: nobody can say yes to it. One that was set
 * aside, or does not add up, starts at "Not now", so the button alone never records it. */
export const cardAnswer = (line: Row) => !line.reference ? h`Left out` : h`${hidden('line', line.reference)}${hidden('seen', asideSeen(line.setAside))}${line.state === 'fits' ? answerFields({ start: line.setAside || cardNeedsLook(line) ? 'later' : 'yes' }) : h`${hidden('answer', 'left_out')}${hidden('why', '')}Left out`}`

/** What needs a look comes first, and what was set aside last. */
const place = (line: Row) => line.setAside ? 3 : cardNeedsLook(line) ? 0 : line.state === 'fits' ? 1 : 2
/** `answers` adds a last cell to each line, for a person who decides. */
export function cardPaymentTable(lines: Row[], own: string, last: string, aside: AsideNote, answers?: (line: Row) => Html) {
  return table(['Bill', 'Customer', 'Amount$', 'Paid on', 'Receipt reference', 'What was said', last, ...(answers ? ['Your answer'] : [])], lines.toSorted((a, b) => place(a) - place(b)).map(line => {
    const amount = amountOf(own, line.currency)
    return [line.number ? h`<a href="/app/invoices/${line.invoice}">${line.number}</a>` : 'Erased', line.customerName, amount(line.amountCents), line.receivedOn ? formatDate(line.receivedOn) : '', line.reference, line.told ? `${line.toldBy}: “${line.told}”` : '', together(h`${aside(line.setAside)}${standing(line, amount)}`), ...(answers ? [together(answers(line))] : [])]
  }))
}

/** On a phone a cell stands beside its heading, so what belongs together stays in one piece. */
export const together = (cell: unknown) => h`<div>${cell}</div>`

export function cardPaymentsBody(p: Row, own: string, decider: boolean, aside: AsideNote) {
  const lines = p.cardPayments as Row[], fitting = lines.filter(line => line.state === 'fits').length, pending = p.status === 'pending'
  const list = cardPaymentTable(lines, own, pending ? 'If you say yes' : 'Result', aside, pending && decider ? cardAnswer : undefined)
  return h`<h2>Card payments taken outside Nectar</h2><p>${NOT_SEEN}</p>
    ${pending && decider ? form('proposal.decide', `/app/proposals/${p.id}`, h`${hidden('proposal', p.id)}${hidden('decision', 'approved')}${list}${field('Note (optional)', 'note', { required: false })}`, fitting ? 'Save these answers' : 'Close this list', { primary: true }) : list}
    ${pending ? h`<p>${fitting === lines.length ? 'A yes records that payment.' : `${fitting} of ${lines.length} can be recorded. The others are left out and named here with the reason.`} A no is told to whoever brought it, with your reason. A line you leave with “Not now” stays so until you change it. No customer is charged or written to. A bill whose email already left still said it was due; its page and PDF then say paid.</p>` : ''}`
}

/** What was said about the card payment a bill was prepared with, and what a yes does with it. */
export function billCard(card: Row, amount: Amount, lead: unknown = '') {
  return h`<p>${amount(card.amountCents)} on ${formatDate(card.receivedOn)}, receipt reference ${card.reference}. ${card.toldBy}: “${card.told}”</p>
    <p>${card.state === 'waiting' ? h`${odd(card, amount)}${lead}${creditNote(card, amount)}${card.beside?.length ? ` Said to be other money than what is already in: ${card.beside.map((row: Row) => paid(row, amount)).join('; ')}.` : ''}` : standing(card, amount)}</p>`
}

/** The card payment a bill was prepared with. */
export function billCardNote(p: Row, amount: Amount) {
  const card = p.cardPayment as Row | null | undefined
  return card ? h`<h3>Paid by card outside Nectar</h3>${billCard(card, amount, `${NOT_SEEN} Your approval issues the bill and records this payment together.`)}` : ''
}
