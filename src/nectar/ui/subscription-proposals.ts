import type { Row } from '../core'
import { addDays, formatDate, formatPeriod, localDate } from '../dates'
import { cents, h, table } from './html'

const subscriptionLink = (p: Row) => h`<p><a href="/app/subscriptions/${p.payload.subscription}">${p.impact.customer.name}’s subscription</a></p>`

export function subscriptionChangeBody(p: Row) {
  const { change, customer } = p.impact, money = (amount: number) => cents(amount, customer.currency)
  const lines = (rows: Row[]) => table(['Charge', 'From', 'To', 'Amount$'], rows.map(line => [line.description, formatDate(line.periodStart),
    formatDate(line.periodEnd ? addDays(line.periodEnd, -1) : null), money(line.amountCents)]), { empty: 'No fixed or seat charges.' })
  return h`<h2>Plan or seat change from ${formatDate(change.effectiveDate)}</h2>${subscriptionLink(p)}
    <div class="compare"><div><h3>Period ${formatPeriod(change.period.start, change.period.end)}, as it is: ${money(change.before.cents)}</h3>${lines(change.before.lines)}</div>
    <div><h3>With this change: ${money(change.after.cents)}</h3>${lines(change.after.lines)}</div></div>
    <p>Next full period from ${formatDate(change.nextPeriod.period.start)}: ${money(change.nextPeriod.cents)}</p>
    <p>Fixed and seat charges only, before tax. Approval changes the subscription and issues no bill. The next bills go out as before: by themselves where automatic issue is on, otherwise when a person approves them.</p>`
}

export function subscriptionCancelBody(p: Row, timezone: string) {
  const { cancellation, customer } = p.impact
  return h`<h2>Cancel from ${formatDate(cancellation.endDate)}</h2>${subscriptionLink(p)}
    <p>${cancellation.neverBegins ? 'It ends before its first day, so there is no service.' : h`Last day of service: ${formatDate(addDays(cancellation.endDate, -1))}.`} Reason: ${p.payload.reason}</p>
    <h3>What stops</h3>${table(['Item', 'Quantity$', 'Price$'], cancellation.items.map((item: Row) => [item.name, item.quantity, item.unitAmount === null ? '—' : cents(Math.round(Number(item.unitAmount) * 100), customer.currency)]))}
    ${cancellation.returned ? h`${returnedTable(cancellation.returned, customer.currency, timezone)}
      <p>Approval ends the subscription. It sends no further refund and issues no credit for the refunded days. No later period is billed.</p>`
      : cancellation.neverBegins ? h`<p>Approval ends the subscription. It never begins and nothing is billed for it.</p>`
      : h`<p>Approval ends the subscription. Invoices already issued stay owed, and service until that date is still billed.</p>`}`
}

/** Invoices for the ending service whose whole amount already went back. */
export const returnedTable = (returned: Row[], currency: string, timezone: string) => h`<h3>Already returned</h3>${table(['Invoice', 'Returned$', 'To', 'On', 'Credit note'],
  returned.flatMap(invoice => invoice.refunds.map((refund: Row) => [h`<a href="/app/invoices/${invoice.invoice}">${invoice.number}</a>`, h`${cents(refund.amountCents, currency)} of ${cents(invoice.totalCents, currency)}`,
    refund.destination === 'balance' ? 'Account credit' : 'Original payment', formatDate(localDate(refund.completedAt, timezone)), refund.credit])))}`
