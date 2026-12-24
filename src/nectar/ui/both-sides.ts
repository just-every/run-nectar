// A follow-up task about money Stripe Billing took: what both sides hold now, what came in since somebody closed it, and every
// earlier outcome with what stood there at the time.
import type { Actor } from '../actor'
import type { Row } from '../core'
import { formatDate, localDate } from '../dates'
import { namedMoney } from '../decimal'
import type { BothSides } from '../movein/both-sides'
import type { Close } from '../movein/both-sides-closes'
import { h, who, type Html } from './html'

const heldThen = ({ held }: Close) => !held ? 'What each side held then was not kept.'
  : `Stripe then held ${namedMoney(held.stripe.cents, held.stripe.currency)} and Nectar ${held.nectar.filter(row => row.cents).map(row => namedMoney(row.cents, row.currency)).join(' and ') || 'nothing'} for these days.`
const closed = (actor: Actor, close: Close, timezone: string) => h`${formatDate(localDate(close.at, timezone))}, ${who(actor, close.by)}. ${heldThen(close)}`

/** The task's own cell. A task of another kind has its title and nothing else. */
export function taskCell(actor: Actor, task: Row, timezone: string): Html {
  const closes: Close[] = task.closes ?? [], open = task.status === 'open', sides: (BothSides & { opensAgain?: boolean }) | undefined = task.bothSides ?? task.sinceClosed
  const asks = !open && sides?.here.some(bill => bill.owedCents > 0)
  return h`${task.title}${sides ? h`${sides.changed ? h`<span class="sub"><strong>Since it was closed:</strong> ${sides.changed}${open ? '' : sides.opensAgain ? ' The next daily run opens this task again.' : ' This task opens again once the bank has decided, if both sides still hold money.'}</span>` : ''}
    <span class="sub">${sides.finding}</span>${open ? h`<span class="sub">${sides.next}</span>` : ''}${asks ? h`<span class="sub">Closing this task did not settle the bill. <strong>Charge saved cards</strong> leaves it unticked.</span>` : ''}
    ${sides.here.map(bill => h` <a href="/app/invoices/${bill.invoice}">${bill.number ?? 'Draft'}</a>`)}` : ''}
    ${(open ? closes : closes.slice(0, -1)).map(close => h`<span class="sub">Closed before with: ${close.outcome}<br>${closed(actor, close, timezone)}</span>`)}`
}
/** What a closed task was closed with. */
export function outcomeCell(actor: Actor, task: Row, timezone: string): Html {
  const last: Close | undefined = task.closes?.at(-1)
  return h`${task.outcome ?? ''}${last ? h`<span class="sub">${closed(actor, last, timezone)}</span>` : ''}`
}
