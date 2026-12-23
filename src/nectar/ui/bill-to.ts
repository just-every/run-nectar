// Whom an issued bill names, the one form that corrects it, and the same
// correction when an agent prepared it.
import { can, type Actor } from '../actor'
import { AFTER_CORRECTION, type BilledTo } from '../bill-to'
import type { Row } from '../core'
import { formatDate } from '../dates'
import { area, cents, check, field, form, h, hidden, table, who } from './html'

const lines = (name: string, address: string) => h`${name}${address.split('\n').filter(Boolean).map(line => h`<span class="sub">${line}</span>`)}`

export function billedToSection(actor: Actor, i: Row) {
  const billed = i.billedTo as BilledTo | null
  if (!billed) return ''
  const { corrected } = billed, approver = actor.kind === 'member' && can(actor, 'approve') && !i.retainedFinancial
  const differs = i.customer_name !== billed.name || !!billed.address && i.customer_address !== billed.address
  return h`<section class="card" aria-labelledby="billed-to"><h2 id="billed-to">Billed to</h2>
    <p>${lines(billed.name, billed.address)}</p>
    ${corrected ? h`<p>Corrected on ${formatDate(corrected.on)}${corrected.by ? h` by ${who(actor, corrected.by)}` : ''}. The bill was issued to: ${lines(corrected.from.name, corrected.from.address)}</p>${corrected.reason ? h`<p>Reason: ${corrected.reason}</p>` : ''}` : ''}
    <p class="hint">The bill’s page and PDF keep the name and address it was issued with, whatever changes on the customer later.${billed.address ? '' : ' No address was kept with this bill, so it prints none.'}</p>
    ${differs ? h`<p>The customer’s record now says: ${lines(i.customer_name, i.customer_address)}</p>` : ''}
    ${approver ? h`<h3>Correct the name or address</h3><p>The amount, the tax and the number stay. The bill says that it was corrected, and when.</p>
      ${form('invoice.correct', `/app/invoices/${i.id}#invoice-email`, h`${hidden('invoice', i.id)}${field('Name on the bill', 'name', { value: i.customer_name })}${area('Address on the bill', 'address', i.customer_address || billed.address, false, 3)}${field('Reason', 'reason', { hint: 'Who asked for it. Only your company sees this.' })}
        ${can(actor, 'records') ? check('Use this name and address on the customer too, for later bills', 'update_customer') : ''}${check('Correct this bill', 'confirm')}`, 'Correct the bill', { secondary: true })}` : ''}</section>`
}

export function billCorrectionBody(p: Row) {
  const { correction, customer } = p.impact, { from, to } = correction
  return h`<h2>Correct the name or address on a bill</h2>
    <p><a href="/app/invoices/${correction.invoice}">Invoice ${correction.number}</a> for <a href="/app/customers/${customer.id}">${customer.name}</a>: ${cents(correction.totalCents, correction.currency)}. The amount, the tax and the number stay as they are.</p>
    ${table(['', 'On the bill now', 'Corrected'], [['Name', from.name, to.name], ['Address', from.address || 'None printed', to.address || 'None printed']])}
    <p>Reason: ${p.payload.reason}</p>
    <p>${correction.updateCustomer ? 'Approval also puts this name and address on the customer’s record, for later bills.' : h`The customer’s record stays: ${lines(correction.customerRecord.name, correction.customerRecord.address)}`}</p>
    <p>${p.status === 'approved' ? AFTER_CORRECTION : 'Approval changes what the bill’s page and PDF print, and both say that the bill was corrected and when. It mails nothing: send the corrected bill from Invoice email on the bill.'}</p>`
}
