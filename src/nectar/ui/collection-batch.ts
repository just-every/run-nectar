// Charge saved cards for many due invoices: review a short list, confirm it
// once, read each outcome, go on with the next. The charges themselves are the
// ones on an invoice's own page.
import type { Bindings } from '../../auth.server'
import { requireOwner, type Actor } from '../actor'
import { NectarError, type Row } from '../core'
import { formatDate } from '../dates'
import { money } from '../decimal'
import type { Input } from '../input'
import { COLLECTION_BATCH, confirmCollectionBatch, dueCollections, prepareCollectionBatch, type DueInvoice } from '../payments/collection-batch'
import { check, describeError, h, hidden, page, table, tag, type Html } from './html'

const HERE = '/app/collect'
const OUTCOMES: Record<string, string> = { collected: 'Paid', declined: 'Card declined', customer_action_required: 'The bank wants the customer to confirm', uncertain: 'Not known yet', claimed: 'Not known yet', not_charged: 'Not charged' }
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const invoiceLink = (id: string, number: string) => h`<a class="mono" href="/app/invoices/${id}#collection">${number}</a>`

/** The sum of the rows, each currency by itself. */
function sums(rows: { currency: string; cents: number }[]) {
  const totals = new Map<string, number>()
  for (const row of rows) totals.set(row.currency.toUpperCase(), (totals.get(row.currency.toUpperCase()) ?? 0) + row.cents)
  return [...totals].map(([currency, cents]) => money(cents, currency)).join(' and ')
}
const owed = (rows: DueInvoice[]) => sums(rows.map(row => ({ currency: row.currency, cents: row.balance_cents })))
const post = (step: string, fields: unknown, submit: string, primary = true) =>
  h`<form method="post" action="${HERE}/${step}">${fields}<button type="submit" class="${primary ? 'primary' : 'secondary'}">${submit}</button></form>`

async function shell(env: Bindings, actor: Actor, url: URL, top: (due: Awaited<ReturnType<typeof dueCollections>>) => Html) {
  requireOwner(actor)
  const due = await dueCollections(env, actor)
  const rows = (list: DueInvoice[]) => list.map(row => [invoiceLink(row.id, row.number), row.customer_name, formatDate(row.due_date), money(row.balance_cents, row.currency)])
  return page('Charge saved cards', actor, h`<h1>Charge saved cards</h1>
    <p class="lede">${due.ready.length ? `${plural(due.ready.length, 'unpaid invoice')} due by ${formatDate(due.day)}, ${owed(due.ready)} in all.` : 'No due invoice is waiting for a card.'}${due.later.first ? ` ${plural(due.later.invoices, 'more invoice')} fall${due.later.invoices === 1 ? 's' : ''} due later, from ${formatDate(due.later.first)}.` : ''}</p>
    ${due.automatic ? h`<p class="hint">${plural(due.automatic, 'more due invoice')} ${due.automatic === 1 ? 'belongs' : 'belong'} to automatic charges, or to a customer who stopped them, and ${due.automatic === 1 ? 'is' : 'are'} never offered here.</p>` : ''}
    ${top(due)}
    ${due.tried.length ? h`<section class="card" aria-labelledby="tried"><h2 id="tried">Tried and still unpaid (${due.tried.length})</h2><p class="hint">These are not charged again from here. Open the invoice to see what is possible.</p>
      ${table(['Invoice', 'Customer', 'Due', 'Owed$', 'Result'], due.tried.map(row => [...rows([row])[0], tag(OUTCOMES[row.outcome] ?? row.outcome.replaceAll('_', ' '))]))}</section>` : ''}
    ${due.unbound.length ? h`<section class="card" aria-labelledby="unbound"><h2 id="unbound">No card here (${due.unbound.length})</h2><p class="hint">These customers have saved no card with you, so they pay another way.</p>${table(['Invoice', 'Customer', 'Due', 'Owed$'], rows(due.unbound))}</section>` : ''}
    <section class="card" aria-labelledby="due"><h2 id="due">Waiting (${due.ready.length})</h2>${table(['Invoice', 'Customer', 'Due', 'Owed$'], rows(due.ready), { empty: 'Nothing is waiting. Issued invoices appear here on the day they are due.' })}</section>`, { current: '/app/receivables', url })
}

const reviewNext = (after: string, left: number) => left ? post('review', hidden('after', after), `Review the next ${Math.min(COLLECTION_BATCH, left)}`) : ''

export const collectionBatchPage = (env: Bindings, actor: Actor, url: URL) => shell(env, actor, url, due => due.ready.length ? h`<section class="card">
  <p>Nectar reads each customer’s card at Stripe and shows it to you first. Nothing is charged until you confirm the list.</p>${reviewNext('', due.ready.length)}</section>` : h``)

type Review = Awaited<ReturnType<typeof prepareCollectionBatch>>
function reviewSection(review: Review): Html {
  const total = review.confirm && money(review.confirm.total_cents, review.currency!), n = review.requests.length
  const real = review.requests.some(row => row.review.livemode)
  return h`<section class="card" aria-labelledby="review"><h2 id="review">Check this list</h2>
    ${n ? h`<form method="post" action="${HERE}/review">${hidden('after', review.from)}
      ${table(['Invoice', 'Customer', 'Card', 'Amount$', 'Leave out'], review.requests.map(row => [invoiceLink(row.invoice_id, row.review.invoiceNumber), row.customer_name,
        `${row.review.card.brand} ending ${row.review.card.last4}, expires ${row.review.card.expMonth}/${row.review.card.expYear}`, money(row.amount_cents, row.currency.toUpperCase()), check(`Leave out ${row.customer_name}`, 'leave_out', { value: row.invoice_id })]))}
      <button type="submit" class="secondary">Review again without the ticked ones</button></form>
      ${real ? h`<p><strong>Real cards.</strong> Confirming takes real money.</p>` : ''}
      ${post('confirm', h`${review.confirm!.request.map(id => hidden('request', id))}${review.confirm!.basis_hash.map(hash => hidden('basis_hash', hash))}${hidden('count', String(n))}${hidden('total_cents', String(review.confirm!.total_cents))}${hidden('after', review.after)}
        ${check(`Charge exactly ${n === 1 ? 'this card' : `these ${n} cards`}, ${total} in all, once.`, 'confirm')}`, n === 1 ? 'Charge this card' : `Charge these ${n} cards`)}` : h`<p>None of these can be charged.</p>`}
    ${review.refused.length ? h`<h3>Left out, nothing charged</h3>${table(['Invoice', 'Customer', 'Why'], review.refused.map(row => [invoiceLink(row.invoice, row.number), row.customer, describeError(row.reason)]))}` : ''}
    ${n ? '' : reviewNext(review.after, review.left)}</section>`
}

function outcomeSection(outcomes: Row[], after: string, left: number): Html {
  const paid = outcomes.filter(row => row.status === 'collected'), others = outcomes.length - paid.length
  return h`<section class="card" aria-labelledby="done"><h2 id="done">${paid.length ? `${plural(paid.length, 'invoice')} paid, ${sums(paid.map(row => ({ currency: row.currency, cents: row.amount_cents })))}` : 'No invoice was paid'}</h2>
    ${others ? h`<p>${plural(others, 'invoice')} not paid. A result that is not known yet is never charged again: open the invoice and check the existing payment.</p>` : ''}
    ${table(['Invoice', 'Amount$', 'Result'], outcomes.map(row => [invoiceLink(row.invoice_id, row.review.invoiceNumber), money(row.amount_cents, row.currency.toUpperCase()),
      h`${tag(OUTCOMES[row.status] ?? row.status)}${row.reason ? h`<span class="sub">${describeError(row.reason)}</span>` : ''}`]))}
    ${reviewNext(after, left)}</section>`
}

/** A refusal of the whole list goes back to the page with its reason; nothing was charged. */
async function step(env: Bindings, run: () => Promise<Response>) {
  try { return await run() } catch (error) {
    if (!(error instanceof NectarError)) throw error
    return new Response(null, { status: 303, headers: { location: `${env.AUTH_ORIGIN}${HERE}?error=${encodeURIComponent(error.code)}`, 'cache-control': 'no-store' } })
  }
}

export const collectionBatchPosts = {
  [`${HERE}/review`]: (env: Bindings, actor: Actor, input: Input, url: URL) => step(env, async () => {
    const review = await prepareCollectionBatch(env, actor, input)
    return shell(env, actor, url, () => reviewSection(review))
  }),
  [`${HERE}/confirm`]: (env: Bindings, actor: Actor, input: Input, url: URL) => step(env, async () => {
    const { outcomes, after } = await confirmCollectionBatch(env, actor, input)
    return shell(env, actor, url, due => outcomeSection(outcomes, after, due.ready.filter(row => row.key > after).length))
  }),
}
