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
import { cents, field, h, hidden, page, select, table } from './html'

const path = '/app/pantry'
const PROBLEMS: Record<string, string> = {
  missing: 'Not in Pantry', changed: 'Different in Pantry', late: 'Recorded in a later month', waiting: 'Waiting for approval in Pantry',
  reversed: 'Reversed in Pantry', not_sent: 'Never sent', other_currency: 'Another currency', only_in_pantry: 'Only in Pantry', figures_differ: 'Nectar’s own figure differs',
  rate_needed: 'Needs a rate', amount_needed: 'Needs the amount at the bank', waits_for: 'Waits for its invoice',
}
/** What a person does, where the ledger's own words tell an agent which argument to send. */
const PERSON_NEXT: Record<string, unknown> = {
  rate_needed: h`Record the rate published for its day in <a href="/app/reports/currency">Currency reporting</a>, then send again. Never estimate one.`,
  amount_needed: 'Nectar knows it when the payment is recorded from the bank’s statement. Otherwise ask an agent to send it with the amount on the statement.',
}
/** The field that carries each account a send can ask for. */
const ACCOUNT_FIELDS: Record<string, [name: string, label: string]> = {
  incomeAccountId: ['income_account', 'Account for sales'], bankAccountId: ['bank_account', 'Bank account'],
  badDebtAccountId: ['bad_debt_account', 'Account for bad debts'], exchangeAccountId: ['exchange_account', 'Account for exchange gains and losses'],
}
const KINDS: Record<string, string> = {
  invoice: 'Invoice', credit: 'Credit note', payment: 'Payment', application: 'Payment or credit applied', refund: 'Refund',
  bad_debt: 'Write-off', recovery: 'Recovery', other: 'Other',
}
const FIGURES = { customersOwe: 'Customers owe', taxOnSales: 'Tax on sales', sales: 'Sales before tax', money: 'Money received less refunded' } as const

/** `sent` holds what the person already filled in, for a send that still asks for an account. */
function refusalText(error: unknown, sent: Record<string, string | undefined> = {}) {
  if (!(error instanceof NectarError)) throw error
  const known = booksRefusal(error.code)
  const { choices, argument = '', why = '' } = (error.detail ?? {}) as { choices?: { id: string; name: string }[]; argument?: string; why?: string }
  const [name, label] = ACCOUNT_FIELDS[argument] ?? []
  if (name && choices?.length) return h`<form method="post" action="${path}/send"><p role="status">Nothing was sent. Choose the account in Pantry for this and send again.</p>
    ${Object.entries(sent).map(([key, value]) => value && key !== name ? hidden(key, value) : '')}
    ${select(label!, name, choices.map(choice => ({ value: choice.id, label: choice.name })), '', { blank: 'Choose', hint: why })}<button type="submit" class="secondary">Send with this account</button></form>`
  return h`<p role="status">${known ? `${known.message} ${known.next}` : error.code.replaceAll('_', ' ')}${typeof error.detail === 'string' ? ` Pantry said: ${error.detail}` : ''}</p>`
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
      cents(row.amount, row.currency), h`${PROBLEMS[row.problem] ?? row.problem.replaceAll('_', ' ')}<span class="sub">${PERSON_NEXT[row.problem] ?? row.message}</span>`]))}` : ''}
    ${answer.currencies.length ? h`<h3>In other currencies</h3>${table(['Currency', 'Customers owe$', 'Pantry$', `Owed in ${currency}$`, 'Exchange gain or loss$'], answer.currencies.map(row => [
      row.currency, cents(row.customersOwe.tool, row.currency), cents(row.customersOwe.pantry, row.currency), cents(row.inBooks.customersOwe, currency), cents(row.inBooks.exchangeGain, currency)]))}` : ''}
    ${answer.outsideBooks.length ? h`<h3>Not in these books</h3><p>These are no difference. Pantry has no place for them in this period.</p>${table(['Date', 'Record', 'Customer', 'Amount$', 'Why'], answer.outsideBooks.map(row => [
      row.date, h`${KINDS[row.kind] ?? row.kind}${row.number ? h`<span class="sub">${row.number}</span>` : ''}`, row.customer, cents(row.amount, row.currency), h`${row.message}<span class="sub">${row.next}</span>`]))}` : ''}`
}

function sendResult(answer: SendAnswer) {
  const { recorded, attention, other, late } = answer
  return h`<p role="status">${recorded || attention.length ? `${recorded} recorded in Pantry.` : 'Nothing is new to send.'} ${answer.already} ${answer.already === 1 ? 'was' : 'were'} already there.${attention.length ? ` ${attention.length} need attention.` : ''}
      ${answer.stopped ? ` Sending stopped early. ${booksRefusal(answer.stopped)?.message ?? ''} Send again.` : answer.more ? ' More are waiting. Send again.' : ''}</p>
    ${attention.length ? h`<h3>Needs attention</h3>${table(['Record', 'Customer', 'What happened', 'Next'], attention.map(row => [
      h`${KINDS[row.kind]}${row.number ? h`<span class="sub">${row.number}</span>` : ''}`, row.customer, row.message, PERSON_NEXT[row.code] ?? row.next]))}` : ''}
    ${late.length ? h`<h3>Recorded in a later month</h3>${table(['Record', 'Its date', 'Recorded on'], late.map(row => [row.number ?? row.id, row.date, row.recordedOn]))}` : ''}
    ${other.length ? h`<h3>Not sent</h3><p>These change what customers owe, but have no matching record in Pantry. Record them there by hand if the books need them.</p>${table(['Date', 'Customer', 'Amount$', 'Why'], other.map(row => [
      h`${row.date}${row.number ? h`<span class="sub">${row.number}</span>` : ''}`, row.customer, cents(row.amount, row.currency), h`${row.reason}${row.next ? h`<span class="sub">${row.next}</span>` : ''}`]))}` : ''}`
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
  const filled = Object.fromEntries(['record_late_on', 'after', ...Object.values(ACCOUNT_FIELDS).map(([name]) => name)].map(name => [name, input.text(name, { optional: true, max: 200 }) || undefined]))
  try {
    const accounts = Object.fromEntries(Object.entries(ACCOUNT_FIELDS).map(([argument, [name]]) => [argument, filled[name]]))
    const plan = await planSend(env, { ...accounts, recordLateOn: filled.record_late_on, after: filled.after })
    const answer = await sendBooks(env, 'person', plan, detail => commit(env, [], { actor: actorLabel(actor), action: 'pantry.send', subject: 'installation-business', detail }))
    sent = { answer, result: sendResult(answer) }
  } catch (error) { sent = { result: refusalText(error, filled) } }
  return page('Pantry', actor, h`<p class="crumbs"><a href="${path}">Pantry</a></p><h1>Pantry</h1>${await booksSection(env, actor, url, sent)}`, { current: path, url })
}
