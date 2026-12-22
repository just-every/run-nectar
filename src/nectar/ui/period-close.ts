// The revenue page's close controls: closed months, their frozen packets and
// the ledger postings each saved, and the form that closes the next month.
import type { Bindings } from '../../auth.server'
import { can, type Actor } from '../actor'
import { requireBusiness } from '../business'
import { localDate } from '../dates'
import { periodCloses } from '../period-close'
import { cents, field, form, h, table, who } from './html'

export async function periodCloseSection(env: Bindings, actor: Actor) {
  const state = await periodCloses(env, actor), { currency: workspace, timezone } = await requireBusiness(env)
  const amount = (c: any, key: string) => cents(c.packet.rollforward[key], c.packet.currency ?? workspace)
  const closer = can(actor, 'approve') && actor.kind === 'member'
  const posted = (rows: any[]) => rows.length ? rows.map(p => h`<span class="sub">${p.docNumber}: ${p.status === 'posted' ? `posted, ledger entry ${p.ledgerRef}` : `pending${p.error ? ` (${p.error})` : ''}${p.error === 'ledger_currency_mismatch' ? '. Not sent: your ledger would read this amount in the company’s own currency. Enter it there by hand.' : ''}`}</span>`) : '—'
  return h`<section class="card" aria-labelledby="period-close"><h2 id="period-close">Period close</h2>
    <p>Closing a month freezes its roll-forward, journals and its billings, collections and revenue reports, and posts one summarized journal per ledger company. ${state.through ? h`Only the months listed below have frozen packets. New entries dated ${state.through} or earlier post in ${state.open}.` : 'No month is closed yet.'}</p>
    ${table(['Month', 'Opening$', 'Net billings$', 'Recognized$', 'Closing$', 'Closed by', 'Ledger'], state.closes.map((c: any) => [c.period, amount(c, 'openingCents'), amount(c, 'netBillingsCents'), amount(c, 'recognizedCents'), amount(c, 'closingCents'), h`${who(actor, c.closedBy)} <span class="sub">${localDate(c.closedAt, timezone)}</span>`, posted(c.postings)]), { empty: 'No closed months.' })}
    ${closer ? form('revenue.close', '/app/revenue', field('Month to close', 'period', { type: 'month', hint: state.open ? `The next month to close is ${state.open}.` : 'Start no later than the first month with billings, credits or recognized revenue. Close each past month in order.' }), 'Close month', { layout: 'columns', secondary: true }) : ''}
    ${closer && state.closes.some((c: any) => c.postings.some((p: any) => p.status === 'pending')) ? form('ledger.post', '/app/revenue', '', 'Retry pending ledger postings', { secondary: true }) : ''}</section>`
}
