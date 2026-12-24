import { invoiceDeliveryPolicy, invoiceDeliverySection } from './invoice-delivery'
import { billedToSection } from './bill-to'
import { voidSection } from './invoice-void'
import { automaticChargeSection } from './charge-review'
import { heldMoneySection, waitingMoneySection } from './held-money'
import { automaticCreditHint, automaticCreditSection } from './automatic-credit'
import { purseInvoiceSection } from './purse-invoices'
import { canReviewPantry } from '../ledger/pantry-sync'
import { invoicePartialSection } from './invoice-partial-payments'
import { automaticCollectionSection } from './automatic-collection'
import { invoiceAutomationSection } from './invoice-automation'
import { paymentEntryFields } from './payment-entry'
import { currencyRecord } from '../currency-rates'
import { nativeCollectionSection } from './native-collection'
import { apRejectionSection } from './ap-rejections'
// Billing: bill runs, the bill-run review
// and one invoice with its lines, calculation evidence, credits and payments.
import { metadataLink } from './metadata'
import { creditApprovals } from './credit-approvals'
import { takenBackSection } from './money-taken-back'
import { refundCreditSection } from './refund-credits'
import { writeOffSection } from './write-offs'
import { aboveTwoPersonLimit, supportLimitCents } from '../credit-policy'
import { notesSection } from './notes'
import { disputeHref, invoiceDisputeRecords } from '../invoice-dispute-records'
import type { Bindings } from '../../auth.server'
import { can, canRead, type Actor } from '../actor'
import { DEBIT_HOLD } from '../staged-usage'
import { automaticCreditCustomers } from '../balance'
import { keptApart } from '../kept-apart'
import { invoiceDetail, runDetail, runs } from '../billruns'
import { monthToBill } from '../bill-run-month'
import { business } from '../business'
import { clockInstant } from '../clock'
import { addDays, formatDate, formatInstant, formatPeriod, isMonth, localDate, today } from '../dates'
import { invoiceAutomation, invoicePreviewHour, upcomingInvoicePreviews } from '../invoice-automation'
import { money, plainMoney, quantityText } from '../decimal'
import { payments } from '../receivables'
import { cents, cents as importedCents, check, details, field, form, h, marker, hidden, page, select, table, tag, who, type Html } from './html'
import { personName } from './shell'
import { linePricing } from './pricing'
import { providerKey } from '../live-payment-links'
import { one, parseJson, type Row } from '../core'

import { customerTaxLines, taxHeading, valueAddedTax } from '../invoice-tax-facts'
import { customerText } from '../locale'
import { OUTSIDE_CARD } from '../card-payments'
import { companyDetails, draftPaymentNote, PAYMENT_DETAILS_PATH } from '../way-to-pay'

/** The customer's US state when the bill was issued. It decides nothing outside US sales tax, so there a missing one is left out. */
const taxDestination = (state: string | null, tax: Row | undefined) => state || (tax?.mode === 'flat_rate' && !valueAddedTax(tax))
  ? h`<div><dt>Tax destination at issue</dt><dd>${state ?? h`Not recorded<span class="sub">No US state was confirmed for this customer.</span>`}</dd></div>` : ''
const taxNumbers = (tax: Row | undefined) => customerTaxLines(tax, customerText('en').t).map(line => h`<p>${line}</p>`)
export const monthName = (period: string) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(new Date(`${period}-01T00:00:00Z`))
const debitHeld = (invoice: Row) => invoice.exceptions.some((e: Row) => e.code === DEBIT_HOLD.code)
const statusLabel = (status: string, exceptions = 0) => status === 'draft' && exceptions ? 'Needs review' : ({ draft: 'Draft', approved: 'Approved', issued: 'Issued', shadow: 'Shadow', discarded: 'Discarded', finalised: 'Finalized' } as Record<string, string>)[status] ?? status
const EXCEPTION_TITLES: Record<string, string> = { [DEBIT_HOLD.code]: 'Voided usage debit on hold', po_required: 'Purchase order required', exemption_certificate: 'Exemption certificate needs review', usage_reconciliation: 'Source usage does not reconcile', missing_usage: 'Missing usage', large_change: 'Large change', incumbent_mismatch: 'Previous biller mismatch', unrated_usage: 'Unrated usage', no_billing_email: 'No billing email', tax_undeclared: 'Tax not declared', negative_total: 'Credits exceed charges' }

export async function billingPage(env: Bindings, actor: Actor, url: URL) {
  const b = (await business(env))!
  const list = await runs(env, actor)
  const policy = await invoiceAutomation(env)
  const previews = await upcomingInvoicePreviews(env, b, policy)
  const credit = canRead(actor, 'payments') ? await automaticCreditCustomers(env, previews.flatMap(preview => preview.entries)) : []
  const asked = url.searchParams.get('period'), month = isMonth(asked) ? asked : await monthToBill(env, today(b.timezone, clockInstant(env)))
  return page('Billing', actor, h`<h1>Billing</h1><p><a href="/app/planned-bills">Planned bills</a> · <a href="/app/revenue">Revenue schedules</a> · <a href="/app/reports/mrr">MRR report</a> · <a href="/app/reports/billings">Billings report</a> · <a href="/app/reports/ar">AR report</a></p>
    ${can(actor, 'records') ? h`<section class="card" aria-labelledby="prepare"><h2 id="prepare">Prepare a bill run</h2><p class="hint">Legacy monthly subscriptions use completed periods starting in the selected month. Interval plans use the service components due in that month, including advance fees and completed usage separately. A person approves and finalizes manual runs; a separately confirmed automatic policy may issue clean drafts. Preparing again replaces the draft. If a later bill already includes the usage, check the earlier fee and tax separately. Keep unresolved accounts out of automatic billing, bulk approvals and collection.</p>
      ${form('billrun.prepare', '/app/billing/{id}', field('Month', 'period', { type: 'month', value: month }), 'Prepare draft', { layout: 'row-form' })}</section>` : ''}
    ${policy.enabled ? h`<section class="card" aria-labelledby="evening-preview">
      <h2 id="evening-preview">Evening bill run preview</h2>
      ${previews.length ? h`<p class="hint">These estimates reflect the records at preview time. Update customer details or <a href="/app/usage">check usage</a> before issue. Nectar rates the run again at issue time.</p>
        ${automaticCreditHint(credit)}
        ${previews.map(preview => h`<h3>Scheduled for ${formatDate(preview.day)} at ${String(policy.hour).padStart(2,'0')}:00 (${b.timezone})</h3>
          <p>Previewed ${formatInstant(preview.createdAt, b.timezone)} · ${preview.entries.length} expected · ${preview.entries.filter(entry => entry.exceptions.length).length} need review</p>
          ${table(['Customer', 'Service period', 'Estimated total$', 'Review'], preview.entries.map(entry => [
            canRead(actor, 'customers') ? h`<a href="/app/customers/${entry.customer_id}${can(actor, 'records') ? '#edit' : ''}">${entry.customer_name}</a>` : entry.customer_name,
            formatPeriod(entry.period_start, entry.period_end), cents(entry.total_cents, entry.currency),
            entry.exceptions.length ? entry.exceptions.map(code => EXCEPTION_TITLES[code] ?? code.replaceAll('_', ' ')).join(' · ') : 'No exceptions found',
          ]), { empty: 'No live invoices are expected.' })}`)}` : h`<p>Nectar prepares the next preview from ${invoicePreviewHour(policy.hour)}:00 in ${b.timezone}.</p>`}
    </section>` : ''}
    ${await invoiceAutomationSection(env,actor,policy)}
    ${await invoiceDeliveryPolicy(env,actor)}
    <section class="card" aria-labelledby="runs"><h2 id="runs">Bill runs</h2>${table(['Month', 'Status', 'Invoices$', 'Total$', 'Prepared'], list.map((r: any) => [h`<a href="/app/billing/${r.id}">${r.kind === 'manual' ? 'Standalone · ' : ''}${monthName(r.period)}</a>`, r.status === 'draft' && !r.summary.invoices && !r.summary.shadow ? 'Nothing to bill yet' : tag(statusLabel(r.status)), h`<a href="/app/billing/${r.id}#drafts">${r.summary.invoices ?? 0}</a>`, h`<a href="/app/billing/${r.id}#drafts">${r.summary.currency==='mixed'?'Separate currency totals':cents(r.summary.totals?.total??0,r.summary.currency??'USD')}</a>`, formatDate(localDate(r.created_at, b.timezone))]), { empty: 'No bill runs yet. Prepare the first one above: a plan billed ahead in the month its period starts, a monthly plan once its period has ended.', lead: true })}</section>`, { current: '/app/billing', url })
}

/** A bill in advance waits for its own day; any other waits for the end of its period. */
function notDrafted(open: Row[]) {
  const line = (rows: Row[], why: string, day: (row: Row) => string) => rows.length
    ? h`<p class="hint">${why}, so not drafted: ${rows.map(row => `${row.customer} (${day(row)})`).join(', ')}.</p>` : ''
  const mine = open.filter(row => !row.shadow), waiting = open.length - mine.length
  return h`${line(mine.filter(row => row.dueDate), 'Not due yet', row => `due ${formatDate(row.dueDate)}`)}
      ${line(mine.filter(row => !row.dueDate), 'Not yet ended', row => `ends ${formatDate(addDays(row.periodEnd, -1))}`)}
      ${waiting ? h`<p class="hint">Not started here: ${waiting} moved-in subscription${waiting === 1 ? '' : 's'}. The previous biller bills ${waiting === 1 ? 'it' : 'them'}, and Nectar only compares, until the owner starts ${waiting === 1 ? 'it' : 'them'} on <a href="/app/import#shadow">Move in</a>.</p>` : ''}`
}

export async function runPage(env: Bindings, actor: Actor, id: string, url: URL) {
  const run = await runDetail(env, actor, id), { timezone: zone } = (await business(env))!
  const s = run.summary as any
  const cents=(value:number|null|undefined)=>value===null||value===undefined?'—':money(value,s.currency??'USD')
  const live = run.invoices.filter((i: any) => i.status !== 'shadow' && i.status !== 'discarded')
  const shadow = run.invoices.filter((i: any) => i.status === 'shadow')
  // A large run is issued over several requests: whatever still waits must not look done.
  const [issued, approved] = ['issued', 'approved'].map(status => live.filter((i: any) => i.status === status && !debitHeld(i)).length)
  const exceptions = run.invoices.flatMap((i: any) => i.exceptions.map((e: any) => ({ ...e, invoice: i })))
  const approver = actor.kind === 'member' && can(actor, 'approve')
  // With a Stripe key an invoice can be charged or paid on its own page, so only a company without one is told here.
  const silent = run.status === 'draft' && approver && live.length > 0 && !live.some(debitHeld) && providerKey(env) === 'missing' && !companyDetails((await business(env))!)
  const previous = s.totals&&s.previous?.totals&&(s.currency??'USD')===(s.previous.currency??'USD') ? s.totals.total-s.previous.totals.total : null
  const actions = run.status === 'draft' && approver && live.some((i: Row) => !debitHeld(i) && ['draft', 'approved'].includes(i.status)) ? h`<div class="actions">
      ${form('invoice.approve', `/app/billing/${run.id}`, h`${hidden('run', run.id)}${exceptions.length ? check('I reviewed the exceptions', 'acknowledge') : ''}`, exceptions.length ? 'Approve reviewed drafts' : 'Approve clean drafts', { primary: true })}
      ${form('invoice.finalise', `/app/billing/${run.id}`, h`${hidden('run', run.id)}${field('Invoice date (default today)', 'issue_date', { type: 'date', required: false })}`, 'Finalize approved', { secondary: true })}</div>` : ''
  const row = (i: any): unknown[] => [h`<a href="/app/invoices/${i.id}">${i.customer_name}</a><span class="sub">${i.external_id}${i.number ? ` · ${i.number}` : ''}</span>`, formatPeriod(i.period_start, i.period_end), h`<a href="/app/invoices/${i.id}#lines">${importedCents(i.subtotal_cents,i.currency)}</a>`, h`<a href="/app/invoices/${i.id}#lines">${importedCents(i.tax_cents,i.currency)}</a>`, h`<a href="/app/invoices/${i.id}#lines">${importedCents(i.total_cents,i.currency)}</a>`,
    i.comparison.previous ? h`<span class="delta"><span class="arrow">${i.comparison.previous.deltaCents >= 0 ? '↑' : '↓'}</span>${money(Math.abs(i.comparison.previous.deltaCents),i.currency)}</span>` : h`<span class="sub">first invoice</span>`, tag(debitHeld(i) ? 'On hold' : statusLabel(i.status, i.exceptions.length)), h`<a class="go" href="/app/invoices/${i.id}">Review →</a>`]
  const title = `${monthName(run.period)} ${run.kind === 'manual' ? 'standalone invoice' : 'bill run'}`
  return page(title, actor, h`<div class="title-row"><h1>${title}</h1>${tag(statusLabel(run.status))}</div>
    <p class="sub">Prepared ${formatDate(localDate(run.created_at, zone))} by ${who(actor, run.created_by)}</p>
    ${s.currency==='mixed'?details(s.totalsByCurrency,'Totals by billing currency'):''}<section class="card figures-card"><dl class="figures">
      <div><dt>Invoices</dt><dd><a href="#drafts">${s.invoices}</a></dd></div><div><dt>Subtotal</dt><dd><a href="#drafts">${cents(s.totals?.subtotal)}</a></dd></div><div><dt>Tax</dt><dd><a href="#drafts">${cents(s.totals?.tax)}</a></dd></div><div><dt>Total</dt><dd><a href="#drafts">${cents(s.totals?.total)}</a></dd></div>
      <div><dt>${s.previous ? h`<a href="/app/billing/${s.previous.run}">vs ${monthName(s.previous.period)}</a>` : 'Previous run'}</dt><dd class="delta">${previous === null ? '—' : h`<span class="arrow">${previous >= 0 ? '↑' : '↓'}</span>${previous >= 0 ? '+' : '−'}${money(Math.abs(previous),s.currency??'USD')}${s.previous.totals?.total ? h`<span class="sub">${(Math.abs(previous) * 100 / s.previous.totals?.total).toFixed(1)}% change</span>` : ''}`}</dd></div></dl></section>
    <section class="card exceptions" aria-labelledby="exc"><div class="card-head"><h2 id="exc">Exceptions</h2>${exceptions.length ? h`<span class="count">${exceptions.length} item${exceptions.length === 1 ? '' : 's'}</span>` : ''}</div>
      ${exceptions.length ? h`<ul>${exceptions.map((e: any) => h`<li class="exception${[DEBIT_HOLD.code, 'tax_undeclared', 'exemption_certificate', 'negative_total', 'usage_reconciliation'].includes(e.code) ? ' blocking' : ''}">${marker('alert')}<strong>${EXCEPTION_TITLES[e.code] ?? e.code}</strong><span><b>${e.invoice.customer_name}:</b> ${e.message}</span><a href="/app/invoices/${e.invoice.id}">View →</a></li>`)}</ul>` : h`<p class="empty">No exceptions. Every draft rated cleanly.</p>`}
      ${notDrafted(s.open ?? [])}
      ${s.skipped?.length ? h`<p class="hint">Skipped: ${s.skipped.map((o: any) => `${o.customer} — ${o.reason}`).join('; ')}.</p>` : ''}</section>
    <section class="card" aria-labelledby="drafts"><div class="card-head"><h2 id="drafts">${run.status === 'draft' ? 'Draft invoices' : 'Invoices'} (${live.length})</h2><div class="toolbar">${actions}${can(actor, 'export') ? h`<a class="download" href="/app/billing/${run.id}.json">Download bill run (JSON)</a>` : ''}</div></div>
      ${run.status === 'draft' && issued && approved ? h`<p class="flash error" role="alert">${marker('alert')}<span>${issued} of these invoices are issued. ${approved} approved ${approved === 1 ? 'one is' : 'ones are'} not: nobody has received or can pay ${approved === 1 ? 'it' : 'them'} yet.${approver ? ` Press “Finalize approved” to issue ${approved === 1 ? 'it' : 'them'}.` : ''}</span></p>` : ''}
      ${silent ? h`<p class="hint">These invoices do not say how to pay them, because the company has saved no <a href="${PAYMENT_DETAILS_PATH}">payment details</a>. The owner can add them; then prepare the run again. Approve them as they are if customers already know how to pay.</p>` : ''}
      ${automaticCreditHint(run.automaticCredit, customer => { const bill = live.find((i: Row) => i.customer_id === customer && ['draft', 'approved'].includes(i.status)); return bill && `/app/invoices/${bill.id}#automatic-credit` })}
      ${table(['Customer', 'Period', 'Subtotal$', 'Tax$', 'Total$', 'Change vs last$', 'Status', ''], live.map(row), { empty: 'No invoices in this run.' })}</section>
    ${shadow.length ? h`<section class="card" aria-labelledby="shadow"><h2 id="shadow">Shadow drafts (${shadow.length})</h2><p class="hint">Moved-in subscriptions, rated for comparison with the previous biller. They cannot be approved until the owner adopts the subscription.</p>
      ${table(['Customer', 'Period', 'Subtotal$', 'Previous biller$', 'Agrees'], shadow.map((i: any) => [h`<a href="/app/invoices/${i.id}">${i.customer_name}</a>`, formatPeriod(i.period_start, i.period_end), importedCents(i.subtotal_cents,i.currency), i.comparison.incumbent?.found ? importedCents(i.comparison.incumbent.incumbentSubtotalCents,i.currency) : '—', tag(i.comparison.incumbent?.found ? (i.comparison.incumbent.reconciled ? 'Reconciled' : 'Not reconciled') : 'No Stripe invoice')]))}</section>` : ''}
    ${details({ Run: run.id, 'Rating rules': run.calc_version, Cutoff: new Date(run.cutoff_at).toISOString(), 'Finalized by': personName(actor, run.finalised_by) })}`, { current: '/app/billing', url })
}

// Lines read plan, seats, usage, then adjustments; each shows its rule under it,
// and its own dates when they differ from the invoice's period.
const LINE_ORDER: Record<string, number> = { flat: 0, seat: 1, usage: 2, late_usage: 2, trial_usage: 2, discount: 3, credit: 4, trial: 5 }
const lineTable = (lines: any[], period: { start: string; end: string }, invoice: string | null,currency='USD'): Html => table(['Charge', 'Quantity$', 'Unit$', 'Amount$', ''], [...lines].sort((a, b) => (LINE_ORDER[a.kind] ?? 6) - (LINE_ORDER[b.kind] ?? 6)).map(line => [h`${invoice ? h`<a href="/app/invoices/${invoice}/lines/${line.id}">${line.description}</a>` : line.description}${line.period_start !== period.start || line.period_end !== period.end ? h`<span class="sub">${formatPeriod(line.period_start, line.period_end)}</span>` : ''}${line.evidence?.rule ? h`<span class="line-rule">Rule: ${line.evidence.rule}.</span>` : ''}${linePricing(line,currency)}`, quantityText(line.quantity), line.unit_amount ? `${currency==='USD'?'$':currency+' '}${line.unit_amount}` : '', cents(line.amount_cents,currency), details({ Rule: line.evidence.rule, ...Object.fromEntries(Object.entries(line.evidence).filter(([key]) => key !== 'rule')) })]), { lines: true })

export async function invoicePage(env: Bindings, actor: Actor, id: string, url: URL) {
  const original=await invoiceDetail(env, actor, id), { timezone: zone } = (await business(env))!
  const i=await currencyRecord(env,original,original.total_cents,original.issue_date??original.period_start)
  const cents=(value:number|null|undefined)=>value===null||value===undefined?'—':money(value,i.currency)
  const approver = actor.kind === 'member' && can(actor, 'approve')
  const held = debitHeld(i)
  const unallocated = i.status === 'issued' && can(actor, 'receivables') && canRead(actor, 'payments') ? (await payments(env, actor, i.customer_id)).filter((p: any) => p.currency === i.currency && p.unallocated_cents > 0 && !p.remittance_id) : []
  // Money this customer already paid that is on no bill, while this one still asks for some.
  const separate = new Set(i.heldMoney?.sources.filter((source: Row) => source.kept_apart_by).map((source: Row) => source.id))
  // Only a person with approval puts a payment on a bill it was kept apart from.
  const decided = unallocated.length && !approver ? await keptApart(env, i.id) : null, pays = unallocated.filter((p: any) => !decided?.has(p.id))
  const credit = i.balanceCents > 0 ? pays.reduce((sum: number, p: any) => sum + p.unallocated_cents, 0) : 0
  const title = i.number ? `Invoice ${i.number}` : i.status === 'shadow' ? 'Shadow draft' : 'Draft invoice'
  const incumbent = i.comparison.incumbent
  const payNote = i.status === 'draft' ? draftPaymentNote(i.calculation.inputs?.invoiceContent, i.total_cents ?? 0) : null
  const entity = i.status === 'issued' ? parseJson<Row>(i.billing_route_json, {}) : i.calculation.inputs?.invoiceContent?.billingEntity?.route
  return page(title, actor, h`<p class="crumbs">${can(actor, 'read') ? h`<a href="/app/billing/${i.bill_run_id}">Bill run</a> · ` : ''}<a href="/app/customers/${i.customer_id}">${i.customer_name}</a></p>
    <div class="title-row"><h1>${title}</h1>${tag(held ? 'On hold' : i.voidedBy ? 'Voided' : i.paidInFull ? 'Paid' : statusLabel(i.status, i.status === 'draft' ? i.exceptions.length : 0))}</div><p>${metadataLink('invoice',i.id)}</p><p>Invoice currency: ${i.currency}. ${canRead(actor,'reports')?h`<a href="/app/reports/currency">Daily-rate USD reporting</a>`:''}</p>${i.currency!=='USD'?details({transactionAmount:money(i.total_cents,i.currency),usdReporting:i.reporting},'Recorded USD reporting value'):''}
    ${i.status === 'issued' ? h`<p>${[i.retainedFinancial || !canRead(actor, 'payments') ? null : h`<a href="/app/invoices/${i.id}.pdf">Download the bill (PDF)</a>`, canRead(actor, 'customers') ? h`<a href="/app/answers?customer=${i.customer_id}&invoice=${i.id}">Ask about this invoice</a>` : null,
      i.subscription_id && can(actor, 'read') ? h`<a href="/app/usage/replay?subscription=${i.subscription_id}&period=${i.period_start.slice(0,7)}">Preview usage correction</a>` : null,
      canRead(actor, 'reports') ? h`<a href="/app/revenue/${i.id}">Revenue schedule</a>` : null,
      canReviewPantry(actor) && i.currency === 'USD' && !i.billing_entity_id && !i.retainedFinancial && !i.lines.some((line: Row) => line.kind === 'prepaid_purchase') ? h`<a href="/app/pantry?invoice=${i.id}">Pantry sync</a>` : null].filter(Boolean).map((link, index) => h`${index ? ' · ' : ''}${link}`)}</p>` : ''}
    ${await purseInvoiceSection(env, actor, i)}
    ${i.voidedBy ? h`<section class="card" aria-label="Voided invoice"><h2>Voided by credit ${i.voidedBy.number}</h2><p>The original invoice is preserved. <a href="/app/invoices/${i.voidedBy.void_replacement_id}">Open replacement invoice</a></p></section>` : ''}
    ${i.refunds?.length ? h`<section class="card"><h2>Invoice refunds</h2>${table(['Destination','Amount$','Status','Reference'],i.refunds.map((r:Row)=>[r.paymentReturn?`Returned ${formatDate(r.paymentReturn.returnedOn)}`:r.destination==='balance'?'Customer balance':'Original card',cents(r.amountCents),r.delivery==='failed'&&r.status==='completed'?'Completed, then failed at the processor':r.status,r.refundRef??r.paymentReturn?.reference??'—']))}${approver?i.refunds.filter((r:Row)=>r.paymentReturn&&r.status==='pending'&&r.preparedBy!==actor.id).map((r:Row)=>form('payment.return',`/app/invoices/${i.id}`,hidden('refund',r.id),`Approve return of ${cents(r.amountCents)}`)):''}</section>` : ''}
    ${await takenBackSection(env,actor,i)}
    ${await refundCreditSection(env,actor,i)}
    ${returnPaymentSection(i,actor)}
    ${i.reissuedFrom ? h`<p>Replacement for <a href="/app/invoices/${i.reissuedFrom.invoice}">the original invoice</a>. The original service and credit evidence are preserved.</p>` : ''}
    ${i.retainedFinancial ? h`<section class="card"><h2>Retained invoice facts</h2><p>Personal information has been erased.</p><p>Required financial custody until ${i.retainedFinancial.retain_until}.</p></section>` : ''}
    <section class="card summary"><dl class="figures"><div><dt>Customer</dt><dd>${i.customer_name}<span class="sub">${i.external_id}</span></dd></div><div><dt>Period</dt><dd>${formatPeriod(i.period_start, i.period_end)}</dd></div>
      ${i.issue_date ? h`<div><dt>Issued</dt><dd>${formatDate(i.issue_date)}</dd></div><div><dt>Due</dt><dd>${formatDate(i.due_date)}</dd></div>` : ''}
      ${i.status === 'issued' ? taxDestination(i.tax_destination_state, i.calculation.tax) : ''}
      <div><dt>Total</dt><dd class="money">${importedCents(i.total_cents,i.currency)}</dd></div>${i.status === 'issued' ? h`<div><dt>Owed</dt><dd class="money">${cents(i.balanceCents)}</dd></div>` : ''}</dl></section>
    ${entity?.entityId ? h`<section class="card" aria-labelledby="billing-entity"><h2 id="billing-entity">Billing entity</h2>${table(['Field', 'Value'], [['Legal name', entity.legalName], ['Address', entity.address], ['EIN', entity.ein]])}</section>` : ''}
    ${i.exceptions.length ? h`<section class="card exceptions" aria-labelledby="exc"><div class="card-head"><h2 id="exc">Exceptions</h2><span class="count">${i.exceptions.length} item${i.exceptions.length === 1 ? '' : 's'}</span></div><ul>${i.exceptions.map((e: any) => h`<li class="exception">${marker('alert')}<strong>${EXCEPTION_TITLES[e.code] ?? e.code}</strong><span>${e.message}</span></li>`)}</ul></section>` : ''}
    ${i.calculation.inputs?.consolidation?h`<section class="card"><h2>Division subtotals</h2>${table(['Division','Subtotal$','Tax$','Total$'],i.calculation.inputs.consolidation.sections.map((s:Row)=>[s.name,cents(s.subtotalCents),cents(s.taxCents),cents(s.totalCents)]))}</section>`:''}
    <section class="card" aria-labelledby="lines"><h2 id="lines">Charges</h2>${i.calculation.inputs?.consolidation?i.calculation.inputs.consolidation.sections.map((s:Row)=>h`<h3>${s.name}</h3>${lineTable(i.lines.filter((l:Row)=>l.evidence.hierarchy?.child===s.customer),{start:i.period_start,end:i.period_end},i.status==='issued'?i.id:null)}<p>Division subtotal ${cents(s.subtotalCents)} · Tax ${cents(s.taxCents)} · Total ${cents(s.totalCents)}</p>`):lineTable(i.lines, { start: i.period_start, end: i.period_end }, i.status === 'issued' ? i.id : null,i.currency)}
      <dl class="totals"><div><dt>Subtotal</dt><dd>${importedCents(i.subtotal_cents,i.currency)}</dd></div><div><dt>${taxHeading(i.calculation.tax)}</dt><dd>${importedCents(i.tax_cents,i.currency)}</dd></div><div class="grand"><dt>Total</dt><dd>${importedCents(i.total_cents,i.currency)}</dd></div></dl>
      ${taxNumbers(i.calculation.tax)}<p class="hint">Tax: ${i.calculation.tax?.rule ?? ''}.</p></section>
    ${i.comparison.previous || incumbent?.found || incumbent?.source === 'chargebee' ? h`<section class="card" aria-labelledby="cmp"><h2 id="cmp">Comparison</h2>
      ${i.comparison.previous ? h`<p>Previous invoice ${i.comparison.previous.number}: subtotal ${cents(i.comparison.previous.subtotalCents)}; change ${cents(i.comparison.previous.deltaCents)}.</p>` : ''}
      ${incumbent?.found ? h`<p>${incumbent.source === 'chargebee' ? 'Chargebee' : 'Previous biller'} (${incumbent.invoices.join(', ')}): ${incumbent.source === 'chargebee'
        ? (incumbent.reconciled ? 'agrees on every line and the invoice total.' : 'differs; review the lines, tax and total below.')
        : (incumbent.reconciled ? 'agrees on every price.' : 'differs; reconcile each price below.')}${incumbent.oneTimeCents ? ` One-time charges of ${cents(incumbent.oneTimeCents)} on that invoice do not renew and are left out here.` : ''}</p>
        ${table(['Price', 'Nectar$', incumbent.source === 'chargebee' ? 'Chargebee$' : 'Previous biller$', 'Difference$', ...(incumbent.source === 'chargebee' ? ['Line match'] : [])],
          incumbent.rows.map((r: any) => [r.price, cents(r.nectarCents), cents(r.incumbentCents), cents(r.nectarCents - r.incumbentCents),
            ...(incumbent.source === 'chargebee' ? [r.matches ? 'Agrees' : r.differences?.join(', ') || 'Differs'] : [])]))}
        ${incumbent.source === 'chargebee' ? table(['Amount', 'Nectar$', 'Chargebee$', 'Difference$'], [
          ['Tax', cents(i.tax_cents), cents(incumbent.incumbentTaxCents), cents(i.tax_cents - incumbent.incumbentTaxCents)],
          ['Total', cents(i.total_cents), cents(incumbent.incumbentTotalCents), cents(i.total_cents - incumbent.incumbentTotalCents)],
        ]) : incumbent.incumbentTaxCents !== undefined && incumbent.incumbentTaxCents !== incumbent.nectarTaxCents ? h`<p>Tax differs: Nectar ${cents(incumbent.nectarTaxCents)}, previous biller ${cents(incumbent.incumbentTaxCents)}.</p>` : ''}` : incumbent?.source === 'chargebee' ? h`<p>No single comparable Chargebee invoice was captured for this period.</p>` : ''}</section>` : ''}
    ${i.calculation.inputs?.invoiceContent ? h`<section class="card" aria-labelledby="invoice-content"><h2 id="invoice-content">Invoice terms and fields</h2>${table(['Field','Value'], Object.entries({ 'Payment terms': i.calculation.inputs.dueDate ? `Due ${i.calculation.inputs.dueDate}` : `Net ${i.calculation.inputs.invoiceContent.paymentTermsDays}`, 'Purchase order': i.calculation.inputs.invoiceContent.poNumber || (i.calculation.inputs.invoiceContent.poRequired ? 'Required; missing' : 'Not required'), Memo: i.calculation.inputs.invoiceContent.memo, 'Customer usage detail': i.calculation.inputs.invoiceContent.hideUsageDetail ? 'Hidden' : 'Shown', 'Invoice color': i.calculation.inputs.invoiceContent.branding?.color ?? '', Footer: i.calculation.inputs.invoiceContent.branding?.footer ?? '', 'How to pay': i.status === 'issued' && i.balanceCents === 0 ? 'Nothing left to pay' : i.calculation.inputs.invoiceContent.branding?.remitTo || 'No payment details on this invoice', ...i.calculation.inputs.invoiceContent.customFields }).map(([key,value]) => [key, String(value)]))}</section>` : ''}
    ${held && can(actor, 'read') ? h`<p><a href="/app/usage/replay?subscription=${i.subscription_id}">Review the unissued debit and earlier void</a></p>` : ''}
    ${!held&&['draft','approved'].includes(i.status)&&i.calculation.inputs?.usageCorrection&&can(actor,'records')?h`<section class="card"><h2>Refresh correcting invoice</h2><p>If invoice terms or available carried credits changed, create a fresh draft for review. The approved usage correction and its customer message stay fixed.</p>${form('invoice.correction.refresh','/app/invoices/{id}',hidden('invoice',i.id),'Prepare fresh correcting draft',{secondary:true})}</section>`:''}
    ${i.status !== 'issued' && !held ? waitingMoneySection(i, actor) : ''}
    ${automaticCreditSection(i)}
    ${i.status === 'draft' && !held && approver ? h`<section class="card" aria-labelledby="decide"><h2 id="decide">Approve</h2><p class="hint">Approval names these exact inputs. If usage, prices, contract terms or tax change before finalizing, the approval no longer holds.</p>${payNote ? h`<p>${payNote} <a href="${PAYMENT_DETAILS_PATH}">Payment details</a></p>` : ''}
      ${form('invoice.approve', `/app/invoices/${i.id}`, h`${hidden('invoice', i.id)}${i.exceptions.length ? check('I reviewed the exceptions above', 'acknowledge') : ''}`, 'Approve this invoice', { primary: true })}</section>` : ''}
    ${i.status === 'approved' && !held && approver ? h`<section class="card"><h2>Finalize</h2>${form('invoice.finalise', `/app/invoices/${i.id}`, h`${hidden('invoice', i.id)}${field('Invoice date (default today)', 'issue_date', { type: 'date', required: false, hint: 'Any day from the service date for standalone work, or the saved billing due date, up to today.' })}`, 'Number and issue this invoice', { layout: 'row-form' })}</section>` : ''}
    ${i.status === 'issued' ? h`<section class="card" aria-labelledby="recv"><h2 id="recv">${canRead(actor,'payments')?'Credits and payments':'Credits'}</h2>
      ${table(['Credit note', 'Reason', 'Face amount$', 'Applied here$'], i.credits.map((c: any) => [h`<span id="credit-${c.id}">${c.number}</span> ${metadataLink('credit-note',c.id)}`, c.reason, h`${cents(c.amount_cents)}${c.subtotal_cents===null||c.tax_cents===null?'':h`<span class="sub">${cents(c.subtotal_cents)} before tax · ${cents(c.tax_cents)} tax</span>`}`, cents(c.applied_cents??c.amount_cents)]), { empty: 'No credit notes.' })}
      ${table(['Carried correction credit','Applied$'],i.carriedApplications.map((a:any)=>[a.number,cents(a.amount_cents)]),{empty:'No carried correction credit applied.'})}
      ${canRead(actor,'payments')?h`${table(['Payment', 'Received', 'Allocated$'], i.allocations.map((a: any) => [a.arrived ? h`${a.reference}<span class="sub">${importedCents(a.arrived.amount, a.arrived.currency)} arrived at the bank</span>` : a.evidence.startsWith(OUTSIDE_CARD) ? h`${a.reference}<span class="sub">${a.evidence}</span>` : a.reference,formatDate(a.received_on), cents(a.amount_cents)]), { empty: 'No payments allocated.' })}${i.paymentMoves.length ? table(['Payment moved away', 'Amount$', 'Now on', 'Moved'], i.paymentMoves.map((m: any) => [m.reference, cents(m.amount_cents), `${m.now_on ?? 'Credit'}${m.changed_customer ? ` (${m.to_customer})` : ''}`, formatDate(localDate(m.moved_at, zone))])) : ''}<p class="hint">Uploaded remittance funds are reviewed and confirmed on <a href="/app/receivables#remittances">Receivables</a>.</p>`:''}
      <p>Invoiced ${importedCents(i.total_cents,i.currency)} = credited ${cents(i.creditedCents)} + paid ${cents(i.paidCents)}${i.writtenOffCents ? ` + written off ${cents(i.writtenOffCents)}` : ''} + owed ${cents(i.balanceCents)}.</p>
      ${heldMoneySection(i, actor)}
      ${credit ? h`<p>${i.customer_name} already paid ${cents(credit)} that is on no bill. ${approver && i.heldCreditCents > 0 ? 'To use one payment, or a part of it, choose it here instead.' : 'Put it on this bill here.'} No credit note is needed.</p>${form('payment.allocate', `/app/invoices/${i.id}`, h`${hidden('invoice', i.id)}${hidden('held', i.heldMoney.basis)}${select('Payment', 'payment', pays.map((p: any) => ({ value: p.id, label: `${p.reference}: ${cents(p.unallocated_cents)}${separate.has(p.id) ? ' kept apart from this bill' : ' of credit'}` })), pays[0].id)}${field(`Amount (${i.currency==='USD'?'$':i.currency})`, 'amount', { value: pays.length === 1 && !separate.has(pays[0].id) ? plainMoney(Math.min(credit, i.balanceCents)) : '' })}`, 'Use this customer’s credit', { layout: 'columns', secondary: true })}` : ''}
      ${approver && i.balanceCents > 0 && (i.currency === 'USD' || !aboveTwoPersonLimit(i.creditPolicy, 1, i.currency)) ? form('credit.issue', `/app/invoices/${i.id}`, h`${hidden('invoice', i.id)}${field(`Credit amount (${i.currency==='USD'?'$':i.currency})`, 'amount', { hint: `A credit note lowers this bill for good.${i.heldCreditCents > 0 ? ' It does not use the credit held above.' : ''}` })}${field('Reason', 'reason')}`, 'Issue credit note', { layout: 'columns', secondary: true }) : ''}
      ${!approver && actor.kind === 'member' && can(actor, 'credits.limited') && i.currency === 'USD' && i.status === 'issued' && i.balanceCents > 0 ? form('credit.issue', `/app/invoices/${i.id}`, h`${hidden('invoice', i.id)}${field('Credit amount ($)', 'amount', { hint: `You may credit this customer up to ${money(supportLimitCents(i.creditPolicy))} in 24 hours, the limit the owner set. So far: ${money(i.givenLastDayCents)}.` })}${field('Reason', 'reason')}`, 'Issue support credit', { layout: 'columns', secondary: true }) : ''}
      ${i.allocations.length && can(actor, 'receivables') ? form('payment.move', '/app/invoices/{id}', h`${hidden('from', i.id)}${select('Payment', 'payment', i.allocations.map((a: any) => ({ value: a.payment_id, label: `${a.reference} — ${cents(a.amount_cents)}` })), i.allocations[0].payment_id)}${field('Right invoice number', 'invoice')}${field('Reason', 'reason')}`, 'Move payment', { layout: 'columns', secondary: true }) : ''}</section>` : ''}
    ${i.currency !== 'USD' && i.status === 'issued' && i.balanceCents > 0 && !i.retainedFinancial && can(actor, 'receivables') ? h`<section class="card"><h2>Record payment</h2><p>Record ${i.currency} received outside Nectar, then allocate the payment to this invoice.</p>
      ${form('payment.record', `/app/invoices/${i.id}`, h`${hidden('customer', i.customer_id)}${hidden('currency', i.currency)}${paymentEntryFields(i.currency)}`, 'Record payment', { layout: 'columns' })}</section>` : ''}
    ${billedToSection(actor, i)}
    ${invoiceDeliverySection(env,actor,original)}
    ${automaticChargeSection(i, actor)}
    ${i.currency === 'USD' ? await automaticCollectionSection(env, actor, i) : ''}
    ${await nativeCollectionSection(env, actor, i)}
    ${i.currency === 'USD' ? await invoicePartialSection(env, actor, i) : ''}
    ${await apRejectionSection(env, actor, i, url.searchParams.get('ap_rejection'))}
    ${voidSection(actor, i)}
    ${i.status === 'issued' ? creditApprovals(i, actor) : ''}
    ${i.status === 'issued' ? writeOffSection(i, actor, pays) : ''}
    ${i.status === 'issued' ? await invoiceDisputes(env,actor,i) : ''}
    ${await notesSection(env,actor,i.customer_id,'invoice',i.id,`/app/invoices/${i.id}#notes`)}
    ${details({ Invoice: i.id, 'Rating rules': i.calc_version, 'Source fingerprint': i.source_fingerprint, 'Approved fingerprint': i.approved_fingerprint ?? '—', 'Approved by': personName(actor, i.approved_by), 'Issued by': personName(actor, i.issued_by), 'Usage events billed': (i.calculation.consumedEvents ?? []).length }, 'Calculation details')}`, { current: '/app/billing', url })
}

/** Money sent back outside Nectar for a payment a person recorded on this invoice. */
function returnPaymentSection(i: Row, actor: Actor) {
  const held = i.status === 'issued' && actor.kind === 'member' && can(actor, 'approve') && !i.retainedFinancial
    ? i.allocations.filter((a: Row, index: number, all: Row[]) => !a.reference.startsWith('stripe:') && all.findIndex((b: Row) => b.payment_id === a.payment_id) === index) : []
  return held.length ? h`<section class="card" aria-labelledby="return-payment"><h2 id="return-payment">Record a returned payment</h2><p>Use this after money from a wire, a check or a card payment taken outside Nectar has gone back to the customer. Nectar sends nothing, and your record is the evidence. For a card, enter the card company’s own refund reference. Nectar makes the numbered credit note for the amount and its tax itself, so do not issue one. It carries the day the money went back, or falls in the first open month when that month is closed. The invoice stays settled, and the cash refunds report shows the return on its date.</p>
    ${form('payment.return', `/app/invoices/${i.id}`, h`${hidden('invoice', i.id)}${select('Payment', 'payment', held.map((a: Row) => ({ value: a.payment_id, label: a.reference })), held[0].payment_id)}${field(`Amount returned (${i.currency === 'USD' ? '$' : i.currency})`, 'amount')}${field('Date returned', 'returned_on', { type: 'date' })}${field('Bank, check or card refund reference', 'reference')}${field('Reason', 'reason')}`, 'Record return', { layout: 'columns', secondary: true })}</section>` : ''
}

async function invoiceDisputes(env: Bindings, actor: Actor, invoice: Row) {
  const rows = await invoiceDisputeRecords(env,'invoice',invoice.id)
  if (!rows.length) return ''
  const records = await Promise.all(rows.map(async row => h`<article id="dispute-${row.id}">
    <h3>${row.description} · ${money(row.amount_cents, row.currency)}</h3>
    <p>${row.status === 'pending' ? 'Awaiting finance review' : row.status === 'held' ? 'Disputed amount on hold' : 'Resolved'}</p>
    <p>${row.reason}</p>${row.outcome ? h`<p>Outcome shown to customer: ${row.outcome}</p>` : ''}
    ${can(actor,'receivables') && row.status !== 'resolved' ? h`<p><a href="/app/cadences?invoice=${invoice.id}#dispute-${row.id}">Open collection review</a></p>` : ''}
    ${await notesSection(env,actor,invoice.customer_id,'dispute',row.id,disputeHref(invoice.id,row.id))}</article>`))
  return h`<section class="card"><h2>Customer invoice disputes</h2>${records}</section>`
}
