import type { Bindings } from '../../auth.server'
import { canRead, type Actor } from '../actor'
import { formatDate } from '../dates'
import { namedMoney } from '../decimal'
import { openInChargebee } from '../movein/open-in-chargebee'
import { h, type Html } from './html'

/** What customers still owed at Chargebee when the records moved, beside totals that do not count it. */
export async function openInChargebeeNote(env: Bindings, actor: Actor): Promise<Html | ''> {
  const rows = canRead(actor, 'invoices') && canRead(actor, 'customers') ? await openInChargebee(env) : []
  if (!rows.length) return ''
  return h`<p class="hint">Not included: ${rows.length === 1 ? 'one Chargebee invoice that was' : `${rows.length} Chargebee invoices that were`} still unpaid when the records were taken. Collect ${rows.length === 1 ? 'it' : 'them'} in Chargebee and look there whether ${rows.length === 1 ? 'it is' : 'they are'} paid; Nectar does not hear of it.</p>
    <ul class="hint">${rows.map(row => h`<li><a href="/app/customers/${row.customer_id}">${row.customer}</a>: ${row.number}, ${namedMoney(row.remainingCents, row.currency)}, due ${formatDate(row.due)}</li>`)}</ul>`
}
