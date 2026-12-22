import type { Row } from '../core'
import { cents, h } from './html'

export function invoiceCopyBody(p: Row) {
  const { copy, customer } = p.impact
  return h`<h2>Send a copy of a paid invoice</h2>
    <p><a href="/app/invoices/${copy.invoice}">Invoice ${copy.number}</a> for ${customer.name}: ${cents(copy.totalCents, copy.currency)}, paid. Nothing is owed on it.</p>
    <p>To: ${copy.recipient}${copy.archive.length ? h` · BCC ${copy.archive.join(', ')}` : ''}</p>
    ${copy.addressOnRecord ? '' : h`<p class="flash error" role="alert">This address is not on the customer’s record. Check that the customer asked for the copy to go there.</p>`}
    <p><strong>${copy.subject}</strong></p><pre class="message">${copy.body}</pre>
    <p>Approval emails this one copy, once. It asks for no payment and starts no reminder.</p>
    ${p.delivery ? h`<h3>What happened</h3><p>${p.delivery.next}</p>` : ''}`
}
