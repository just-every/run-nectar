import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import type { Row } from '../core'
import { canManagePurse, purseBuyerMatches, purseInvoiceLine, purseInvoiceStatus } from '../purse-invoices'
import { field, form, h, hidden, tag } from './html'

const labels = {
  pending: 'Awaiting confirmation',
  received: 'Received',
  approved: 'Approved',
  scheduled: 'Scheduled',
  paid: 'Paid',
}

export async function purseInvoiceSection(env: Bindings, actor: Actor, invoice: Row) {
  if (invoice.status !== 'issued') return ''
  const state = await purseInvoiceStatus(env, actor, invoice.id)
  const canSend = canManagePurse(actor) && env.PURSE_ORIGIN && invoice.calculation.inputs?.invoiceContent?.poNumber
  if (!state && (!canSend || !purseBuyerMatches(env, invoice.external_id) || invoice.retainedFinancial || invoice.credits.length ||
    invoice.balanceCents !== invoice.total_cents || invoice.total_cents <= 0 || !purseInvoiceLine(invoice, invoice.lines))) return ''
  const action = state ? 'invoice.purse.refresh' : 'invoice.purse.submit'
  return h`<section class="card" aria-labelledby="purse-invoice-heading">
    <div class="card-head"><h2 id="purse-invoice-heading">Purse submission</h2>${tag(state ? labels[state.status] : 'Ready to submit')}</div>
    ${state?.status === 'pending' ? h`<p>Refresh after checking with the buyer. Refresh checks the existing submission.</p>` : ''}
    ${state?.checkedAt ? h`<p>Last checked <time datetime="${new Date(state.checkedAt).toISOString()}">${new Date(state.checkedAt).toISOString().replace('T', ' ').slice(0, 16)} UTC</time></p>` : ''}
    ${canSend ? form(action, `/app/invoices/${invoice.id}`, h`${hidden('invoice', invoice.id)}
      ${field('Authorized Purse supplier link', 'supplier_link', { type: 'password', hint: 'Use the buyer-issued link for the purchase order saved on this invoice.' })}`,
      state ? 'Refresh Purse status' : 'Submit invoice to Purse') : ''}
  </section>`
}
