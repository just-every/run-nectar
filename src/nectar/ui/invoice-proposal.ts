import type { Row } from '../core'
import { formatDate } from '../dates'
import { money } from '../decimal'
import type { DeliveryState } from '../invoice-delivery-status'
import { h, table } from './html'
import { DELIVERY_LABELS } from './invoice-delivery'

export function invoiceProposalBody(p: Row) {
  const sale = p.impact.invoice, made = p.payload.new_customer as Row | undefined, issued = p.invoiceState as Row | null | undefined
  const amount = (cents: number) => money(cents, sale.currency)
  return h`<h2>One-off invoice</h2>
    <p>${sale.customer.new ? h`Approval adds the customer ${sale.customer.name} (${sale.customer.external_id}), billed at ${sale.customer.billing_email}.${made?.address ? h` Address: ${made.address}.` : ''}${made?.tax_exempt ? h` Recorded as tax exempt, reference ${made.tax_exempt_ref}.` : ''}`
      : h`For <a href="/app/customers/${sale.customer.id}">${sale.customer.name}</a> (${sale.customer.external_id}), billed at ${sale.customer.billing_email}.`}</p>
    ${table(['Item', 'Quantity', 'Amount$', 'Taxable'], sale.lines.map((line: Row) => [line.description, line.quantity, amount(line.amountCents), line.taxable ? 'Yes' : 'No']))}
    <p>Subtotal ${amount(sale.subtotalCents)} · tax ${amount(sale.taxCents)} (${sale.tax.jurisdiction}${sale.tax.rate ? `, ${sale.tax.rate}%` : ''}) · total ${amount(sale.totalCents)}.</p>
    <p>Service date ${formatDate(sale.serviceDate)}. Due ${formatDate(sale.dueDate)}. The caller’s reference is ${sale.reference}; it can bill only once.</p>
    ${issued ? h`<h3>Invoice</h3><p><a href="/app/invoices/${issued.id}">${issued.number ?? 'Not yet numbered'}</a>: ${issued.status === 'issued' ? h`issued ${formatDate(issued.issueDate)}, due ${formatDate(issued.dueDate)}, ${amount(issued.balanceCents)} unpaid` : 'approved but not issued. Open it to issue it.'}</p>${issued.delivery ? h`<p>${DELIVERY_LABELS[issued.delivery.status as DeliveryState]}. ${issued.delivery.next}</p>` : ''}`
      : p.status === 'pending' ? h`<p>Approving issues this invoice today${sale.emailTo ? h` and emails it to ${sale.emailTo}` : '. Nectar does not email it, because issued-invoice email is off'}. A customer who already authorised automatic payment is charged under that authorisation.</p>` : ''}`
}
