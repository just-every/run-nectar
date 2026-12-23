// What the Chargebee check found, and the owner's one decision for everything that is ready.
import type { chargebeeCheck } from '../movein/chargebee-cutover'
import { formatDate } from '../dates'
import { cents, form, h, hidden, table } from './html'

export const chargebeeReadiness = (check: Awaited<ReturnType<typeof chargebeeCheck>>, owner: boolean) => h`<h3>From Chargebee</h3>
  <dl class="figures"><div><dt>Ready to start here</dt><dd>${check.summary.ready}</dd></div><div><dt>Held</dt><dd>${check.summary.held}</dd></div><div><dt>Ending in Chargebee</dt><dd>${check.summary.endingInChargebee}</dd></div></dl>
  ${Object.keys(check.summary.firstInvoices).length ? table(['First invoices due', 'Currency', 'Subscriptions$', 'Total$'], Object.entries(check.summary.firstInvoices).sort().flatMap(([month, totals]) =>
    Object.entries(totals).sort().map(([currency, row]) => [month, currency, row.subscriptions, cents(row.totalCents, currency)]))) : ''}
  ${check.staysInChargebee.openInvoices.length ? h`<h3>Still to be paid in Chargebee</h3>${table(['Customer', 'Invoice', 'Due', 'Unpaid$'], check.staysInChargebee.openInvoices.map(row => [row.customer, row.number, formatDate(row.due), cents(row.remainingCents, row.currency)]))}` : ''}
  ${check.ending.length ? h`<h3>Ending</h3><p class="hint">These end before they could start here. They get no further bill.</p>${table(['Customer', 'Ends'], check.ending.map(row => [row.customer, formatDate(row.ends)]))}` : ''}
  ${check.held.length ? h`<h3>Held</h3>${table(['Customer', 'Why'], check.held.map(row => [row.customer, row.reasons.join(' ')]))}` : ''}
  ${check.ready.length ? h`<h3>Ready</h3>${table(['Customer', 'Stop in Chargebee before', 'First invoice here', 'Total$'], check.ready.map(row => [row.customer, formatDate(row.cutover), row.firstInvoice ? formatDate(row.firstInvoice.due) : '—', row.firstInvoice ? cents(row.firstInvoice.totalCents, row.currency) : '—']))}
    <p class="hint">Starting them here does not stop Chargebee. Cancel each one in Chargebee at the end of its term, before the date shown, or both will bill the customer.</p>
    ${owner ? form('subscription.adopt', '/app/import', h`${hidden('source', 'chargebee')}${hidden('plan', check.plan)}`, `Start all ${check.summary.ready} here`) : ''}` : ''}`
