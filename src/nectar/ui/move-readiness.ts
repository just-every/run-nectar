// What the change-over check found, whichever biller the move came from, and the owner's one decision for everything that is ready.
import { formatDate } from '../dates'
import type { shadowCheck } from '../movein/cutover'
import { moveSourceName } from '../movein/sources'
import { firstPaymentSection } from './first-payment'
import { cents, form, h, hidden, table } from './html'

export const moveReadiness = (check: Awaited<ReturnType<typeof shadowCheck>>, owner: boolean) => {
  const there = moveSourceName(check.source), open = check.stays.openInvoices
  return h`<h3>From ${there}</h3><dl class="figures"><div><dt>Ready to start here</dt><dd>${check.summary.ready}</dd></div><div><dt>Held</dt><dd>${check.summary.held}</dd></div><div><dt>Ending in ${there}</dt><dd>${check.ending.length}</dd></div>${check.started.length ? h`<div><dt>Started, first bill ahead</dt><dd>${check.started.length}</dd></div>` : ''}</dl>
  ${check.firstBills.length ? table(['First invoices due', 'Currency', 'Subscriptions$', 'Total$'], check.firstBills.map(row => [row.month, row.currency, row.subscriptions, cents(row.totalCents, row.currency)])) : ''}
  ${firstPaymentSection(check.howCustomersPay, owner)}
  ${open.length ? h`<h3>Still to be paid in ${there}</h3>${table(['Customer', 'Invoice', 'Due', 'Unpaid$'], open.map(row => [row.customer, row.number, row.due ? formatDate(row.due) : '—', cents(row.remainingCents, row.currency)]))}` : ''}
  ${check.ending.length ? h`<h3>Ending</h3><p class="hint">These end before they could start here. They get no further bill.</p>${table(['Customer', 'Ends'], check.ending.map(row => [row.customer, formatDate(row.ends)]))}` : ''}
  ${check.held.length ? h`<h3>Held</h3>${table(['Customer', 'Why'], check.held.map(row => [row.customer, row.reasons.join(' ')]))}` : ''}
  ${check.ready.length ? h`<h3>Ready</h3>${table(['Customer', `Stop in ${there} before`, 'First invoice here', 'Total$', 'Note'], check.ready.map(row => [row.customer, formatDate(row.cutover), row.firstInvoice ? formatDate(row.firstInvoice.due) : '—', row.firstInvoice ? cents(row.firstInvoice.totalCents, row.currency) : '—', row.attention ?? '']))}
    <p class="hint">Starting them here does not stop ${there}. Set each one there to cancel at the end of its period, before the date shown, or both will bill the customer.</p>
    ${owner ? form('subscription.adopt', '/app/import', h`${hidden('source', check.source)}${hidden('plan', check.plan)}`, `Start all ${check.summary.ready} here`) : ''}` : ''}`
}
