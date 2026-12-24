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
import { approverAlert, memberPreferences } from '../notifications'
import { heldWhy } from '../planned-bill-reasons'
import { plannedBills, plannedOutside, type PlannedBill } from '../planned-bill-records'
import { NOT_BILLED } from '../standing-bills'
import { PAYMENT_DETAILS_PATH } from '../way-to-pay'
import { billCardNote } from './card-payments'
import { addresses, field, form, h, hidden, page, table, tag, type Html } from './html'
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
  // The bill opened here knows what became of the later ones since. Those still going out have their own card.
  const others = [...new Map([...bills.map(bill => bill.signed), p.impact.invoice.signed].flatMap(signed => [...(signed?.otherRevision ?? []), ...(signed?.original ?? [])]).map((row: Row) => [row.proposal, row])).values()].filter(row => !NOT_BILLED.includes(row.planned)), sale = bills.find(bill => bill.signed)?.signed, signedAs = bills.find(bill => bill.signed?.customer)?.signed?.customer as Row | undefined
  const recipients = [...new Set(bills.map(bill => bill.emailTo))], taxes = [...new Set(bills.map(bill => `${bill.tax.jurisdiction}${bill.tax.rate ? `, ${bill.tax.rate}%` : ', none'}`))], taxNotes = [...new Set(bills.flatMap(bill => bill.tax.note ? [bill.tax.note as string] : []))]
  return h`<h2>${bills.length === 1 ? 'A bill for a later day' : `${bills.length} bills, one approval`}</h2>
    <p>${customer.new ? h`Approval adds the customer ${customer.name} (${customer.external_id}), billed at ${customer.billing_email}.${made?.address ? h` Address: ${made.address}.` : ''}${made?.tax_exempt ? h` Recorded as tax exempt, reference ${made.tax_exempt_ref}.` : ''}`
      : h`For <a href="/app/customers/${customer.id}">${customer.name}</a> (${customer.external_id}), billed at ${bills.find(bill => ['planned', 'held'].includes(bill.status))?.emailTo ?? customer.billing_email}.`} ${foreign ? h`<strong>${foreign}</strong>` : `All amounts are in ${currency}.`}</p>
    ${table(['Issue day', 'Bill', 'Due', 'Before tax$', 'Tax$', 'Total$', 'Emailed to', 'Status'], [...bills.map(bill => [formatDate(bill.issueOn), h`${bill.lines.map(line => h`<div>${line.description}${line.taxable ? '' : ' (not taxed)'}</div>`)}<span class="sub">${bill.reference}</span>`, formatDate(bill.dueOn),
      amount(bill.subtotalCents), amount(bill.taxCents), amount(bill.totalCents), bill.emailTo ?? 'Not emailed', h`${tag(LABELS[bill.status])}${bill.reason ? h`<span class="sub">${bill.status === 'held' ? heldWhy(bill.reason) : bill.reason}</span>` : ''}`]),
      ...(bills.length > 1 ? [[h`<strong>All bills</strong>`, '', '', sum('subtotalCents'), sum('taxCents'), h`<strong>${sum('totalCents')}</strong>`, '', '']] : [])])}
    <p>Tax: ${taxes.join('; ')}.</p>${taxNotes.length ? h`<p>The bills print this about tax: ${taxNotes.join(' ')}</p>` : ''}
    ${bills.map(bill => billCardNote({ cardPayment: bill.cardPayment }, amount))}
    ${sale ? h`<h3>What was signed</h3><p>${sale.title || sale.agreement}, revision ${sale.revision}${sale.signedOn ? h`, signed ${formatDate(sale.signedOn)}` : ''}. ${notes.join(' ')}</p>${signedAs ? h`<p>The buyer signed as ${signedAs.name}, ${signedAs.billing_email}. These bills go to the customer record above.</p>` : ''}
      ${others.length ? h`<p><strong>Check before approving.</strong> These are already billed or waiting for the same sale:</p>${table(['Reference', 'Status', 'Total$'], others.map(row => [h`<a href="/app/proposals/${row.proposal}">${row.reference}</a>`, row.status, (foreign ? namedMoney : money)(row.total_cents, row.currency)]))}` : ''}` : ''}
    ${waits && p.impact.invoice.memo ? h`<p>Each bill prints the customer’s invoice memo saved on the day it goes out. Today it reads:</p><pre class="message">${p.impact.invoice.memo}</pre>` : ''}
    ${waits ? payingLater(p.impact.invoice) : ''}${waits && p.impact.invoice.creditNote ? h`<h3>Credit held</h3><p><strong>${p.impact.invoice.creditNote}</strong></p>` : ''}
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

/** The two changes a person can make to a bill, or to the rest of a plan, before it goes out. */
const changes = (here: string, name: 'plan' | 'proposal', value: string, what: string, day: string, reason = '') => h`${form('planned_bill.move', here, h`${hidden(name, value)}${field('New issue day', 'issue_on', { type: 'date', value: day })}`, `Move ${what}`, { layout: 'row-form', secondary: true })}${form('planned_bill.cancel', here, h`${hidden(name, value)}${field('Reason', 'reason', { value: reason })}`, `Cancel ${what}`, { layout: 'row-form', secondary: true })}`

/** Beside the decision on a new bill: approved bills of the same agreement that go out whatever is decided, and whether this approver hears of a bill that is held. */
export async function besideApproval(env: Bindings, actor: Actor, p: Row) {
  const standing = (p.impact.invoice?.stillPlanned ?? []) as Row[], decides = actor.kind === 'member' && can(actor, 'approve')
  const plans = [...new Set(standing.map(bill => bill.plan as string))].map(plan => standing.filter(bill => bill.plan === plan)).filter(bills => bills.length > 1)
  const inCurrency = standing.length ? await moneyFor(env) : money, here = `/app/proposals/${p.id}`, reason = `Replaced by ${p.impact.invoice?.reference}`
  const mailed = p.payload.bill_plan && p.status === 'pending' && decides ? (await memberPreferences(env, actor.id)).billrun_exceptions || (await approverAlert(env, actor.email)).statements.length > 0 : null
  return h`${standing.length ? h`<section class="card" aria-labelledby="standing"><h2 id="standing">Still going out for the same agreement</h2>
    <p><strong>${p.status === 'pending' ? 'Approving or rejecting this proposal does not stop these bills.' : 'This proposal did not stop these bills.'}</strong> A person approved them earlier, and each goes out by itself on its day. If the new bill takes the place of one, cancel or move that one${p.status === 'pending' ? ' before you approve' : ''}, or the customer is billed for both.</p>
    ${table(['Issue day', 'Bill', 'Total$', 'Status', ...(decides ? [''] : [])], standing.map(bill => [formatDate(bill.issue_on), h`<a href="/app/proposals/${bill.proposal}">${bill.title}</a><span class="sub">${bill.reference}, revision ${bill.revision}</span>`, inCurrency(bill.total_cents, bill.currency), tag(LABELS[bill.status]),
      ...(decides ? [h`<details><summary>Move or cancel</summary>${changes(here, 'proposal', bill.proposal, 'this bill', bill.issue_on, reason)}</details>`] : [])]))}
    ${decides ? plans.map(bills => h`<details><summary>Move or cancel all ${bills.length} bills of ${bills[0].title}</summary>${changes(here, 'plan', bills[0].plan, `all ${bills.length} bills`, bills[0].issue_on, reason)}</details>`) : ''}</section>` : ''}
    ${mailed === null ? '' : mailed ? h`<p class="hint">If Nectar holds a bill you approve here instead of sending it, it emails you at ${actor.email}.</p>`
      : h`<p class="hint"><strong>Your email for bills that did not go out is off</strong>, so Nectar will not write to you if it holds one. <a href="/app/more#notifications">Turn it on</a></p>`}`
}

const amounts = (detail: Row | undefined, currency: string, money: Money) => {
  const said = (of: Row) => `${money(of.total_cents, currency)}${detail!.approved.tax_rate !== detail!.now.tax_rate ? ` with ${of.tax_rate ? `${of.tax_rate}%` : 'no'} tax` : ''}`
  return detail?.approved ? ` Approved: ${said(detail.approved)}. Now: ${said(detail.now)}.` : ''
}
const outcome = (bill: PlannedBill, money: Money) => h`${bill.held ? h`<span class="sub">${heldWhy(bill.held.reason)}${amounts(bill.held.detail, bill.currency, money)}</span>`
  : bill.invoice ? h`<span class="sub"><a href="/app/invoices/${bill.invoice.id}">${bill.invoice.number}</a>, issued ${formatDate(bill.invoice.issue_date)}, ${money(bill.invoice.balance_cents, bill.currency)} unpaid. ${DELIVERY_LABELS[bill.invoice.delivery!.status as DeliveryState]}.</span>`
  : bill.cancelled?.reason ? h`<span class="sub">${bill.cancelled.reason}</span>` : ''}${bill.next && bill.status !== 'awaiting_approval' ? h`<p>${bill.next}</p>` : ''}`

export async function plannedBillsPage(env: Bindings, actor: Actor, url: URL) {
  const { bills, issue_hour, timezone, note, payment_note, more } = await plannedBills(env, actor, url), plan = url.searchParams.get('plan'), here = `/app/planned-bills${plan ? `?plan=${encodeURIComponent(plan)}` : ''}`
  const inCurrency = await moneyFor(env)
  const decides = actor.kind === 'member' && can(actor, 'approve'), open = bills.filter(bill => ['planned', 'held'].includes(bill.status))
  return page('Planned bills', actor, h`${can(actor, 'read') ? h`<p class="crumbs"><a href="/app/billing">Billing</a></p>` : ''}<h1>Planned bills</h1>
    <p class="lede">Approved bills Nectar issues by itself on their day, from ${hourText(issue_hour)} in ${timezone}.</p><p class="hint">${note}</p>${payment_note ? h`<p class="hint"><strong>${payment_note}</strong> <a href="${PAYMENT_DETAILS_PATH}">Payment details</a></p>` : ''}
    <section class="card">${table(['Issue day', 'Bill', 'Customer', 'Due', 'Total$', 'Status', ...(decides ? [''] : [])], bills.map(bill => [formatDate(bill.issue_on), h`${can(actor, 'read') ? h`<a href="/app/proposals/${bill.proposal}">${bill.title}</a>` : bill.title}<span class="sub">${bill.reference}</span>`, h`<a href="/app/customers/${bill.customer.id}">${bill.customer.name}</a>${open.includes(bill) && bill.email_to ? h`<span class="sub">${addresses(bill.email_to)}</span>` : ''}`, formatDate(bill.due_on), inCurrency(bill.total_cents, bill.currency), h`${tag(LABELS[bill.status])}${outcome(bill, inCurrency)}`,
      ...(decides ? [open.includes(bill) ? h`<details><summary>Move or cancel</summary>${changes(here, 'proposal', bill.proposal, 'this bill', bill.issue_on)}${!plan && open.some(other => other !== bill && other.plan === bill.plan) ? h`<p><a href="/app/planned-bills?plan=${bill.plan}">All remaining bills of this plan</a></p>` : ''}</details>` : ''] : [])]), { empty: 'No planned bills. An agent prepares them from a signed offer with several dates; a person approves them once.' })}${more ? h`<p class="hint">Only the first ${bills.length} are shown. Open a customer or a plan for the rest.</p>` : ''}</section>
    ${decides && plan && open.length > 1 ? h`<section class="card" aria-labelledby="rest"><h2 id="rest">The rest of this plan</h2><p>These act on the ${open.length} bills not issued yet. Moving them keeps the time between them. Issued invoices stay as they are.</p>${changes(here, 'plan', plan, 'all remaining bills', open.map(bill => bill.issue_on).sort()[0])}</section>` : ''}`, { current: '/app/billing', url })
}

/** Said on money pages whose figures leave approved later bills out. */
export async function plannedNote(env: Bindings, actor: Actor): Promise<Html | ''> {
  const planned = canRead(actor, 'invoices') && canRead(actor, 'customers') ? await plannedOutside(env) : null
  if (!planned) return ''
  const inCurrency = await moneyFor(env)
  return h`<p class="hint">Not included: <a href="/app/planned-bills">${planned.totals.map(row => `${row.bills} planned ${row.bills === 1 ? 'bill' : 'bills'}, ${inCurrency(row.total_cents, row.currency)}`).join('; ')}</a>. ${planned.note}</p>`
}
