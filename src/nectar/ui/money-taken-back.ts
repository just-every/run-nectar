// A lost dispute or a refund made in Stripe: the item on Home, and the choices
// on its bill.
import type { Bindings } from '../../auth.server'
import { can, canRead, type Actor } from '../actor'
import { requireBusiness } from '../business'
import { clockInstant } from '../clock'
import type { Row } from '../core'
import { formatDate, today } from '../dates'
import { openTakenBack, takenBackOf, type TakenBack } from '../money-taken-back'
import { cents, check, field, form, h, hidden } from './html'

const SHOWN = 20
const what = (row: TakenBack) => row.kind === 'dispute_lost' ? 'lost card dispute' : 'refund made in Stripe'

/** One line of work for each bill, for the people who can decide. */
export async function takenBackWork(env: Bindings, actor: Actor) {
  if (actor.kind !== 'member' || !can(actor, 'approve') || !canRead(actor, 'invoices') || !canRead(actor, 'payments')) return []
  const open = await openTakenBack(env), item = (row: TakenBack, label: string) => ({ icon: 'alert' as const, label, href: `/app/invoices/${row.invoice}#money-back` })
  return [...open.slice(0, SHOWN).map(row => item(row, `Bill ${row.number}, ${row.customerName}: ${cents(row.amountCents, row.currency)} went back, ${what(row)}. Decide what happens next`)),
    ...(open.length > SHOWN ? [item(open[SHOWN]!, `${open.length - SHOWN} more bill${open.length === SHOWN + 1 ? '' : 's'} whose money went back`)] : [])]
}

export async function takenBackSection(env: Bindings, actor: Actor, i: Row) {
  if (i.status !== 'issued' || i.retainedFinancial || !canRead(actor, 'payments')) return ''
  const rows = await takenBackOf(env, i.id)
  if (!rows.length) return ''
  const back = `/app/invoices/${i.id}`, approver = actor.kind === 'member' && can(actor, 'approve'), day = today((await requireBusiness(env)).timezone, clockInstant(env))
  return h`<section class="card" aria-labelledby="money-back"><h2 id="money-back">Money that went back</h2>
    ${rows.map(row => {
      const sum = cents(row.amountCents, row.currency), decide = (decision: string) => h`${hidden('invoice', i.id)}${hidden('reference', row.reference)}${hidden('decision', decision)}`
      return h`<article><h3>${sum} on ${formatDate(row.date)}, ${what(row)}</h3>
        <p>Reference ${row.reference}. This bill still counts as paid. ${row.accessEndsOn ? h`Access ${row.accessEndsOn <= day ? 'ended' : 'ends'} on ${formatDate(row.accessEndsOn)}.` : row.subscription ? 'Access goes on until you end it.' : ''}${row.state === 'left' ? ' A person left it as it is.' : ''}</p>
        ${!approver ? h`<p class="hint">A person with approval decides what happens next.</p>` : h`
          ${row.choices.includes('collect_again') ? form('money-back.decide', back, h`${decide('collect_again')}<p>The customer owes ${sum} on this bill again. Nothing is charged and no email goes out now. Reminders you have turned on include the bill again, unless another dispute still holds this customer. To give the sum up later, write it off.</p>${check(`Make ${sum} owed again`, 'confirm')}`, 'Collect again') : h`<p>The records of this refund disagree, or need a check first, so the bill cannot be opened again here. Compare it at <a href="/app/processor-events">Processor events</a>.</p>`}
          ${row.choices.includes('end_access') ? form('subscription.cancel', back, h`${hidden('subscription', row.subscription)}${hidden('revision', row.revision)}${hidden('mode', 'immediate')}${field('Access ends on', 'effective_date', { type: 'date', value: day })}${field('Reason', 'reason', { value: row.kind === 'dispute_lost' ? 'Card dispute lost' : 'Payment refunded in Stripe' })}`, 'End access', { secondary: true }) : ''}
          ${row.state === 'open' ? form('money-back.decide', back, h`${decide('leave')}<p>Closes this item. The bill stays paid and access stays as it is.${row.kind === 'refunded_in_stripe' ? ' The refund’s credit note closes it too.' : ''}</p>${check('Leave it as it is', 'confirm')}`, 'Leave as it is', { secondary: true }) : ''}`}</article>`
    })}</section>`
}
