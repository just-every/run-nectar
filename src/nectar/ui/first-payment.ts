// How moved-in customers can pay the first bill from here, on the Move in page.
import type { howCustomersPay } from '../movein/first-payment'
import { formatDate } from '../dates'
import { cents, check, form, h, table } from './html'

type Report = Awaited<ReturnType<typeof howCustomersPay>>['report']
/** The page names this many at a time; the API answer holds them all. */
const SHOWN = 50
const rest = (all: number) => all > SHOWN ? h`<p class="hint">The first ${SHOWN} of ${all}. The rest are in <code>howCustomersPay</code> of <a href="/api/nectar/shadow/check">the full check</a>.</p>` : ''

/** Each row came over from the Stripe customer it names, so the owner reads one list and links it at once. */
const linkTable = (list: Report['cardsToLink']['list'], tick: boolean) => table([...tick ? ['Link'] : [], 'Customer', 'Stripe customer', 'Stripe account'], list.map(row => [
  ...tick ? [h`<input type="checkbox" name="customers" value="${`${row.customerId} ${row.account_ref} ${row.stripe_customer_ref}`}" checked aria-label="Link ${row.customer}">`] : [], row.customer, row.stripe_customer_ref, row.account_ref]))

export const firstPaymentSection = (pay: Report, currency: string, owner: boolean) => !pay.customers ? '' : h`<h3 id="ways">How they pay the first bill here</h3>
  <p>${pay.withAWay} customer(s) have at least one way that works today and ${pay.withoutAWay} have none.${pay.nothingDue ? ` ${pay.nothingDue} owe nothing at first.` : ''} One customer can count under several ways.</p>
  ${table(['Way', 'Customers$', 'How it works'], [['Saved card in Stripe', pay.savedCard.customers, pay.savedCard.how], ['Pay page', pay.payPage.customers, pay.payPage.how], ['Bank transfer', pay.bankTransfer.customers, pay.bankTransfer.how]])}
  <p class="hint">${pay.invoiceEmail.how}</p>
  ${pay.noWay.length ? h`<h3>No way to pay yet</h3>${table(['Customer', 'First invoice here', 'Total$', 'Why', 'What to do'], pay.noWay.slice(0, SHOWN).map(row => [h`<a href="/app/customers/${row.customerId}">${row.customer}</a>`, formatDate(row.due), cents(row.totalCents, currency), row.why, row.do]))}${rest(pay.noWay.length)}` : ''}
  ${pay.cardsToLink.list.length ? h`<h3>Cards in Stripe to link</h3><p class="hint">${pay.cardsToLink.how}</p>${owner ? form('collection.customers.bind', '/app/import?check=yes#ways', h`${linkTable(pay.cardsToLink.list, true)}${check('Each ticked customer is the Stripe customer shown beside it', 'confirm')}`, 'Link the ticked cards', { primary: true })
    : h`<p>The owner links them.</p>${linkTable(pay.cardsToLink.list, false)}`}` : ''}`
