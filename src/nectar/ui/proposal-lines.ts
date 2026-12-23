// The page for an evening's work: each new bill and card payment that waits, one line and one answer each.
import type { Bindings } from '../../auth.server'
import { can, type Actor } from '../actor'
import { business } from '../business'
import { foreignBill } from '../currency'
import { formatDate } from '../dates'
import { money, namedMoney } from '../decimal'
import type { Row } from '../core'
import { waitingLines, WAITING_PATH } from '../proposal-lines'
import { PAYMENT_DETAILS_PATH } from '../way-to-pay'
import { answerFields, billCard, cardAnswer, cardPaymentTable, NOT_SEEN, together } from './card-payments'
import { form, h, hidden, page, table, type Html } from './html'
import { otherBills, paidByCard } from './invoice-proposal'
import { personName } from './shell'

const list = (parts: unknown[]) => parts.filter(Boolean).map(part => h`<span class="sub">${part}</span>`)
const inCurrency = (currency: string, own: string) => (cents: number) => currency === own ? money(cents, currency) : namedMoney(cents, currency)

export async function waitingPage(env: Bindings, actor: Actor, url: URL) {
  const { bills, lists, more, decided } = await waitingLines(env, actor), own = (await business(env))!.currency
  const decider = actor.kind === 'member' && can(actor, 'approve')
  // A bill that needs a look starts at "Not now", so the button alone never approves it.
  const look = (p: Row) => p.stale || p.impact.invoice.signed?.otherRevision?.length || p.impact.invoice.signed?.original?.length || p.cardPayment && p.cardPayment.state !== 'waiting' || foreignBill(p.impact.invoice.currency, own)
  const billRow = (p: Row) => {
    const sale = p.impact.invoice, amount = inCurrency(sale.currency, own), card = p.cardPayment as Row | null
    return [h`<a href="/app/proposals/${p.id}">${p.title}</a>${list([`${sale.customer.name}, ${sale.customer.billing_email}${sale.customer.new ? ' (new customer)' : ''}`, ...sale.lines.map((line: Row) => `${line.description}: ${amount(line.amountCents)}`)])}`,
      h`${amount(sale.totalCents)}${list([sale.taxCents ? `with ${amount(sale.taxCents)} tax` : 'no tax', `due ${formatDate(sale.dueDate)}`])}`,
      card ? billCard(card, amount) : 'No payment said. The bill asks for the money.',
      h`${p.stale ? h`<strong>The records changed after this was prepared.</strong> Say no and ask for a new one.` : ''}${foreignBill(sale.currency, own) ?? ''}${sale.signed ? h`${list([sale.signed.note])}${otherBills(sale.signed)}` : ''}${sale.paymentNote ? h`<strong>${sale.paymentNote}</strong>` : ''}${list([sale.emailTo ? `Emailed to ${sale.emailTo}` : 'Not emailed: issued-invoice email is off'])}`,
      ...(decider ? [h`${hidden('proposal', p.id)}${hidden('line', '')}${hidden('seen', p.seen)}${answerFields({ start: look(p) ? 'later' : 'yes', yes: !p.stale })}`] : [])]
  }
  const details = [...new Set(bills.map(p => p.impact.invoice.paymentDetails as string | undefined).filter(Boolean))]
  const cards = [...bills.flatMap(p => p.cardPayment ? [{ currency: p.impact.invoice.currency, cents: p.cardPayment.amountCents }] : []), ...lists.flatMap(p => p.cardPayments.map((line: Row) => ({ currency: line.currency, cents: line.amountCents })))]
  const machine = [...new Set(cards.map(row => row.currency))].map(currency => inCurrency(currency, own)(cards.reduce((sum, row) => sum + (row.currency === currency ? row.cents : 0), 0)))
  const lines = h`${bills.length ? h`<section class="card" aria-labelledby="bills"><h2 id="bills">New bills</h2>
      ${table(['Bill', 'Total$', 'Paid by card', 'Before you say yes', ...(decider ? ['Your answer'] : [])], bills.map(p => billRow(p).map((cell, index) => index ? together(cell) : cell)))}
      ${details.map(text => h`<p>These payment details print on each bill above that still asks for money:</p><pre class="message">${text}</pre>`)}
      <p>A yes issues that bill today under its own number and records the card payment shown with it. ${bills.some(p => !paidByCard(p)) ? 'A customer who already authorised automatic payment is charged under that authorisation. ' : ''}<a href="${PAYMENT_DETAILS_PATH}">Payment details</a></p></section>` : ''}
    ${lists.map(p => h`<section class="card"><h2><a href="/app/proposals/${p.id}">${p.title}</a></h2>
      ${cardPaymentTable(p.cardPayments, own, 'If you say yes', decider ? line => h`${line.reference ? h`${hidden('proposal', p.id)}${hidden('seen', '')}` : ''}${cardAnswer(line)}` : undefined)}</section>`)}`
  return page('Waiting for your answer', actor, h`<p class="crumbs"><a href="/app/proposals">Proposals</a></p><h1>Waiting for your answer</h1>
    ${bills.length || lists.length ? h`<p>Answer each line. Only the lines with a yes are done, exactly as shown here. A line that changes meanwhile is not done and comes back. A no is told to whoever prepared it, with your reason.</p>
      ${machine.length ? h`<p><strong>Card payments on this page: ${machine.join(' and ')}.</strong> ${NOT_SEEN}</p>` : ''}
      ${decider ? form('proposals.decide', WAITING_PATH, lines, 'Save my answers', { primary: true }) : lines}
      ${more ? h`<p>${more} more wait${more === 1 ? 's' : ''}. They come here after these.</p>` : ''}` : h`<p>No new bill and no card payment waits.</p>`}
    ${decided.length ? h`<section class="card" aria-labelledby="decided"><h2 id="decided">Decided in the last day</h2>${table(['Proposal', 'By', 'What became of it'], decided.map(p => [h`<a href="/app/proposals/${p.id}">${p.title}</a>`, personName(actor, p.decided_by), together(became(p, own))]))}</section>` : ''}`, { current: '/app/proposals', url })
}

/** Read from the bill and the payments themselves, so it is right after a second press or a lost answer. */
function became(p: Row, own: string): Html | string {
  if (p.payments) return (['recorded', 'rejected', 'moved', 'already_recorded', 'not_recorded'] as const).map(state => [p.payments.filter((line: Row) => line.state === state).length, { recorded: 'recorded', rejected: 'refused', moved: 'left for later', already_recorded: 'already in', not_recorded: 'not recorded' }[state]] as const).filter(([n]) => n).map(([n, word]) => `${n} ${word}`).join(', ')
  if (p.status === 'rejected') return p.decision_note ? `Refused: “${p.decision_note}”` : 'Refused'
  if (p.invoice_status !== 'issued') return h`<strong>Approved but not issued.</strong> <a href="/app/invoices/${p.invoice}">Open it to issue it.</a>`
  return h`Issued as <a href="/app/invoices/${p.invoice}">${p.number}</a>, ${p.balance_cents ? `${inCurrency(p.currency, own)(p.balance_cents)} unpaid` : 'paid'}.${p.card && p.balance_cents ? h` <strong>Check its card payment ${p.card}:</strong> the bill still asks for money.` : ''}`
}
