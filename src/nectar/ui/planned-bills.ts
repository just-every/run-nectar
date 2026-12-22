// The later bills of a sale: what one approval covers, what is planned, held and
// done, and the two changes a person can make before a bill goes out.
import type { Bindings } from '../../auth.server'
import { can, canRead, type Actor } from '../actor'
import type { planBills } from '../bill-plans'
import { requireBusiness } from '../business'
import type { Row } from '../core'
import { foreignBill } from '../currency'
import { formatDate } from '../dates'
import { money, namedMoney } from '../decimal'
import type { DeliveryState } from '../invoice-delivery-status'
import { heldWhy } from '../planned-bill-reasons'
import { plannedBills, plannedOutside, type PlannedBill } from '../planned-bill-records'
import { PAYMENT_DETAILS_PATH } from '../way-to-pay'
import { field, form, h, hidden, page, table, tag, type Html } from './html'
import { DELIVERY_LABELS } from './invoice-delivery'

const LABELS: Record<string, string> = { pending: 'Waiting for approval', awaiting_approval: 'Waiting for approval', approved: 'Planned', planned: 'Planned', held: 'Held', issued: 'Issued', rejected: 'Rejected', cancelled: 'Cancelled' }
const hourText = (hour: number) => `${String(hour).padStart(2, '0')}:00`

/** How the customer pays the bills still to go out. Each prints what is saved on its own day, not what was saved at approval. */
function payingLater(sale: Row) {
  return sale.paymentDetails ? h`<h3>How the customer pays</h3><p>Each bill prints the payment details saved on the day it goes out. Today they read:</p><pre class="message">${sale.paymentDetails}</pre>`
    : sale.paymentNote ? h`<h3>How the customer pays</h3><p><strong>${sale.paymentNote}</strong></p><p><a href="${PAYMENT_DETAILS_PATH}">Payment details</a></p>` : ''
}

/** The whole plan on the approval page: every bill with its day, amounts and recipient. `own` is the company's currency. */
export function billPlanBody(p: Row, day: string, own: string) {
  const bills = p.bills as Awaited<ReturnType<typeof planBills>>, { customer, currency } = p.impact.invoice, foreign = foreignBill(currency, own), amount = (cents: number) => (foreign ? namedMoney : money)(cents, currency), made = p.payload.new_customer as Row | undefined
  const waits = p.status === 'pending' || bills.some(bill => ['planned', 'held'].includes(bill.status))
  const sum = (key: 'subtotalCents' | 'taxCents' | 'totalCents') => amount(bills.reduce((total, bill) => total + bill[key], 0)), notes = [...new Set(bills.flatMap(bill => bill.signed ? [bill.signed.note as string] : []))]
  const others = [...new Map(bills.flatMap(bill => [...(bill.signed?.otherRevision ?? []), ...(bill.signed?.original ?? [])]).map((row: Row) => [row.proposal, row])).values()], sale = bills.find(bill => bill.signed)?.signed, signedAs = bills.find(bill => bill.signed?.customer)?.signed?.customer as Row | undefined
  const recipients = [...new Set(bills.map(bill => bill.emailTo))], tax = p.impact.invoice.tax
  return h`<h2>${bills.length === 1 ? 'A bill for a later day' : `${bills.length} bills, one approval`}</h2>
    <p>${customer.new ? h`Approval adds the customer ${customer.name} (${customer.external_id}), billed at ${customer.billing_email}.${made?.address ? h` Address: ${made.address}.` : ''}${made?.tax_exempt ? h` Recorded as tax exempt, reference ${made.tax_exempt_ref}.` : ''}`
      : h`For <a href="/app/customers/${customer.id}">${customer.name}</a> (${customer.external_id}), billed at ${customer.billing_email}.`} ${foreign ? h`<strong>${foreign}</strong>` : `All amounts are in ${currency}.`}</p>
    ${table(['Issue day', 'Bill', 'Due', 'Before tax$', 'Tax$', 'Total$', 'Emailed to', 'Status'], [...bills.map(bill => [formatDate(bill.issueOn), h`${bill.lines.map(line => h`<div>${line.description}${line.taxable ? '' : ' (not taxed)'}</div>`)}<span class="sub">${bill.reference}</span>`, formatDate(bill.dueOn),
      amount(bill.subtotalCents), amount(bill.taxCents), amount(bill.totalCents), bill.emailTo ?? 'Not emailed', h`${tag(LABELS[bill.status])}${bill.reason ? h`<span class="sub">${bill.status === 'held' ? heldWhy(bill.reason) : bill.reason}</span>` : ''}`]),
      ...(bills.length > 1 ? [[h`<strong>All bills</strong>`, '', '', sum('subtotalCents'), sum('taxCents'), h`<strong>${sum('totalCents')}</strong>`, '', '']] : [])])}
    <p>Tax: ${tax.jurisdiction}${tax.rate ? `, ${tax.rate}%` : ', none'}.</p>
    ${sale ? h`<h3>What was signed</h3><p>${sale.title || sale.agreement}, revision ${sale.revision}${sale.signedOn ? h`, signed ${formatDate(sale.signedOn)}` : ''}. ${notes.join(' ')}</p>${signedAs ? h`<p>The buyer signed as ${signedAs.name}, ${signedAs.billing_email}. These bills go to the customer record above.</p>` : ''}
      ${others.length ? h`<p><strong>Check before approving.</strong> These are already billed or waiting for the same sale:</p>${table(['Reference', 'Status', 'Total$'], others.map(row => [h`<a href="/app/proposals/${row.proposal}">${row.reference}</a>`, row.status, (foreign ? namedMoney : money)(row.total_cents, row.currency)]))}` : ''}` : ''}
    ${waits ? payingLater(p.impact.invoice) : ''}
    ${p.status === 'pending' ? h`<h3>What approval does</h3><p>Nectar issues each bill once, on its day, without asking again.${bills.some(bill => bill.issueOn <= day) ? ' A bill whose day has come is issued now.' : ''} ${recipients.some(Boolean) ? 'It emails each one as shown if invoice email is still on that day.' : 'It does not email them, because issued-invoice email is off.'}
      Approval covers these amounts only. If a total would differ on its day, Nectar holds that bill and says why. It gives no new permission to charge a card; a customer who already authorised automatic payment is charged under that authorisation. You can move or cancel a bill until it is issued.</p>`
      : p.status === 'approved' ? h`<p><a href="/app/planned-bills?plan=${p.payload.bill_plan}">Move or cancel the bills not issued yet</a></p>` : ''}`
}

type Money = typeof money
/** Beside the company's own currency, another one always names itself, so "$" is never read as the wrong dollar. */
const moneyFor = async (env: Bindings): Promise<Money> => {
  const own = (await requireBusiness(env)).currency
  return (cents, currency) => (currency === own ? money : namedMoney)(cents, currency)
}

const amounts = (detail: Row | undefined, currency: string, money: Money) => detail?.approved ? ` Approved: ${money(detail.approved.total_cents, currency)}. Now: ${money(detail.now.total_cents, currency)}.` : ''
const outcome = (bill: PlannedBill, money: Money) => h`${bill.held ? h`<span class="sub">${heldWhy(bill.held.reason)}${amounts(bill.held.detail, bill.currency, money)}</span>`
  : bill.invoice ? h`<span class="sub"><a href="/app/invoices/${bill.invoice.id}">${bill.invoice.number}</a>, issued ${formatDate(bill.invoice.issue_date)}, ${money(bill.invoice.balance_cents, bill.currency)} unpaid. ${DELIVERY_LABELS[bill.invoice.delivery!.status as DeliveryState]}.</span>`
  : bill.cancelled?.reason ? h`<span class="sub">${bill.cancelled.reason}</span>` : ''}${bill.next ? h`<p>${bill.next}</p>` : ''}`

export async function plannedBillsPage(env: Bindings, actor: Actor, url: URL) {
  const { bills, issue_hour, timezone, note, payment_note, more } = await plannedBills(env, actor, url), plan = url.searchParams.get('plan'), here = `/app/planned-bills${plan ? `?plan=${encodeURIComponent(plan)}` : ''}`
  const inCurrency = await moneyFor(env)
  const decides = actor.kind === 'member' && can(actor, 'approve'), open = bills.filter(bill => ['planned', 'held'].includes(bill.status))
  const changes = (name: 'plan' | 'proposal', value: string, what: string, day: string) => h`${form('planned_bill.move', here, h`${hidden(name, value)}${field('New issue day', 'issue_on', { type: 'date', value: day })}`, `Move ${what}`, { layout: 'row-form', secondary: true })}${form('planned_bill.cancel', here, h`${hidden(name, value)}${field('Reason', 'reason')}`, `Cancel ${what}`, { layout: 'row-form', secondary: true })}`
  return page('Planned bills', actor, h`${can(actor, 'read') ? h`<p class="crumbs"><a href="/app/billing">Billing</a></p>` : ''}<h1>Planned bills</h1>
    <p class="lede">Approved bills Nectar issues by itself on their day, from ${hourText(issue_hour)} in ${timezone}.</p><p class="hint">${note}</p>${payment_note ? h`<p class="hint"><strong>${payment_note}</strong> <a href="${PAYMENT_DETAILS_PATH}">Payment details</a></p>` : ''}
    <section class="card">${table(['Issue day', 'Bill', 'Customer', 'Due', 'Total$', 'Status', ...(decides ? [''] : [])], bills.map(bill => [formatDate(bill.issue_on), h`${can(actor, 'read') ? h`<a href="/app/proposals/${bill.proposal}">${bill.title}</a>` : bill.title}<span class="sub">${bill.reference}</span>`, h`<a href="/app/customers/${bill.customer.id}">${bill.customer.name}</a>`, formatDate(bill.due_on), inCurrency(bill.total_cents, bill.currency), h`${tag(LABELS[bill.status])}${outcome(bill, inCurrency)}`,
      ...(decides ? [open.includes(bill) ? h`<details><summary>Move or cancel</summary>${changes('proposal', bill.proposal, 'this bill', bill.issue_on)}</details>` : ''] : [])]), { empty: 'No planned bills. An agent prepares them from a signed offer with several dates; a person approves them once.' })}${more ? h`<p class="hint">Only the first ${bills.length} are shown. Open a customer or a plan for the rest.</p>` : ''}</section>
    ${decides && plan && open.length > 1 ? h`<section class="card" aria-labelledby="rest"><h2 id="rest">The rest of this plan</h2><p>These act on the ${open.length} bills not issued yet. Moving them keeps the time between them. Issued invoices stay as they are.</p>${changes('plan', plan, 'all remaining bills', open.map(bill => bill.issue_on).sort()[0])}</section>` : ''}`, { current: '/app/billing', url })
}

/** Said on money pages whose figures leave approved later bills out. */
export async function plannedNote(env: Bindings, actor: Actor): Promise<Html | ''> {
  const planned = canRead(actor, 'invoices') && canRead(actor, 'customers') ? await plannedOutside(env) : null
  if (!planned) return ''
  const inCurrency = await moneyFor(env)
  return h`<p class="hint">Not included: <a href="/app/planned-bills">${planned.totals.map(row => `${row.bills} planned ${row.bills === 1 ? 'bill' : 'bills'}, ${inCurrency(row.total_cents, row.currency)}`).join('; ')}</a>. ${planned.note}</p>`
}
