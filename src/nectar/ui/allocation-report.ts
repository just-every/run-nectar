import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { allocationView } from '../allocation-views'
import { clockInstant } from '../clock'
import { cents, h, page, table } from './html'

const path = '/app/reports/allocations'
const limits = 'Use separate dated evidence to investigate reminder or trial outcomes. These figures establish neither settlement nor retention.'

export async function allocationPage(env: Bindings, actor: Actor, url: URL, invoice?: string) {
  const query = new URL(url)
  if (!query.search) {
    const now = clockInstant(env)
    const cutoff = new Date(now).toISOString()
    if (!invoice) {
      query.searchParams.set('from', new Date(now - 30 * 86_400_000).toISOString())
      query.searchParams.set('to', cutoff)
    }
    query.searchParams.set('asOf', cutoff)
  }
  const result = await allocationView(env, actor, query, invoice)
  const title = invoice ? 'Invoice applications' : 'Payment allocations'
  const controls = h`<p class="crumbs"><a href="/app/reports/collections">Collections</a> · <a href="${path}">Current allocations</a></p>
    <h1>${title}</h1><section class="card"><h2>Effective dates in UTC</h2>
    <form method="get">${'amounts' in result ? h`<label>Activity from<input name="from" value="${result.from}" required></label>
      <label>Up to, excluding<input name="to" value="${result.to}" required></label>` : ''}
      <label>Balances through<input name="asOf" value="${result.asOf}" required></label><button>Show figures</button></form>
    <p>Observed at ${result.observedAt}. Late evidence can change earlier figures.</p>
    <p>Coverage is ${result.coverage.replaceAll('_',' ')}. ${result.reasons.map(r => r.detail).join(' ')}</p></section>`
  const options = { current: '/app/billing', url }
  if ('amounts' in result) {
    return page(title, actor, h`${controls}
      ${result.amounts?.map(({ currency, activity: a, atCutoff: b, windowApplications: w }) => {
        const money = (n: number | null) => n === null ? 'Unavailable' : cents(n, currency)
        return h`<section class="card"><h2>${currency} balances through ${result.asOf}</h2>
          ${table(['Recorded cash', 'Gross applied$', 'Reversed$', 'Still allocated$', 'Unapplied$', 'Returned unapplied$'], [[
            money(b.recordedCents), money(b.appliedCents), money(b.reversedCents), money(b.allocatedCents),
            money(b.unappliedCents), money(b.returnedUnappliedCents)]])}
          <p><strong>${money(b.reopenedCents)} reopened</strong> across ${b.reopenedInvoices} invoices. Linked cash refunds total ${money(b.refundedCents)}.</p>
          <p>Positive allocations remain on ${b.invoicesWithAllocations} invoices across ${b.accountsWithAllocations} accounts.</p>
          <h3>Activity in the selected window</h3>
          ${table(['First applications at payment face value', 'Applied$', 'From older funds$', 'Reversed$', 'Refunded$'], [[
            money(a.firstAppliedPaymentCents), money(a.appliedCents), money(a.appliedFromOlderPaymentsCents),
            money(a.reversedCents), money(a.refundedCents)]])}
          <p>Of the ${money(a.appliedCents)} applied in this window, ${money(w.reversedCents)} was reversed through the cutoff and ${money(w.allocatedCents)} remains allocated.</p></section>`
      })}
      <p>A reversal restores debt without making the funds reusable. A refund is a separate cash movement. ${limits}</p>`, options)
  }
  const i = result.evidence
  if (!i) return page(title, actor, controls, options)
  const money = (n: number) => cents(n, i.currency)
  const payments = new Map(i.applications.map(a => [a.payment, a]))
  return page(title, actor, h`${controls}<section class="card"><h2>${i.currency} invoice issued ${i.issueDate}, due ${i.dueDate}</h2>
    <p>Issued at ${i.issuedAt}. Of ${money(i.totalCents)} invoiced, credits and net write-offs cover ${money(i.creditsAndNetWriteOffsCents)}.
      Applications total ${money(i.appliedCents)}, including ${money(i.reversedCents)} later reversed.</p>
    <p>Through ${result.asOf}, ${money(i.allocatedCents)} remains allocated and ${money(i.balanceCents)} is due, including ${money(i.reopenedCents)} reopened by reversals.</p>
    <a href="/app/invoices/${i.invoice}#recv">Open current invoice</a>
    <h3>Payments used on this invoice</h3>
    <p>First use and unapplied cash take all invoices into account.</p>
    ${table(['Payment', 'Received on', 'Recorded at', 'First applied at', 'Face amount$', 'Unapplied$'],
      [...payments.values()].map(a => [a.payment, a.receivedOn, a.recordedAt, a.firstAppliedAt, money(a.paymentCents), money(a.unappliedCents)]))}
    <h3>Applications</h3>
    ${table(['Application', 'Payment', 'Applied at', 'Applied$', 'Still allocated$'],
      i.applications.map(a => [a.allocation, a.payment, a.appliedAt, money(a.amountCents), money(a.allocatedCents)]))}
    <h3>Reversals</h3>
    ${table(['Application', 'Effective at', 'First matching notice', 'Reversed$'],
      i.reversals.map(r => [r.allocation, r.effectiveAt, r.firstNoticeAt ?? 'Unknown', money(r.amountCents)]))}
    <h3>Linked cash refunds</h3>
    ${i.refunds ? table(['Payment', 'Effective at', 'First matching notice', 'Refunded$'],
      i.refunds.map(r => [r.payment, r.effectiveAt, r.firstNoticeAt ?? 'Unknown', money(r.amountCents)])) : 'Refund evidence is incomplete.'}
    <p>Notice time alone cannot verify a debit. ${limits}</p></section>`, options)
}
