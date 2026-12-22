// Refunds the processor confirmed: the invoice controls that credit them, and
// the notice beside revenue while one is still missing its credit.
import type { Bindings } from '../../auth.server'
import { can, canRead, type Actor } from '../actor'
import type { Row } from '../core'
import { requireBusiness } from '../business'
import { aboveTwoPersonLimit } from '../credit-policy'
import { formatDate, localDate } from '../dates'
import { plainMoney } from '../decimal'
import { uncreditedRefunds } from '../refund-credits'
import type { RevenueReport } from '../revenue-reports'
import { cents, cents as centsIn, field, form, h, hidden, table } from './html'

export async function refundCreditSection(env: Bindings, actor: Actor, i: Row) {
  if (i.status !== 'issued' || !canRead(actor, 'payments')) return ''
  const rows = await uncreditedRefunds(env, i.id)
  if (!rows.length) return ''
  const { timezone } = await requireBusiness(env), back = `/app/invoices/${i.id}`, approver = actor.kind === 'member' && can(actor, 'approve')
  const requests = (i.refunds as Row[]).filter(row => row.processorRefund && row.status === 'pending')
  return h`<section class="card" aria-labelledby="refund-credits"><h2 id="refund-credits">Refunds not credited yet</h2>
    <p>The processor confirmed this money went back. Revenue and tax stay as issued until each refund has a numbered credit. The credit sends no money, and the invoice stays settled.</p>
    ${rows.map(row => {
      const waiting = requests.filter(request => request.processorRefund.reference === row.reference)
      const second = aboveTwoPersonLimit(i.creditPolicy, row.amountCents, row.currency), cents = (value: number) => centsIn(value, row.currency)
      const fields = h`${hidden('invoice', i.id)}${hidden('refund', row.reference)}${hidden('amount', plainMoney(row.amountCents))}${field('Reason', 'reason')}`
      return h`<article><h3>${cents(row.amountCents)} on ${formatDate(localDate(row.at, timezone))}</h3><p>Processor reference ${row.reference}.${row.taxCents === null ? '' : h` Its credit reverses ${cents(row.amountCents - row.taxCents)} before tax and ${cents(row.taxCents)} tax.`}</p>
        ${row.blocked ? h`<p>${row.note}</p>` : !approver ? h`<p class="hint">A person with approval issues this credit.</p>` : second
          ? h`${waiting.map(request => request.preparedBy === actor.id ? h`<p class="hint">Another approver must issue this credit.</p>` : form('credit.approve', back, hidden('request', request.id), `Approve credit of ${cents(row.amountCents)}`))}${waiting.length ? '' : form('credit.prepare', back, fields, 'Prepare credit for approval', { secondary: true })}`
          : form('credit.issue', back, fields, 'Credit this refund', { secondary: true })}</article>`
    })}</section>`
}

export function revenueRefunds(report: RevenueReport) {
  if (!report.refunds || !report.refundsNotCredited) return ''
  const open = report.refundsNotCredited
  return h`<section class="card" aria-labelledby="revenue-refunds"><h2 id="revenue-refunds">Cash refunds</h2>
    ${open.count ? h`<p><strong>Revenue is not final.</strong> ${open.count === 1 ? 'One refund has' : `${open.count} refunds have`} no credit yet, ${cents(-open.amountCents, report.currency)} in all${open.beforeTaxCents === null ? '' : h`: ${cents(-open.beforeTaxCents, report.currency)} of revenue and ${cents(-open.taxCents!, report.currency)} of tax`}.</p>` : h`<p>Every refund here has its credit, already included in the revenue above.</p>`}
    ${table(['Refunded', 'Invoice', 'Customer', 'Cash$', 'Before tax$', 'Tax$', 'Counts in', 'Credit'], report.refunds.map(row => [formatDate(row.date), row.invoiceId ? h`<a href="/app/invoices/${row.invoiceId}#recv">${row.number}</a>` : 'Not matched', row.customerName, cents(row.amountCents, report.currency), row.beforeTaxCents === null ? '—' : cents(row.beforeTaxCents, report.currency), row.taxCents === null ? '—' : cents(row.taxCents, report.currency), row.revenuePeriod,
      row.credited ? h`${row.creditNumber}${row.next ? h` <span class="sub">${row.next}</span>` : ''}` : row.blocked ? h`Not credited <span class="sub">${row.next}</span>` : h`<a href="/app/invoices/${row.invoiceId}#refund-credits">Not credited</a>`]))}</section>`
}
