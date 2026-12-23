// The page for an evening's work: each new bill and card payment that waits, one line and one answer each.
import type { Bindings } from '../../auth.server'
import { can, type Actor } from '../actor'
import { business } from '../business'
import { foreignBill } from '../currency'
import { formatDate } from '../dates'
import { money, namedMoney } from '../decimal'
import type { Row } from '../core'
import { waitingLines, WAITING_PATH, type CardDay } from '../proposal-lines'
import { PAYMENT_DETAILS_PATH } from '../way-to-pay'
import { answerFields, asideNote, billCard, cardAnswer, cardNeedsLook, cardPaymentTable, NOT_SEEN, together } from './card-payments'
import { form, h, hidden, page, table, type Html } from './html'
import { AUTOMATIC, billChanged, otherBills, paidByCard } from './invoice-proposal'
import { planBecame, planCells, taxNotes, taxSaid } from './plan-line'
import { personName } from './shell'

const list = (parts: unknown[]) => parts.filter(Boolean).map(part => h`<span class="sub">${part}</span>`)
const inCurrency = (currency: string, own: string) => (cents: number) => currency === own ? money(cents, currency) : namedMoney(cents, currency)

export async function waitingPage(env: Bindings, actor: Actor, url: URL) {
  const { bills, lists, days, more, others, decided } = await waitingLines(env, actor), { currency: own, timezone } = (await business(env))!
  const decider = actor.kind === 'member' && can(actor, 'approve'), aside = asideNote(actor, timezone)
  // A bill that needs a look starts at "Not now", so the button alone never approves it.
  const cardsOf = (p: Row): Row[] => (p.bills ?? [p]).flatMap((bill: Row) => bill.cardPayment ? [bill.cardPayment] : []), signedOf = (p: Row): Row[] => [p.impact.invoice, ...(p.bills ?? [])].flatMap((bill: Row) => bill.signed ? [bill.signed] : [])
  const look = (p: Row) => !!(p.stale || signedOf(p).some(signed => signed.otherRevision?.length || signed.original?.length) || cardsOf(p).some(card => card.state !== 'waiting' || cardNeedsLook(card)) || foreignBill(p.impact.invoice.currency, own))
  const place = (p: Row) => p.setAside ? 2 : look(p) ? 0 : 1
  const billRow = (p: Row) => {
    const sale = p.impact.invoice, amount = inCurrency(sale.currency, own), card = p.cardPayment as Row | null, plan = p.bills ? planCells(p.bills, amount) : null
    return [h`<a href="/app/proposals/${p.id}">${p.title}</a>${list([`${sale.customer.name}, ${sale.customer.billing_email}${sale.customer.new ? ' (new customer)' : ''}`, ...(plan?.lines ?? sale.lines.map((line: Row) => `${line.description}: ${amount(line.amountCents)}`))])}`,
      plan ? plan.total : h`${amount(sale.totalCents)}${list([taxSaid(sale, amount), `due ${formatDate(sale.dueDate)}`])}`,
      plan ? plan.card : card ? billCard(card, amount) : 'No payment said. The bill asks for the money.',
      h`${aside(p.setAside)}${p.stale ? h`<strong>${billChanged(p)}</strong> Say no and ask for a new one.` : ''}${foreignBill(sale.currency, own) ?? ''}${sale.signed ? h`${list([sale.signed.note])}${otherBills(sale.signed)}` : ''}${sale.paymentNote ? h`<strong>${sale.paymentNote}</strong>` : ''}${sale.creditNote ? h` <strong>${sale.creditNote}</strong>` : ''}${list([...taxNotes(p.bills ?? [sale]), ...(plan?.mailed ?? [sale.emailTo ? `Emailed to ${sale.emailTo}` : 'Not emailed: issued-invoice email is off'])])}`,
      ...(decider ? [h`${hidden('proposal', p.id)}${hidden('line', '')}${hidden('seen', p.seen)}${answerFields({ start: p.setAside || look(p) ? 'later' : 'yes', yes: !p.stale })}`] : [])]
  }
  const details = [...new Set(bills.map(p => p.impact.invoice.paymentDetails as string | undefined).filter(Boolean))]
  const cards = lists.flatMap(p => p.cardPayments as Row[]).filter(line => line.state === 'fits')
  const kept = [...bills, ...cards].filter(row => row.setAside).length, doubted = bills.filter(p => !p.setAside && look(p)).length + cards.filter(line => !line.setAside && cardNeedsLook(line)).length
  const ready = bills.length + cards.length - kept - doubted
  const standing = [ready ? `${ready} ${ready === 1 ? 'line starts' : 'lines start'} at “Yes”.` : '', doubted ? `${doubted} ${doubted === 1 ? 'needs' : 'need'} a look first and ${doubted === 1 ? 'starts' : 'start'} at “Not now”.` : '', kept ? `${kept} ${kept === 1 ? 'was' : 'were'} set aside and ${kept === 1 ? 'stays' : 'stay'} at “Not now” until you change ${kept === 1 ? 'it' : 'them'}.` : ''].filter(Boolean).join(' ')
  const lines = h`${bills.length ? h`<section class="card" aria-labelledby="bills"><h2 id="bills">New bills</h2>
      ${table(['Bill', 'Total$', 'Paid by card', 'Before you say yes', ...(decider ? ['Your answer'] : [])], bills.toSorted((a, b) => place(a) - place(b)).map(p => billRow(p).map((cell, index) => index ? together(cell) : cell)))}
      ${details.map(text => h`<p>These payment details print on each bill above that still asks for money:</p><pre class="message">${text}</pre>`)}
      <p>${bills.some(p => !p.bills) ? 'A yes issues that bill today under its own number and records the card payment shown with it. ' : ''}${bills.some(p => p.bills) ? 'For a plan of bills one yes covers all of them, and each goes out once on the day shown. ' : ''}${bills.some(p => p.bills || !paidByCard(p)) ? `${AUTOMATIC} ` : ''}<a href="${PAYMENT_DETAILS_PATH}">Payment details</a></p></section>` : ''}
    ${lists.map(p => h`<section class="card"><h2><a href="/app/proposals/${p.id}">${p.title}</a></h2>
      ${cardPaymentTable(p.cardPayments, own, 'If you say yes', aside, decider ? line => h`${line.reference ? hidden('proposal', p.id) : ''}${cardAnswer(line)}` : undefined)}</section>`)}`
  return page('Waiting for your answer', actor, h`<p class="crumbs"><a href="/app/proposals">Proposals</a></p><h1>Waiting for your answer</h1>
    ${bills.length || lists.length ? h`<p>Answer each line. Only the lines with a yes are done, exactly as shown here. A line that changes meanwhile is not done and comes back. A no is told to whoever prepared it, with your reason. A line you leave at “Not now” stays there until you change it.</p>
      ${decider && standing ? h`<p><strong>${standing}</strong></p>` : ''}
      ${days.length ? daySums(days, own) : ''}
      ${decider ? form('proposals.decide', WAITING_PATH, lines, 'Save my answers', { primary: true }) : lines}
      ${more ? h`<p>${more} more wait${more === 1 ? 's' : ''}. They come here after these.</p>` : ''}` : h`<p>No new bill and no card payment waits.</p>`}
    ${others ? h`<p>${others === 1 ? '1 proposal of another kind waits' : `${others} proposals of other kinds wait`}, such as a new price or a credit. <a href="/app/proposals">Open Proposals</a> to answer.</p>` : ''}
    ${decided.length ? h`<section class="card" aria-labelledby="decided"><h2 id="decided">Decided in the last day</h2>${table(['Proposal', 'By', 'What became of it'], decided.map(p => [h`<a href="/app/proposals/${p.id}">${p.title}</a>`, personName(actor, p.decided_by), together(became(p, own))]))}</section>` : ''}`, { current: '/app/proposals', url })
}

/** A card machine prints one total for each day. This stands beside it, so one wrong slip shows in one number. */
function daySums(days: CardDay[], own: string) {
  const amounts = (day: CardDay) => inCurrency(day.currency, own)
  return h`<section class="card" aria-labelledby="days"><h2 id="days">Card payments by day</h2>
    <p>${NOT_SEEN} Hold each day’s total and number of slips beside the machine’s. The machine may also have sales that are not in Nectar. If the rest does not match, open the slips and find the one that differs.</p>
    ${table(['Paid on', 'Waiting here$', 'Already recorded$', 'Together$', 'Slips$'], days.map(day => [formatDate(day.day), amounts(day)(day.waitingCents), amounts(day)(day.recordedCents), h`<strong>${amounts(day)(day.waitingCents + day.recordedCents)}</strong>`, day.slips.length]))}
    <details class="facts"><summary>Slip by slip</summary>${table(['Paid on', 'Receipt reference', 'Amount$', 'Customer', 'In Nectar'], days.flatMap(day => day.slips.map(slip => [formatDate(day.day), slip.reference, amounts(day)(slip.amountCents), slip.customer, slip.waits ? 'Waits here' : 'Recorded'])))}</details></section>`
}

/** Read from the bill and the payments themselves, so it is right after a second press or a lost answer. */
function became(p: Row, own: string): Html | string {
  const missed = (p.payments ?? []).filter((line: Row) => line.state === 'not_recorded' && line.reference).map((line: Row) => line.reference).join(', ')
  if (missed) return h`${counts(p.payments)}. <strong>Not recorded: ${missed}.</strong> <a href="/app/proposals/${p.id}">See why.</a>`
  if (p.payments) return counts(p.payments)
  if (p.status === 'rejected') return p.decision_note ? `Refused: “${p.decision_note}”` : 'Refused'
  if (p.bills) return planBecame(p)
  if (p.invoice_status !== 'issued') return h`<strong>Approved but not issued.</strong> <a href="/app/invoices/${p.invoice}">Open it to issue it.</a>`
  const amount = inCurrency(p.currency, own), issued = h`Issued as <a href="/app/invoices/${p.invoice}">${p.number}</a>`
  return !p.balance_cents ? h`${issued}, paid.` : p.card_cents ? h`${issued}. ${amount(p.card_cents)} paid by card, ${amount(p.balance_cents)} still to pay.`
    : h`${issued}, ${amount(p.balance_cents)} unpaid.${p.card ? h` <strong>Its card payment ${p.card} is not on this bill.</strong> <a href="/app/proposals/${p.id}">See why.</a>` : ''}`
}
const counts = (payments: Row[]) => (['recorded', 'rejected', 'moved', 'already_recorded', 'not_recorded'] as const).map(state => [payments.filter((line: Row) => line.state === state).length, { recorded: 'recorded', rejected: 'refused', moved: 'left for later', already_recorded: 'already in', not_recorded: 'not recorded' }[state]] as const).filter(([n]) => n).map(([n, word]) => `${n} ${word}`).join(', ')
