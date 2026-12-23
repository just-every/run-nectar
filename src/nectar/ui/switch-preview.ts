// The owner's page for a switch replay: the agent's answer, and every case behind it.
import type { Bindings } from '../../auth.server'
import { requireCapability, type Actor } from '../actor'
import { formatDate, formatPeriod } from '../dates'
import { caseSides, caseTitle } from '../movein/switch-findings'
import { SWITCH_PAGE, switchPreview } from '../movein/switch-preview'
import type { SwitchCase } from '../movein/switch-replay'
import { field, h, page, table } from './html'

const BETTER = { old: 'Stripe', new: 'Nectar', same: 'Same' } as const
const better = (value: keyof typeof BETTER | null) => value ? BETTER[value] : 'Not shown by the records'

export async function switchPreviewPage(env: Bindings, actor: Actor, url: URL) {
  // Totals of the whole book on both sides: full read, as for the Move in page it stands beside.
  requireCapability(actor, 'read')
  const asked = Object.fromEntries(['from', 'to'].flatMap(name => url.searchParams.get(name) ? [[name, url.searchParams.get(name)!]] : []))
  const { answer, cases, business, days } = await switchPreview(env, actor, url.origin, asked)
  const rows = (list: SwitchCase[]) => list.map(row => {
    const sides = caseSides(row, business.currency)
    return [formatDate(row.day), h`<a href="/app/customers/${row.customer.id}">${row.customer.name}</a>`, h`${caseTitle(row, business.currency)}${row.why ? h`<span class="sub">${row.why}</span>` : ''}`,
      h`${sides.old}${row.stripe ? h`<span class="sub">${row.stripe.invoices.map(invoice => invoice.number || invoice.provider_ref).join(', ')}</span>` : ''}`, sides.new, better(row.better)]
  })
  const headers = ['Billed', 'Customer', 'What differs', 'Stripe$', 'Nectar$', 'Better'], differ = cases.filter(row => row.kind !== 'same'), same = cases.filter(row => row.kind === 'same')
  return page('If you had already switched', actor, h`<p class="crumbs"><a href="/app/import">Move in</a></p><h1>If you had already switched</h1>
    <p>${answer.headline}</p>
    <p class="hint">Stripe’s own past bills, run through Nectar’s calendar, prices and tax. This page bills nobody, mails nobody and changes nothing.</p>
    <form method="get" action="${SWITCH_PAGE}" class="row-form">${field('From', 'from', { type: 'date', value: days.from })}${field('Up to, not including', 'to', { type: 'date', value: days.to })}<button type="submit" class="secondary">Show this period</button></form>
    ${answer.measures.length ? h`<section class="card"><h2>${formatPeriod(days.from, days.to)}</h2>${table(['', 'Stripe', 'Nectar', 'Better'], answer.measures.map(row => [row.label, row.old ?? 'Not in the files', row.new ?? 'Not known', better(row.better)]))}</section>` : ''}
    <section class="card"><h2>Bills that differ</h2>${table(headers, rows(differ), { empty: cases.length ? 'Every bill looked at is the same to the cent.' : 'No bill was compared.' })}</section>
    ${same.length ? h`<section class="card"><h2>Bills that are the same</h2><details><summary>Show ${same.length}</summary>${table(headers, rows(same))}</details></section>` : ''}
    <section class="card"><h2>What this cannot show</h2><ul>${answer.not_compared.map(line => h`<li>${line}</li>`)}</ul></section>`, { current: '/app/import', url })
}
