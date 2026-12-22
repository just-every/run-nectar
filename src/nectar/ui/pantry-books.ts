// The person's side of the sales ledger: send what is new, then check a month
// and see each difference by name.
import type { Bindings } from '../../auth.server'
import { actorLabel, can, requireMember, type Actor } from '../actor'
import { requireBusiness } from '../business'
import { clockInstant } from '../clock'
import { commit, NectarError } from '../core'
import { addDays, addMonths, today } from '../dates'
import type { Input } from '../input'
import { checkBooks, type CheckAnswer } from '../ledger/books-check'
import { booksRefusal } from '../ledger/books-messages'
import { planSend, sendBooks, type SendAnswer } from '../ledger/books-send'
import { cents, field, h, hidden, page, table } from './html'

const path = '/app/pantry'
const PROBLEMS: Record<string, string> = {
  missing: 'Not in Pantry', changed: 'Different in Pantry', late: 'Recorded in a later month', waiting: 'Waiting for approval in Pantry',
  reversed: 'Reversed in Pantry', not_sent: 'Never sent', other_currency: 'Another currency', only_in_pantry: 'Only in Pantry', figures_differ: 'Nectar’s own figure differs',
}
const KINDS: Record<string, string> = {
  invoice: 'Invoice', credit: 'Credit note', payment: 'Payment', application: 'Payment or credit applied', refund: 'Refund',
  bad_debt: 'Write-off', recovery: 'Recovery', other: 'Other',
}
const FIGURES = { customersOwe: 'Customers owe', taxOnSales: 'Tax on sales', sales: 'Sales before tax', money: 'Money received less refunded' } as const

function refusalText(error: unknown) {
  if (!(error instanceof NectarError)) throw error
  const known = booksRefusal(error.code)
  const choices = (error.detail as { choices?: { id: string; name: string }[] } | undefined)?.choices
  return h`<p role="status">${known ? `${known.message} ${known.next}` : error.code.replaceAll('_', ' ')}${typeof error.detail === 'string' ? ` Pantry said: ${error.detail}` : ''}</p>
    ${choices ? h`<ul>${choices.map(choice => h`<li>${choice.name}</li>`)}</ul>` : ''}`
}

function checkResult(answer: CheckAnswer) {
  const { currency } = answer
  return h`<p role="status"><strong>${answer.agrees ? 'Nectar and Pantry agree.' : 'Nectar and Pantry do not agree.'}</strong> ${answer.from} to ${answer.to}, in ${currency}.</p>
    ${table(['Figure', 'Nectar$', 'Pantry$', 'Difference$'], Object.entries(FIGURES).map(([name, label]) => {
      const row = answer.figures[name as keyof typeof FIGURES]
      return [h`${label}${row.elsewhere ? h`<span class="sub">Pantry includes ${cents(row.elsewhere, currency)} recorded there directly</span>` : ''}`,
        cents(row.tool, currency), cents(row.pantry, currency), cents(row.difference, currency)]
    }))}
    ${answer.differences.length ? h`<h3>Differences</h3>${table(['Date', 'Record', 'Customer', 'Amount$', 'Problem'], answer.differences.map(row => [
      row.date ?? '—', h`${row.kind ? KINDS[row.kind] ?? row.kind : '—'}${row.number ? h`<span class="sub">${row.number}</span>` : ''}`, row.customer ?? '—',
      cents(row.amount, row.currency), h`${PROBLEMS[row.problem] ?? row.problem.replaceAll('_', ' ')}<span class="sub">${row.message}</span>`]))}` : ''}`
}

function sendResult(answer: SendAnswer) {
  const { recorded, attention, other, late } = answer
  return h`<p role="status">${recorded || attention.length ? `${recorded} recorded in Pantry.` : 'Nothing is new to send.'} ${answer.already} ${answer.already === 1 ? 'was' : 'were'} already there.${attention.length ? ` ${attention.length} need attention.` : ''}
      ${answer.stopped ? ` Sending stopped early. ${booksRefusal(answer.stopped)?.message ?? ''} Send again.` : answer.more ? ' More are waiting. Send again.' : ''}</p>
    ${attention.length ? h`<h3>Needs attention</h3>${table(['Record', 'Customer', 'What happened', 'Next'], attention.map(row => [
      h`${KINDS[row.kind]}${row.number ? h`<span class="sub">${row.number}</span>` : ''}`, row.customer, row.message, row.next]))}` : ''}
    ${late.length ? h`<h3>Recorded in a later month</h3>${table(['Record', 'Its date', 'Recorded on'], late.map(row => [row.number ?? row.id, row.date, row.recordedOn]))}` : ''}
    ${other.length ? h`<h3>Not sent</h3><p>These change what customers owe, but have no matching record in Pantry. Record them there by hand if the books need them.</p>${table(['Date', 'Customer', 'Amount$', 'Why'], other.map(row => [
      h`${row.date}${row.number ? h`<span class="sub">${row.number}</span>` : ''}`, row.customer, cents(row.amount, row.currency), row.reason]))}` : ''}`
}

export async function booksSection(env: Bindings, actor: Actor, url: URL, sent?: { answer?: SendAnswer; result: unknown }) {
  const day = today((await requireBusiness(env)).timezone, clockInstant(env))
  const asked = url.searchParams.get('month') ?? ''
  const month = /^[0-9]{4}-(0[1-9]|1[0-2])$/.test(asked) ? asked : ''
  let checked: unknown = ''
  if (month) {
    const from = `${month}-01`, end = addDays(addMonths(from, 1), -1)
    try { checked = checkResult(await checkBooks(env, from, end < day ? end : day)) } catch (error) { checked = refusalText(error) }
  }
  const again = sent?.answer?.after
  return h`<section class="card" id="books"><h2>Sales in Pantry</h2>
      <p>Send every invoice, credit note, payment, refund and write-off that Pantry does not hold yet. Nothing is recorded twice. Then check the month.</p>
      ${sent?.result ?? ''}
      ${can(actor, 'approve') ? h`<form method="post" action="${path}/send">${again ? hidden('after', again) : ''}
        ${field('Record entries from closed months on', 'record_late_on', { type: 'date', required: false, hint: 'Only when Pantry says a month is closed. Ask the accountant for a day in an open month.' })}
        <button type="submit" class="cta">Send what is new</button></form>` : ''}
    </section>
    <section class="card" id="check"><h2>Check a month</h2>
      <form method="get" action="${path}">${field('Month', 'month', { type: 'month', value: month || day.slice(0, 7) })}<button type="submit" class="secondary">Check</button></form>
      ${checked}
    </section>`
}

export async function sendBooksPage(env: Bindings, actor: Actor, input: Input, url: URL) {
  requireMember(actor, 'approve')
  let sent: { answer?: SendAnswer; result: unknown }
  try {
    const plan = await planSend(env, { recordLateOn: input.text('record_late_on', { optional: true, max: 10 }) || undefined, after: input.text('after', { optional: true }) || undefined })
    const answer = await sendBooks(env, 'person', plan, detail => commit(env, [], { actor: actorLabel(actor), action: 'pantry.send', subject: 'installation-business', detail }))
    sent = { answer, result: sendResult(answer) }
  } catch (error) { sent = { result: refusalText(error) } }
  return page('Pantry', actor, h`<p class="crumbs"><a href="${path}">Pantry</a></p><h1>Pantry</h1>${await booksSection(env, actor, url, sent)}`, { current: path, url })
}
