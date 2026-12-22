import type { Bindings } from '../../auth.server'
import { can, type Actor } from '../actor'
import { taxSourceReport, taxSourceDetail, type TaxSourceAmounts, type TaxSourceEntry } from '../tax-source-report'
import { cents as centsIn, details, h, hidden, page, table } from './html'

const baseEvidence: Record<TaxSourceEntry['baseState'], string> = {
  frozen_lines: 'Frozen invoice lines',
  void_frozen_lines: 'Full void from frozen invoice lines',
  saved_credit_allocation: 'Saved credit line allocation',
  uniform_lines: 'Allocated in one tax treatment: every invoice line shares it',
  unknown: 'Unknown base',
  credit_not_allocated: 'Credit base not allocated',
  as_invoiced: 'Base stays as invoiced',
}

const reportFacts = (amounts: TaxSourceAmounts, cents: (value: number | null | undefined) => string, knownTaxLabel = 'Known tax after attributed adjustments') => [
  ['Net taxable base', cents(amounts.netTaxableBaseCents)],
  ['Net exempt base', cents(amounts.netExemptBaseCents)],
  ['Original taxable base', cents(amounts.taxableBaseCents)],
  ['Original exempt base', cents(amounts.exemptBaseCents)],
  ['Original non-taxable base', cents(amounts.nonTaxableBaseCents)],
  ['Unknown original base', cents(amounts.unknownBaseCents)],
  ['Original tax', cents(amounts.originalTaxCents)],
  ['Attributed credit tax adjustment', cents(amounts.attributedTaxAdjustmentCents)],
  [knownTaxLabel, cents(amounts.knownTaxCents)],
  ['Attributed credit subtotal', cents(amounts.attributedCreditSubtotalCents)],
  ['Unallocated credit subtotal, tax known', cents(amounts.unallocatedCreditSubtotalCents)],
  ['Unattributed credits, tax unknown', cents(amounts.unattributedCreditCents)],
]

export async function taxSourceReportPage(env: Bindings, actor: Actor, url: URL) {
  const r = await taxSourceReport(env, actor, url), cents = (value: number | null | undefined) => centsIn(value, r.currency)
  return page(r.title, actor, h`<p class="crumbs"><a href="/app/reports/tax">Monthly invoice tax</a></p><h1>${r.title}</h1><p class="lede">${r.period} · ${r.currency} · ${r.timezone}</p>
    ${can(actor, 'export') ? h`<p><a href="/app/exports/reports/tax-sources.csv${url.search}">Download source CSV</a></p>` : ''}
    <section class="card"><h2>Report basis</h2><p>${r.definition}</p><form method="get">${url.searchParams.has('customer') ? hidden('customer', url.searchParams.get('customer')) : ''}<label>Quarter <input name="period" value="${r.period}" pattern="[0-9]{4}-Q[1-4]" required></label><button type="submit">Show quarter</button></form></section>
    <section class="card"><h2>Frozen declared jurisdictions</h2>
      ${r.groups.map(g => h`<article><h3>${g.jurisdiction ?? 'Missing declared jurisdiction'}</h3>${table(['Source fact', r.currency], reportFacts(g, cents))}<p>${g.sourceIds.map(id => { const entry = r.entries.find(e => e.id === id)!; return h`<a href="${entry.href}">${entry.number}</a> ` })}</p></article>`)}
      ${!r.groups.length ? h`<p>No issued source records in this quarter.</p>` : ''}</section>
    <section class="card"><h2>Quarter totals</h2>${table(['Source fact', r.currency], reportFacts(r.totals, cents))}</section>
    <section class="card"><h2>Source records</h2>${table(['Source', 'Customer', 'Issue date', 'Frozen jurisdiction', 'Base evidence', 'Tax evidence'], r.entries.map(e => [h`<a href="${e.href}">${e.number}</a>`, e.customerName, e.date, e.jurisdiction ?? 'Missing declared jurisdiction', baseEvidence[e.baseState], e.taxState === 'unknown_credit' ? 'Unknown, unnetted' : cents(e.knownTaxCents)]))}</section>
    <section class="card"><h2>Excluded sources</h2><p>Coverage is limited to native ${r.currency} invoice sources. Use the tax provider’s records for provider transactions and filing exports.</p>${table(['Excluded invoice', 'Currency', 'Reason'], r.unsupported.map(e => [e.number, e.currency, e.reason]), { empty: 'No unsupported native invoice sources in this selection.' })}</section>`, { current: '/app/billing', url })
}
export async function taxSourceDetailPage(env: Bindings, actor: Actor, id: string, url: URL) {
  const r = await taxSourceDetail(env, actor, id, url), cents = (value: number | null | undefined) => centsIn(value, r.currency)
  const allocation = r.evidence?.allocation
  return page('Declared tax source', actor, h`<p class="crumbs"><a href="/app/reports/tax-sources${url.search}">Back to quarter report</a></p><h1>Declared tax source</h1><p class="lede">${r.entry.number} · ${r.period}</p><section class="card"><h2>Frozen source evidence</h2><p>${r.definition}</p><p>Jurisdiction is ${r.entry.jurisdiction ?? 'missing'}. ${baseEvidence[r.entry.baseState]}.</p>
    ${table(['Source contribution', r.currency], reportFacts(r.entry, cents, 'Known tax contribution'))}
    ${allocation ? h`<h3>Credit line evidence</h3>${table(['Affected lines', 'Before credit', 'After credit'], [
      ['Subtotal', cents(allocation.before.subtotalCents), cents(allocation.after.subtotalCents)],
      ['Lines marked taxable', cents(allocation.before.taxableMarkedCents), cents(allocation.after.taxableMarkedCents)],
    ])}` : ''}
    ${details({ ...r.entry }, 'Report contribution')}${details(r.evidence ?? {}, 'Saved source facts')}</section>`, { current: '/app/billing', url })
}
