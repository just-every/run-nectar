// The last step of a change-over: a fresh list from the previous biller, read
// against what bills here. Nobody may be billed by both, or by neither.
import type { Bindings } from '../../auth.server'
import { can, type Actor } from '../actor'
import { all, NectarError, type Row } from '../core'
import { formatDate } from '../dates'
import type { Input } from '../input'
import { WHOLE_LIST } from '../movein/cutover'
import { handoverCheck } from '../movein/handover'
import { chargebeeSites } from '../movein/handover-list'
import { moveSourceName, sourceOfRecord } from '../movein/sources'
import { describeError, field, fileField, h, page, table, type Html } from './html'

/** Shown once anything that moved in bills here. */
export async function handoverSection(env: Bindings, actor: Actor): Promise<Html | ''> {
  if (actor.kind !== 'member' || !can(actor, 'records')) return ''
  const started = (await all(env, "SELECT DISTINCT created_by FROM nc_subscriptions WHERE billing_mode = 'live' AND origin = 'import' ORDER BY 1")).map(row => sourceOfRecord(row.created_by))
  if (!started.length) return ''
  const sites = started.includes('chargebee') ? await chargebeeSites(env) : []
  const hint = started.map(source => `${moveSourceName(source)}: ${WHOLE_LIST[source]}.`).join(' ')
  return h`<section class="card" aria-labelledby="handover"><h2 id="handover">4. Nobody billed twice, nobody forgotten</h2>
    <p class="hint">After you cancelled there what started here, take the complete list of subscriptions again and check it${started.length > 1 ? ', one list for each earlier biller' : ''}. This writes nothing.</p>
    <form method="post" action="/app/import/handover" enctype="multipart/form-data">${fileField('Fresh list of subscriptions (subscriptions.json)', 'subscriptions', { required: true, accept: '.json', hint })}${sites.length > 1 ? field('Chargebee site of this list', 'site', { required: false, hint: `One of: ${sites.join(', ')}.` }) : ''}<button type="submit">Check who bills whom</button></form></section>`
}

export async function handoverPage(env: Bindings, actor: Actor, input: Input, url: URL) {
  const shown = { current: '/app/import', url }, back = h`<p><a class="button" href="/app/import#handover">Back</a></p>`
  let found: Row
  try { found = await handoverCheck(env, actor, input) } catch (error) {
    if (!(error instanceof NectarError)) throw error
    return page('Who bills whom', actor, h`<h1>Who bills whom</h1><p class="flash error" role="alert">That did not work: ${describeError(error.code)}</p>${back}`, { ...shown, status: error.status })
  }
  const there = moveSourceName(found.source), stops = `${found.source}Stops`
  const rows = (cases: Row[]) => table(['Customer', `Subscription in ${there}`, 'First period here', `Ends in ${there}`, 'What to do'], cases.map(row =>
    [h`<strong>${row.customer}</strong>`, h`<code>${row[found.source]}</code>`, row.cutover ? formatDate(row.cutover) : '—', row[stops] ? formatDate(row[stops]) : '—', row.do]))
  return page('Who bills whom', actor, h`<h1>Who bills whom</h1>
    <section class="card summary"><p><strong>${found.clear ? 'Nobody is billed twice and nobody is forgotten.' : 'Not finished yet. Settle the cases below and check again.'}</strong></p>
      <dl class="figures"><div><dt>Billed here</dt><dd>${found.billedHere}</dd></div><div><dt>Billed by ${there}</dt><dd>${found.stillThere}</dd></div><div><dt>Billed by both</dt><dd>${found.billedByBoth.length}</dd></div><div><dt>Billed by neither</dt><dd>${found.billedByNeither.length}</dd></div></dl>
      <p class="hint">As of ${formatDate(found.asOf)}, for the list you gave. A later change in ${there} needs a new list.</p></section>
    ${found.billedByBoth.length ? h`<section class="card"><h2>Both would bill</h2>${rows(found.billedByBoth)}</section>` : ''}
    ${found.billedByNeither.length ? h`<section class="card"><h2>Neither would bill</h2>${rows(found.billedByNeither)}</section>` : ''}
    ${found.notMoved.length ? h`<section class="card"><h2>Never moved here</h2><p class="hint">${there} goes on billing these.</p><p>${found.notMoved.map((id: string) => h`<code>${id}</code> `)}</p></section>` : ''}
    ${back}`, shown)
}
