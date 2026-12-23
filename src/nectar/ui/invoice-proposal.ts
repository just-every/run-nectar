import type { Row } from '../core'
import { foreignBill } from '../currency'
import { formatDate } from '../dates'
import { money, namedMoney } from '../decimal'
import type { DeliveryState } from '../invoice-delivery-status'
import { NOT_BILLED } from '../standing-bills'
import { PAYMENT_DETAILS_PATH } from '../way-to-pay'
import { billCardNote } from './card-payments'
import { h, table } from './html'
import { DELIVERY_LABELS } from './invoice-delivery'

/** The card payment said with this bill leaves nothing to pay, so nobody is charged for it. */
export const paidByCard = (p: Row) => p.cardPayment?.state === 'waiting' && p.cardPayment.amountCents >= p.cardPayment.owedCents

export const AUTOMATIC = 'If the customer agreed to automatic payment, a yes also charges them what the bill still asks for.'
/** What is different since a bill was prepared. */
export const billChanged = (p: Row) => `Changed after this bill was prepared: ${(p.changes as string[]).join(' ')}`

/** Other bills for the same agreement. */
export function otherBills(signed: Row) {
  const others = [...(signed.otherRevision ?? []).map((row: Row) => ({ ...row, why: `Revision ${row.revision} of the same agreement` })), ...(signed.original ?? []).map((row: Row) => ({ ...row, why: 'The agreement this one changes' }))].filter(row => !NOT_BILLED.includes(row.planned))
  return others.length ? h`<p><strong>Check before approving.</strong> These are already billed or waiting:</p>${table(['Why', 'Reference', 'Status', 'Total$'], others.map(row => [row.why, h`<a href="/app/proposals/${row.proposal}">${row.reference}</a>`, row.status, money(row.total_cents, row.currency)]))}` : ''
}

/** What the buyer signed beside what this bill asks for, and any other bill for the same agreement. */
function signedNote(sale: Row, amount: (cents: number) => string) {
  const { signed } = sale
  return h`<h3>${signed.signedOn ? 'What was signed' : 'What was agreed'}</h3>
    <p class="hint">As sent with this bill. Nectar has not seen the signed document itself.</p>
    <p>${signed.title || signed.agreement}, revision ${signed.revision}${signed.stage ? h`, ${signed.stage}` : ''}${signed.signedOn ? h`, signed ${formatDate(signed.signedOn)}` : ''}: ${amount(signed.totalCents)}${signed.tax ? h`, of which ${signed.tax.label || 'tax'} at ${signed.tax.rate}% is ${amount(signed.tax.amountCents)}` : ''}. ${signed.note}</p>
    ${signed.customer ? h`<p>${signed.signedOn ? 'The buyer signed as' : 'The agreement names'} ${signed.customer.name}, ${signed.customer.billing_email}. This bill goes to the customer record above.</p>` : ''}
    ${otherBills(signed)}`
}

/** The payment details the bill will print, word for word, or what it lacks and the page that cures it. */
function payingNote(sale: Row, issued: Row | null | undefined) {
  const note = issued ? issued.paymentNote : sale.paymentNote
  return sale.paymentDetails && !issued ? h`<h3>How the customer pays</h3><p>These payment details print on the bill:</p><pre class="message">${sale.paymentDetails}</pre>`
    : note ? h`<h3>How the customer pays</h3><p><strong>${note}</strong></p><p><a href="${PAYMENT_DETAILS_PATH}">Payment details</a></p>` : ''
}

/** `own` is the company's currency. Beside it another currency always names itself, so "$" cannot be read as the wrong dollar. */
export function invoiceProposalBody(p: Row, own: string) {
  const sale = p.impact.invoice, made = p.payload.new_customer as Row | undefined, issued = p.invoiceState as Row | null | undefined
  const foreign = foreignBill(sale.currency, own)
  const amount = (cents: number) => foreign ? namedMoney(cents, sale.currency) : money(cents, sale.currency)
  return h`<h2>One-off invoice</h2>
    <p>${foreign ? h`<strong>${foreign}</strong>` : `All amounts are in ${sale.currency}.`}</p>
    <p>${sale.customer.new ? h`Approval adds the customer ${sale.customer.name} (${sale.customer.external_id}), billed at ${sale.customer.billing_email}.${made?.address ? h` Address: ${made.address}.` : ''}${made?.tax_exempt ? h` Recorded as tax exempt, reference ${made.tax_exempt_ref}.` : ''}`
      : h`For <a href="/app/customers/${sale.customer.id}">${sale.customer.name}</a> (${sale.customer.external_id}), billed at ${sale.customer.billing_email}.`}</p>
    ${table(['Item', 'Quantity', 'Amount$', 'Taxable'], sale.lines.map((line: Row) => [line.description, line.quantity, amount(line.amountCents), line.taxable ? 'Yes' : 'No']))}
    <p>Subtotal ${amount(sale.subtotalCents)} · tax ${amount(sale.taxCents)} (${sale.tax.jurisdiction}${sale.tax.rate ? `, ${sale.tax.rate}%` : ''}) · total ${amount(sale.totalCents)}.</p>
    ${sale.tax.note ? h`<p>The bill prints this about tax: ${sale.tax.note}</p>` : ''}
    ${sale.signed ? signedNote(sale, amount) : ''}
    <p>Service date ${formatDate(sale.serviceDate)}. Due ${formatDate(sale.dueDate)}${sale.signed ? ', or the day of issue if that is later' : ''}. The caller’s reference is ${sale.reference}; it can bill only once.</p>
    ${sale.memo && !issued ? h`<p>The bill prints this customer’s invoice memo:</p><pre class="message">${sale.memo}</pre>` : ''}
    ${billCardNote(p, amount)}${payingNote(sale, issued)}
    ${(issued ?? sale).creditNote ? h`<h3>Credit held</h3><p><strong>${(issued ?? sale).creditNote}</strong></p>` : ''}
    ${issued ? h`<h3>Invoice</h3><p><a href="/app/invoices/${issued.id}">${issued.number ?? 'Not yet numbered'}</a>: ${issued.status === 'issued' ? h`issued ${formatDate(issued.issueDate)}, due ${formatDate(issued.dueDate)}, ${amount(issued.balanceCents)} unpaid` : 'approved but not issued. Open it to issue it.'}</p>${issued.delivery ? h`<p>${DELIVERY_LABELS[issued.delivery.status as DeliveryState]}. ${issued.delivery.next}</p>` : ''}`
      : p.status === 'pending' ? h`<p>Approving issues this invoice today${sale.emailTo ? h` and emails it to ${sale.emailTo}` : '. Nectar does not email it, because issued-invoice email is off. Afterwards, open the bill, download its PDF and send it to the customer yourself'}.${paidByCard(p) ? '' : ` ${AUTOMATIC}`}</p>` : ''}`
}
