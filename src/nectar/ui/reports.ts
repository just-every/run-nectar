import { normalizedSourceBody, saasBody } from './normalized'
import { taxSourceReportPage, taxSourceDetailPage } from './tax-source-report'
import { taxNexusPage } from './tax-nexus'
import type { ReportCurrencyEvidence } from '../currency-report-translation'
// The existing table/card language, with every total leading to its sources.
import type { Bindings } from '../../auth.server'
import { canRead, can, type Actor } from '../actor'
import { report, reportInvoice, type Report, type UnbilledAmounts } from '../reports'
import { canScheduleReceivablesExport } from '../receivables-export'
import { reportLine } from '../report-lines'
import { cents as centsIn, details, h, hidden, page, select, table } from './html'
import { quantityText } from '../decimal'
import { linePricing } from './pricing'
import { plannedNote } from './planned-bills'

// GOV-001: a report reader opens line evidence; the invoice page itself needs invoice reads.
const opens = (actor: Actor, href: string) => {
  if (/^\/app\/invoices\/[^/#?]+(?:[#?]|$)/.test(href)) return canRead(actor, 'invoices')
  if (/^\/app\/subscriptions\//.test(href)) return canRead(actor, 'subscriptions')
  if (/^\/app\/customers\//.test(href)) return canRead(actor, 'customers')
  return true
}
const tabs = (search: string, actor: Actor) => { const params = new URLSearchParams(search); params.delete('bucket'); const query = params.size ? `?${params}` : ''; return h`<p class="crumbs">${can(actor, 'read') ? h`<a href="/app/billing">Billing</a> · ` : ''}<a href="/app/reports/mrr${query}">Billed recurring</a> · <a href="/app/reports/normalized-mrr${query}">Normalized MRR</a> · <a href="/app/reports/normalized-arr${query}">Normalized ARR</a> · <a href="/app/reports/billings${query}">Billings</a> · <a href="/app/reports/ar${query}">AR</a> · <a href="/app/reports/collections${query}">Collections</a> · <a href="/app/reports/settlements${query}">Processor settlements</a> · <a href="/app/reports/refunds${query}">Cash refunds</a> · <a href="/app/reports/credits${query}">Credits</a> · <a href="/app/reports/credit-balances${query}">Credit balances</a> · <a href="/app/reports/tax${query}">Invoice tax</a> · <a href="/app/reports/unbilled${query}">Unbilled usage</a> · <a href="/app/reports/tax-sources">Declared tax sources</a></p>` }

const valuation = (value: ReportCurrencyEvidence) => value.reporting ? h`${centsIn(value.nativeAmountCents,value.nativeCurrency)}<br>${value.reporting.rate} USD / ${value.nativeCurrency} · ${value.reporting.rateDate}<br>${value.reporting.source}` : 'USD'

/** A saved report predating the split has no breakdown to display. */
export const unbilledBreakdown = (row: Partial<UnbilledAmounts>, currency?: string) =>
  row.currentUsageCents === undefined || row.pendingCorrectionCents === undefined ? ''
    : h`<p>Current usage ${centsIn(row.currentUsageCents, currency)} · Pending corrections ${centsIn(row.pendingCorrectionCents, currency)}</p>`

/** What the total leaves out, on the live report and on a frozen one. */
export const excludedUsage = (r: Report) => r.excluded?.length ? h`<h3>Not in this total: usage of erased customers</h3>
  <p>These records were not billed when their customer was erased. They cannot be billed now, and what priced them is gone, so they have no amount.</p>
  ${r.excluded.some(e => e.uncertainRecords) ? h`<p>An earlier version of Nectar erased which of these records a correction had voided. Where some may be void, the count and the quantity still include them.</p>` : ''}
  ${table(['Service period','Meter','Unbilled records$','Quantity$'], r.excluded.map(e => [`${e.periodStart} to ${e.periodEnd}`, e.meter, e.uncertainRecords ? `${e.usageRecords} (${e.uncertainRecords} may be void)` : e.usageRecords, `${quantityText(e.quantity)} ${e.unitLabel}`]))}` : ''

export async function reportPage(env: Bindings, actor: Actor, metric: string, url: URL) {
  if (metric === 'tax-nexus') return taxNexusPage(env, actor, url)
  if (metric === 'tax-sources') return taxSourceReportPage(env, actor, url)
  const r = await report(env, actor, metric, url)
  const cents = (value: number | null | undefined) => centsIn(value, r.reportingCurrency)
  const normalized = metric === 'normalized-mrr' || metric === 'normalized-arr'
  const translated=r.entries.some(entry=>entry.reporting)
  return page(r.title, actor, h`${tabs(url.search, actor)}<h1>${r.title}</h1><p class="lede">${r.period}</p>
    ${metric === 'tax' ? h`<p><a href="/app/reports/tax-nexus">Economic nexus</a></p>` : ''}
    ${can(actor,'export') ? h`<p><a href="/app/exports/reports/${metric}.csv${url.search}">Download CSV</a> · ${actor.kind==='member'?h`<a href="/app/report-schedule">Your monthly email schedule</a>`:''}</p>` : ''}
    ${metric === 'ar' && canScheduleReceivablesExport(actor) ? h`<p><a href="/app/receivables-export">Scheduled receivables export</a></p>` : ''}
    <section class="card"><h2>Report basis</h2><p>${r.definition}</p>${translated?h`<p>Reporting currency: USD. Original transactions use their recorded daily source and rate, with one conversion per transaction.</p>`:''}${['ar','billings','unbilled'].includes(metric) ? await plannedNote(env, actor) : ''}
      ${!['ar','credit-balances'].includes(metric) ? h`<form method="get">${url.searchParams.has('customer')?hidden('customer',url.searchParams.get('customer')):''}<label>Month <input type="month" name="period" value="${r.period}" required></label>${r.filterOptions ? h`${select('Plan price','plan',r.filterOptions.plans,r.filters?.plan ?? '',{required:false,blank:'All plan prices'})}${canRead(actor,'customers')?select('Customer segment','segment',r.filterOptions.segments,r.filters?.segment ?? '',{required:false,blank:'All segments'}):''}${select('Billing entity','entity',r.filterOptions.entities,r.filters?.entity ?? '',{required:false,blank:'All entities'})}`:''}<button type="submit">Show month</button></form>` : ''}
      <p><a href="#contributions">Total ${cents(r.totalCents)}</a></p>${unbilledBreakdown(r, r.reportingCurrency)}</section>
    ${r.knownFrom ? h`<section class="card" id="known-from"><h2>Known from ${r.knownFrom.month}</h2><p>That is when your subscriptions were read from Stripe. Nectar has no record of what they were before, so earlier months are not shown and ${r.knownFrom.month} has no new or lost customers to report.</p>${r.knownFrom.stillInStripe ? h`<p>${r.knownFrom.stillInStripe} subscription${r.knownFrom.stillInStripe===1?' has':'s have'} not started in Nectar and count${r.knownFrom.stillInStripe===1?'s':''} as last read from Stripe. If one ended there since, this total is too high by its price.</p>` : ''}</section>` : ''}
    ${r.saas ? saasBody(r.saas,r.reportingCurrency) : ''}
    ${r.series?.length?h`<section class="card"><h2>Recurring revenue history</h2>${table(['Month',normalized?r.title+'$':'Recurring revenue$',normalized?'Source subscriptions':'Source invoices'],r.series.map(month=>[h`<a href="/app/reports/${metric}?period=${month.period}${r.filters?Object.entries(r.filters).filter(([,value])=>value!==null).map(([key,value])=>`&${key}=${encodeURIComponent(value!)}`).join(''):url.searchParams.has('customer')?`&customer=${url.searchParams.get('customer')}`:''}">${month.period}</a>`,cents(month.amountCents),month.sourceCount]))}</section>`:''}
    <section class="card" id="contributions"><h2>Contributing ${normalized ? 'subscriptions' : metric === 'settlements' ? 'processor settlements' : metric === 'refunds' ? 'cash refunds' : metric === 'collections' ? 'payments' : metric === 'unbilled' ? 'subscription periods' : metric==='credit-balances'?'credit notes and prepaid lots':metric==='credits'?'credit notes':'invoices'}</h2>
      ${table([normalized ? 'Subscription' : metric === 'settlements' ? 'Processor transaction' : metric === 'refunds' ? 'Cash refund' : metric === 'collections' ? 'Payment' : metric === 'unbilled' ? 'Subscription period' : metric==='credit-balances'?'Credit source':metric==='credits'?'Credit note':'Invoice', 'Customer', 'Contribution$',...(translated?['Original and daily rate']:[])], r.entries.map(e => [h`<a href="${e.href}">${e.sourceProvider?`${e.sourceProvider} · `:''}${e.number}</a>${e.sourceKind==='invoice_refund'&&e.date?` · ${e.date} · ${e.sourceReference}`:''}${unbilledBreakdown(e, r.reportingCurrency)}`, canRead(actor,'customers') ? h`<a href="/app/customers/${e.customerId}">${e.customerName}</a>` : e.customerName, h`<a href="${e.href}">${cents(e.amountCents)}</a>`,...(translated?[valuation(e)]:[])]), { empty: metric === 'collections' ? 'No recorded payments contribute to this figure.' : 'No source records contribute to this figure.' })}
      <p>Sum of contributions: ${cents(r.totalCents)}.</p>${excludedUsage(r)}</section>`, { current: '/app/billing', url })
}

export async function reportInvoicePage(env: Bindings, actor: Actor, metric: string, invoice: string, url: URL) {
  if (metric === 'tax-sources') return taxSourceDetailPage(env, actor, invoice, url)
  const r = await reportInvoice(env, actor, metric, invoice, url)
  const { unbilled } = r
  const cents = (value: number | null | undefined) => centsIn(value, r.reportingCurrency)
  const sourceTitle=r.normalized?'Subscription':r.sourceKind==='write_off'?'Tax on write-off':r.sourceKind==='write_off_recovery'?'Tax on recovery':r.sourceKind==='processor_settlement'?'Processor settlement':r.sourceKind==='processor_refund'||r.sourceKind==='invoice_refund'||r.refund?'Cash refund':r.sourceKind==='processor_payment'?'Processor payment':r.prepaid?'Prepaid credit':r.unbilled?'Unbilled usage':r.credit||r.sourceKind==='credit_note'?'Credit note':r.sourceKind==='customer_balance'?'Customer credit balance':r.payment||r.sourceKind==='payment'?'Payment':'Invoice'
  return page(`${sourceTitle} contribution`, actor, h`${tabs(url.search, actor)}<h1 class="processor-source-title">${sourceTitle} ${r.number}</h1><p class="lede">${r.title} · ${r.customerName}</p>
    <p><a href="/app/reports/${metric}${url.search}">Back to report</a> · ${r.normalized ? canRead(actor,'subscriptions') ? h`<a href="${r.normalized.subscriptionHref}">Open subscription</a>` : '' : r.processor ? h`<a href="#processor-evidence">Processor balance evidence</a>` : r.refund ? h`<a href="#refund-evidence">Refund and liability evidence</a>` : r.prepaid ? h`${r.prepaid.ledgerHref&&canRead(actor,'subscriptions')&&canRead(actor,'invoices')?h`<a href="${r.prepaid.ledgerHref}">Credit ledger source</a>`:''}` : r.historical ? h`<a href="${r.historical.href}">Original ${r.historical.provider} record</a>` : unbilled ? canRead(actor, 'subscriptions') ? h`<a href="${unbilled.subscriptionHref}">Subscription preview</a>` : '' : r.payment ? h`<a href="#payment-evidence">Payment evidence</a>` : canRead(actor, 'invoices') ? h`<a href="/app/invoices/${r.invoice?.id ?? invoice}">Open invoice</a>` : ''}</p>
    ${r.normalized ? normalizedSourceBody(r.normalized,actor,r.reportingCurrency) : ''}
    ${r.reporting?h`<section class="card"><h2>Daily USD valuation</h2><p>Original transaction ${centsIn(r.reporting.transactionAmountCents,r.nativeCurrency)}; reporting value ${cents(r.reporting.transactionReportingAmountCents)} USD.</p><p>${r.reporting.rate} USD / ${r.nativeCurrency} · ${r.reporting.rateDate} · ${r.reporting.source}</p><p>The transaction is converted once. Signed source components share those exact USD cents in source order when fractional remainders tie.</p></section>`:''}
    <section class="card"><h2>Calculation of this contribution</h2>
      ${table(['Source', 'Signed contribution$',...(r.reporting?['Original and daily rate']:[])], r.components.map(c => [c.href && opens(actor, c.href) ? h`<a href="${c.href}">${c.label}</a>` : c.label, c.href && opens(actor, c.href) ? h`<a href="${c.href}">${cents(c.amountCents)}</a>` : cents(c.amountCents),...(r.reporting?[valuation(c)]:[])]))}
      <p>Sum of these sources: <strong>${cents(r.totalCents)}</strong>.</p>${unbilledBreakdown(r, r.reportingCurrency)}
      ${metric === 'ar' ? h`<p class="hint">AR uses original charges and tax less the actual credit notes and payment allocations. Payments and credits are not spread across individual lines.</p>` : ''}</section>
      ${r.processor?h`<section class="card" id="processor-evidence"><h2>Processor balance evidence</h2><p>Stripe · ${r.processor.transactionRef} · ${r.processor.type} · ${r.processor.status}</p>
        ${table(['Recorded fact','Value'],[['Gross payment or refund',centsIn(r.processor.grossCents,r.processor.currency.toUpperCase())],['Processor fee',centsIn(r.processor.feeCents,r.processor.currency.toUpperCase())],['Processor net',centsIn(r.processor.netCents,r.processor.currency.toUpperCase())],['Occurred (UTC)',new Date(r.processor.occurredAt).toISOString()],['Available (UTC)',new Date(r.processor.availableAt).toISOString()],['Source reference',r.processor.sourceRef],['Processor account',r.processor.accountRef],['Payout reference',r.processor.payoutRef??'Not assigned']])}
        <p>${r.processor.basis==='available_net'?'This contribution is the available processor net. A payout assignment does not confirm a bank deposit.':r.processor.basis==='refund_cash'?'This contribution is the successful refund cash outflow. Fees and processor net are separate source facts.':'Collections keeps the gross received amount. Processor fees and availability do not change receipt custody.'}</p>
        ${canRead(actor,'invoices')?h`<p><a href="/app/invoices/${r.processor.invoiceId}">Source invoice</a>${canRead(actor,'payments')?h` · <a href="/app/processor-events?customer=${r.processor.customerId}">Processor events</a>`:''}</p>`:''}</section>`:''}
      ${r.refund?h`<section class="card" id="refund-evidence"><h2>Cash refund and paid liability</h2><p>Refunded ${r.refund.refundedOn}: ${cents(r.refund.cashAmountCents)}.</p>${table(['Recorded source','Amount$'],[[`Original paid purchase ${r.refund.purchase.number}`,cents(r.refund.purchase.amountCents)],[`Original receipt ${r.refund.receipt.reference} · ${r.refund.receipt.receivedOn}`,cents(r.refund.receipt.amountCents)],[`Liability credit ${r.refund.credit.number} · ${r.refund.credit.issuedOn}`,cents(r.refund.credit.amountCents)],[`Prepaid liability reversal · ${r.refund.liability.serviceDate}`,cents(r.refund.liability.amountCents)],['Revenue recognized by refund',cents(r.refund.liability.recognitionCents)]])}<p>The purchase and gross receipt retain their original amounts. The numbered credit reverses unused paid liability and creates no carried customer credit.</p></section>`:''}
      ${r.prepaid?h`<section class="card"><h2>Remaining prepaid credit</h2><p>${r.prepaid.source} · ${r.prepaid.kind==='money'?`${r.reportingCurrency??'USD'} credit`:`${r.prepaid.meterCode??'Meter'} units`} · As of ${r.prepaid.asOf}.</p><p>${r.prepaid.kind==='money'?h`Available ${cents(r.prepaid.availableN)}; recorded remaining ${cents(r.prepaid.remainingN)}.`:h`Available ${r.prepaid.availableQuantity} ${r.prepaid.unitLabel??'units'}; recorded remaining ${r.prepaid.remainingQuantity}. Unit quantities are separate from this report’s ${r.reportingCurrency??'USD'} contribution.`}</p><p>Unconsumed paid consideration ${cents(r.prepaid.liabilityCents)}.</p></section>`:''}
      ${r.historical ? h`<section class="card"><h2>Read-only source history</h2><p>${r.historical.provider} · ${r.historical.reference}. Imported history cannot be approved or issued.</p>${details(r.historical.original,'Typed source facts')}</section>` : ''}
      ${unbilled ? h`<section class="card"><h2>Current rating evidence</h2><p>This is a live calculation from recorded inputs. An issued invoice has its own immutable evidence.</p>
        ${unbilled.exceptions.length ? details({exceptions:unbilled.exceptions},'Rating exceptions') : ''}
        ${unbilled.lines.map(l => h`<section id="${l.lineId}"><h3>${l.description} · ${cents(l.amountCents)}</h3>
          ${l.kind === 'usage_correction' ? h`<p>Approved for the next invoice. The saved tax change of ${cents(typeof l.evidence.taxDeltaCents === 'number' ? l.evidence.taxDeltaCents : null)} is excluded.</p>
            ${canRead(actor, 'invoices') ? h`<a href="/app/invoices/${l.evidence.originalInvoice}">Original invoice ${l.evidence.originalNumber}</a>` : ''}
            ${can(actor, 'read') ? h`<a href="/app/usage/replay?subscription=${unbilled.subscriptionId}#correction-${l.evidence.correction}">Approved correction</a>` : ''}
            ${details(l.evidence, 'Original events and correction evidence')}`
            : h`${details(l.evidence, 'Exact line calculation')}${table(['Event','Quantity','Occurred (UTC)'],l.events.map(e=>[e.eventId,e.quantity,new Date(e.occurredAt).toISOString()]),{empty:'No usage events contribute to this line.'})}`}
        </section>`)}
        ${details(unbilled.calculation,'Rating inputs and fingerprint')}</section>` : ''}
      ${r.payment ? h`<section class="card processor-source-evidence" id="payment-evidence"><h2>Recorded payment evidence</h2><p>${r.payment.reference} · ${r.payment.receivedOn} · ${r.payment.method}</p><p>${r.payment.evidence || 'No additional evidence was recorded.'}</p><p>Unallocated money has no invoice or usage events behind it yet.</p></section>` : ''}`, { current: '/app/billing', url })
}

export async function reportLinePage(env: Bindings, actor: Actor, invoice: string, line: string, url: URL) {
  const r = await reportLine(env, actor, invoice, line)
  return page('Line evidence', actor, h`<p class="crumbs">${can(actor, 'read') ? h`<a href="/app/billing">Billing</a> · ` : ''}${canRead(actor, 'invoices') ? h`<a href="/app/invoices/${invoice}">Invoice ${r.number}</a>` : h`Invoice ${r.number}`}</p>
    <h1>Line evidence</h1><section class="card"><h2>${r.line.description}</h2>
      <p>Invoice line amount: <strong>${centsIn(r.line.amount_cents,r.currency)}</strong>. Quantity: ${quantityText(r.line.quantity)}.</p>
      <p>${r.line.evidence.rule}</p>${linePricing(r.line,r.currency)}${details(r.line.evidence, 'Saved line calculation')}</section>
    <section class="card"><h2>Usage events behind this line</h2>
      ${table(['Event', 'Quantity$', 'Occurred (UTC)'], r.events.map(e => [e.eventId, quantityText(e.quantity), new Date(e.occurredAt).toISOString()]), { empty: 'This line has no usage events. Its amount follows the saved price, dates and terms.' })}
      ${r.line.evidence.exactQuantity?h`<p>Metric ${r.line.evidence.aggregation}: exact quantity ${r.line.evidence.exactQuantity.numerator} / ${r.line.evidence.exactQuantity.denominator}; the six-place quantity above is a display. Snapshots before this period supply context only.</p>`:''}
      ${r.events.length && !r.line.evidence.exactQuantity ? h`<p>Exact event quantity: ${quantityText(r.quantity)}. ${r.line.evidence.includedQuantity ? `Included quantity: ${r.line.evidence.includedQuantity}; billable overage: ${r.line.quantity}.` : ''} The engine rates the billable quantity and rounds the line once; it does not assign rounded cents to individual events.</p>` : ''}
      ${r.relatedLines.length ? h`<p>Other metered lines on this invoice:</p><ul>${r.relatedLines.map(l => h`<li><a href="${l.href}">${l.label}</a></li>`)}</ul>` : ''}</section>
    <section class="card"><h2>Saved invoice calculation</h2><p>These are the inputs recorded when the invoice was prepared. Later usage corrections do not rewrite this evidence.</p>
      ${details(r.calculation, 'Inputs, rule version and fingerprint')}</section>`, { current: '/app/billing', url })
}
