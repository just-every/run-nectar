// Charge saved cards: every bill that can be charged now, read and ticked by the
// owner, charged with one yes; then what each card answered.
import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { formatDate } from '../dates'
import { stripeReports } from '../money-taken-back'
import { chargeableBills } from '../payments/listed'
import { NOT_SENT } from '../payments/state'
import { cents, form, h, hidden, raw, table } from './html'

export const CARD_CHARGES_PATH = '/app/card-charges'
/** After a press the address names the ticked bills that press did not reach, each by the start of its ID. */
export const LEFT_KEY = 10
const WHY: Record<string, string> = {
  no_stripe_key: 'No Stripe account is connected here.',
  not_linked: 'Not linked to a Stripe customer yet.',
  no_card: 'Stripe holds no default card for them.',
  unusable: 'Their card has expired or was refused for good.',
  chosen_older_words: 'They allowed their card under earlier words. Decide on the bill’s own page.',
  unknown: 'Stripe did not answer. Reload to ask again.',
}
const RESULT: Record<string, string> = { collected: 'Paid', declined: 'Card declined.', customer_action_required: 'The bank wants the customer to approve it.', claimed: 'Not known yet. Check it on the bill.', uncertain: 'Not known yet. Check it on the bill.' }

const sums = (rows: { currency: string; amountCents: number }[]) => {
  const totals = new Map<string, number>()
  for (const row of rows) totals.set(row.currency, (totals.get(row.currency) ?? 0) + row.amountCents)
  return [...totals].map(([currency, total]) => cents(total, currency)).join(' and ')
}
const bills = (n: number) => `${n} bill${n === 1 ? '' : 's'}`

export async function cardChargesScreen(env: Bindings, actor: Actor, url: URL) {
  const { asOf, ready, without, recent, automatic, paused } = await chargeableBills(env, actor)
  type Bill = (typeof ready)[number] & { currency: string; amountCents: number; moneyHeld: boolean; heldCents: number; waitingCents: number; payerCents: number; printsPaymentDetails: boolean; compareWithStripe: boolean; comparedWithStripe: boolean; evidence: number }
  const rows = ready as Bill[], owed = without as Bill[], live = rows.some(row => row.livemode)
  const due = rows.filter(row => row.due <= asOf), later = rows.length - due.length
  // Once the owner has chosen, a bill they unticked stays unticked.
  const chosen = url.searchParams.get('left')?.split('.'), left = chosen ? rows.filter(row => chosen.includes(row.invoice.slice(0, LEFT_KEY))) : null
  // Their own money may already pay it: a person looks at that before the card pays again.
  const needsReview = (row: Bill) => row.moneyHeld || row.heldCents > 0 || row.waitingCents > 0 || row.payerCents > 0 || row.evidence > 0 && !row.comparedWithStripe, looks = due.filter(needsReview), compares = due.filter(row => row.comparedWithStripe), prints = due.filter(row => row.printsPaymentDetails).length
  // The previous selection can predate a transfer or a new comparison task, and closing that task ticks nothing.
  const ticks = (row: Bill) => (left ? left.includes(row) : row.due <= asOf) && !needsReview(row) && !row.comparedWithStripe
  const remaining = left?.filter(ticks)
  const see = (row: Bill) => row.moneyHeld ? '' : h` <a href="/app/invoices/${row.invoice}#held-credit">See it on the bill</a>`
  const beside = (row: Bill) => h`
    ${row.moneyHeld ? h`<span class="sub"><strong>Charge paused.</strong> <a href="/app/invoices/${row.invoice}#held-credit">Review the money</a></span>`
      : row.heldCents > 0 ? h`<span class="sub"><a href="/app/invoices/${row.invoice}#held-credit">${cents(row.heldCents, row.currency)} kept apart</a> from this bill. Check before ticking.</span>`
        : row.evidence > 0 && !row.comparedWithStripe && !row.waitingCents && !row.payerCents ? h`<span class="sub"><a href="/app/invoices/${row.invoice}#recv">Money was kept apart</a> from this bill before. Check before ticking.</span>` : ''}
    ${row.waitingCents > 0 ? h`<span class="sub">${cents(row.waitingCents, row.currency)} in transfers to check.${see(row)}</span>` : ''}
    ${row.payerCents > 0 ? h`<span class="sub">${cents(row.payerCents, row.currency)} with ${row.payer ?? 'a branch on this bill'}, not on a bill.${see(row)}</span>` : ''}
    ${row.compareWithStripe ? h`<span class="sub">Stripe Billing took money for these days too. <a href="/app/receivables#tasks">Compare both sides first</a></span>`
      : row.comparedWithStripe ? h`<span class="sub">Stripe Billing took money for these days before. <a href="/app/receivables#tasks">Check what was decided</a> before ticking.</span>` : ''}`
  const who = (row: Bill) => h`<a href="/app/customers/${row.customerId}">${row.customer}</a>${row.payer ? h`<span class="sub">Paid by ${row.payer}</span>` : ''}`
  const bill = (row: Bill) => h`<a href="/app/invoices/${row.invoice}">${row.number}</a>`
  const selection = table(['Charge', 'Customer', 'Bill', 'Due', 'Card', 'Amount$'], rows.map(row => [
    row.moneyHeld ? h`<a href="/app/invoices/${row.invoice}#held-credit">On hold</a>` : h`<input type="checkbox" name="charges" value="${row.charge}"${ticks(row) ? raw(' checked') : ''} aria-label="Charge ${row.customer}, ${row.number}">`, h`${who(row)}${beside(row)}`, bill(row), formatDate(row.due), `${row.card.brand} ending ${row.card.last4}`, cents(row.amountCents, row.currency)]))
  return h`<h1>Charge saved cards</h1>
    <p>None of these cards is charged until you say so. Read this list, untick what should wait, and charge the rest once.</p>
    ${automatic ? h`<p class="hint">${automatic} more due bill${automatic === 1 ? ' belongs' : 's belong'} to automatic charges, or to a customer who stopped them, and ${automatic === 1 ? 'is' : 'are'} never offered here.</p>` : ''}
    ${stripeReports(env) || !rows.length && !recent.length ? '' : h`<p class="hint">Stripe does not report to Nectar yet. Until its webhook for payments is set up, a card dispute or a refund you make in Stripe stays unknown here and the bill stays paid, and nobody is told when Stripe Billing still charges a plan that moved here.</p>`}
    <section class="card" aria-labelledby="ready"><h2 id="ready">Bills with a saved card</h2>
      ${rows.length ? h`<p>${due.length ? `${bills(due.length)} due by ${formatDate(asOf)}, ${sums(due)} in all.` : 'No bill is due yet.'}${later ? ` ${bills(later)} more ${later === 1 ? 'is' : 'are'} due later and not ticked.` : ''}${live? h` <strong>These are real cards. Charging takes real money.</strong>` : ' These are test cards. No real money moves.'}</p>
        ${looks.length ? h`<p><strong>${bills(looks.length)} due ${looks.length === 1 ? 'is' : 'are'} not ticked: there is money to check for ${looks.length === 1 ? 'that customer' : 'those customers'}.</strong> Charging the card as well can take more than they owe.</p>` : ''}
        ${compares.length ? h`<p><strong>${bills(compares.length)} due ${compares.length === 1 ? 'is' : 'are'} not ticked: Stripe Billing took money for days ${compares.length === 1 ? 'it covers' : 'they cover'}.</strong> Compare both sides first, also when the follow-up task is done. Pause affected schedules in Stripe yourself.</p>` : ''}
        ${prints ? h`<p>${bills(prints)} due ${prints === 1 ? 'prints' : 'print'} your payment details, so a transfer for ${prints === 1 ? 'it' : 'them'} can already be on its way. Nectar knows only transfers that were recorded here. Record your bank’s latest lines before you charge.</p>` : ''}
        ${left && remaining ? h`<p role="status"><strong>${left.length ? `${bills(left.length)} you ticked, ${sums(left)}, ${left.length === 1 ? 'was' : 'were'} not reached yet. ${remaining.length === left.length ? 'Check the remaining selection before you charge.' : `${bills(left.length - remaining.length)} left unticked for review. Check the money held and any Stripe tasks first.`}` : 'No remaining selection is available here. Check the invoices and charge results.'}</strong></p>` : ''}
        ${rows.some(row => !row.moneyHeld) ? form('collection.charge', `${CARD_CHARGES_PATH}?left={left}#answers`, h`${selection}
          ${hidden('confirm', 'true')}<p class="hint">Each ticked card is charged once, for exactly the amount shown. If the amount or the card changed since you opened this page, that one is left out. A long list takes several goes: check the remaining selection each time.</p>`, 'Charge the ticked cards', { primary: true }) : selection}`
        : h`<p class="empty">No bill can be charged to a saved card now.</p>`}</section>
    ${paused.length ? h`<section class="card" id="paused" aria-labelledby="paused-title"><h2 id="paused-title">Automatic charges waiting for you</h2>
      <p>Nectar would charge ${paused.length === 1 ? 'this bill' : 'these bills'} by itself, but Stripe Billing took money for the same days, or money was kept apart. Nothing is taken until you release each one on its own page.</p>
      ${table(['Customer', 'Bill', 'Due', 'Why', 'Amount$'], (paused as (Bill & { comparedWithStripe: boolean })[]).map(row => [who(row), h`<a href="/app/invoices/${row.invoice}#automatic-charge">${row.number}</a>`, formatDate(row.due), row.comparedWithStripe ? 'Compare with Stripe' : 'Money kept apart', cents(row.amountCents, row.currency)]))}</section>` : ''}
    <section class="card" aria-labelledby="answers"><h2 id="answers">What the cards answered</h2>
      <p class="hint">Charges of the last day, and every earlier one that did not go through and is still owed. A customer’s new card is charged on the bill’s own page.</p>
      ${table(['Customer', 'Bill', 'Amount$', 'Answer'], (recent as Bill[]).map(row => [h`<a href="/app/customers/${row.customer_id}">${row.customer}</a>`, h`<a href="/app/invoices/${row.invoice_id}#collection">${row.number}</a>`, cents(row.amount_cents, row.currency),
        h`${row.error_code === NOT_SENT ? 'Not charged: nothing reached Stripe. Check the bill, then charge it again above.' : RESULT[row.status] ?? row.status}${['declined', 'customer_action_required'].includes(row.status) ? row.owed ? ' The bill is still owed.' : ' Nothing is owed on the bill any more.' : ''}${row.error_code && row.error_code !== NOT_SENT && row.status !== 'collected' ? h`<span class="sub">${(row.decline_code ?? row.error_code).replaceAll('_', ' ')}</span>` : ''}`]), { empty: 'No card was charged in the last day.' })}</section>
    ${owed.length ? h`<section class="card" aria-labelledby="without"><h2 id="without">Owed, but not by card</h2><p>${bills(owed.length)}, ${sums(owed)} in all.${owed.some(row => row.why === 'not_linked') ? raw(' Customers moved in from Stripe are linked on <a href="/app/import?check=yes#ways">Move in</a>.') : ''}</p>
      ${table(['Customer', 'Bill', 'Due', 'Amount$', 'Why'], owed.map(row => [who(row), bill(row), formatDate(row.due), cents(row.amountCents, row.currency), WHY[row.why] ?? row.why]))}</section>` : ''}`
}
