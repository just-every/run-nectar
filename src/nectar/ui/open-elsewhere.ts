import type { Bindings } from '../../auth.server'
import { canRead, type Actor } from '../actor'
import { formatDate } from '../dates'
import { namedMoney } from '../decimal'
import { openAtPreviousBiller } from '../movein/open-elsewhere'
import { moveSourceName } from '../movein/sources'
import { h, type Html } from './html'

/** What customers still owed at an earlier biller when its records moved, beside totals that do not count it. */
export async function openElsewhereNote(env: Bindings, actor: Actor): Promise<Html | ''> {
  const open = canRead(actor, 'invoices') && canRead(actor, 'customers') ? await openAtPreviousBiller(env) : []
  return h`${[...new Set(open.map(row => row.source))].map(source => {
    const rows = open.filter(row => row.source === source), biller = moveSourceName(source), one = rows.length === 1
    return h`<p class="hint">Not included: ${one ? `one ${biller} invoice that was` : `${rows.length} ${biller} invoices that were`} still unpaid when the records were taken. Collect ${one ? 'it' : 'them'} in ${biller} and look there whether ${one ? 'it is' : 'they are'} paid; Nectar does not hear of it.</p>
    <ul class="hint">${rows.map(row => h`<li><a href="/app/customers/${row.customer_id}">${row.customer}</a>: ${row.number}, ${namedMoney(row.remainingCents, row.currency)}${row.due ? `, due ${formatDate(row.due)}` : ''}</li>`)}</ul>`
  })}`
}
