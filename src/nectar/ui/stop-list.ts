// The step after the start: the previous biller goes on billing until someone stops each subscription there.
import { formatDate } from '../dates'
import type { stopList } from '../movein/stop-list'
import { h, table } from './html'

export const stopListSection = (rows: Awaited<ReturnType<typeof stopList>>) => {
  const billers = [...new Set(rows.map(row => row.biller))].join(' and ')
  return rows.length ? h`<h3>Now stop these in ${billers}</h3>
    <p><strong>${rows.length === 1 ? 'This subscription bills' : `These ${rows.length} subscriptions bill`} here from the date shown. ${billers} goes on billing until you set each one there to cancel at the end of its current period.</strong>
      Nectar cannot see whether that is done. Your agent can compare a fresh list from ${billers} with <code>shadow.handover</code>.</p>
    ${table(['Customer', 'Stop before', 'Subscription there'], rows.map(row => [row.customer, `${formatDate(row.before)} in ${row.biller}`, row.reference]))}` : ''
}
