// Void an unpaid bill and prepare its replacement. The action behind it checks
// everything again; this shows the form only where it can apply.
import { can, type Actor } from '../actor'
import type { Row } from '../core'
import { aboveTwoPersonLimit } from '../credit-policy'
import { cents, check, field, form, h, hidden, who } from './html'

export function voidSection(actor: Actor, i: Row) {
  if (i.status !== 'issued' || actor.kind !== 'member' || !can(actor, 'approve') || i.retainedFinancial || i.voidedBy
    || !(i.total_cents > 0) || i.balanceCents !== i.total_cents || i.credits.length) return ''
  const back = `/app/invoices/${i.id}`, above = aboveTwoPersonLimit(i.creditPolicy, i.givenLastDayCents + i.total_cents, i.currency)
  const waiting = above ? i.creditRequests.filter((r: Row) => r.purpose === 'invoice-void' && r.status === 'pending' && r.policy_revision === i.creditPolicy.revision && r.balance_cents === i.balanceCents) : []
  const terms = h`${hidden('invoice', i.id)}${hidden('basis', i.source_fingerprint)}`
  return h`<section class="card" aria-labelledby="void"><h2 id="void">Void and reissue</h2>
    <p>For a wholly unpaid bill that has to go out again under a new number, for example with new payment details or a later due date. A numbered credit of ${cents(i.total_cents, i.currency)} cancels this bill, and Nectar prepares a replacement draft with the same lines, amount and tax. Nothing is mailed, and nothing is owed on the replacement until a person approves and issues it.</p>
    <p class="hint">Wrong lines, amount or tax? Issue a credit note for the whole bill instead, then prepare a new one. Wrong name or address? Use Billed to above.</p>
    ${waiting.map((r: Row) => r.prepared_by === actor.id ? h`<p class="hint">You prepared this void: ${r.reason}. Another approver must confirm it here.</p>`
      : form('invoice.void', '/app/invoices/{id}', h`<p>${who(actor, r.prepared_name)} asks to void this bill: ${r.reason}</p>${terms}${hidden('request', r.id)}${hidden('reason', r.reason)}${check('Void this bill and prepare its replacement', 'confirm')}`, 'Approve void and reissue', { secondary: true }))}
    ${above ? waiting.length ? '' : h`<p class="hint">${i.currency === 'USD' ? 'This amount, with what you gave this customer in the last 24 hours, is above the credit limit for one person' : `A second person decides every credit in ${i.currency}`}, so another approver confirms it.</p>${form('invoice.void.prepare', `${back}#void`, h`${terms}${field('Reason for the void', 'reason')}`, 'Ask another approver to void', { secondary: true })}`
      : form('invoice.void', '/app/invoices/{id}', h`${terms}${field('Reason for the void', 'reason')}${check('Void this bill and prepare its replacement', 'confirm')}`, 'Void and reissue', { secondary: true })}</section>`
}
