// A plan of bills on the page that answers many at once. One yes covers all of
// its bills, so the line shows each of them as the plan's own page does.
import type { Row } from '../core'
import { formatDate } from '../dates'
import { heldWhy } from '../planned-bill-reasons'
import { billCard } from './card-payments'
import { h, type Html } from './html'

type Amount = (cents: number) => string
const subs = (parts: unknown[]) => parts.filter(Boolean).map(part => h`<span class="sub">${part}</span>`)
const once = (texts: string[]) => [...new Set(texts)]

/** The tax of one bill, with the rate and what it prints about tax. */
export const taxSaid = (sale: Row, amount: Amount) => sale.taxCents ? `with ${amount(sale.taxCents)} tax (${sale.tax.jurisdiction}${sale.tax.rate ? `, ${sale.tax.rate}%` : ''})` : 'no tax'
export const taxNotes = (sales: Row[]) => once(sales.flatMap(sale => sale.tax?.note ? [sale.tax.note as string] : [])).map(note => `Prints about tax: ${note}`)

export function planCells(bills: Row[], amount: Amount) {
  const total = bills.reduce((sum, bill) => sum + bill.totalCents, 0), tax = bills.reduce((sum, bill) => sum + bill.taxCents, 0), cards = bills.filter(bill => bill.cardPayment)
  return {
    lines: bills.map(bill => `${formatDate(bill.issueOn)}: ${bill.lines.map((line: Row) => line.description).join(', ')}, ${amount(bill.totalCents)} ${taxSaid(bill, amount)}, due ${formatDate(bill.dueOn)}`),
    total: h`${amount(total)}${subs([`${bills.length} ${bills.length === 1 ? 'bill' : 'bills'}, one yes`, tax ? `with ${amount(tax)} tax` : 'no tax'])}`,
    card: cards.length ? h`${cards.map(bill => h`<div>${bill.reference}: ${billCard(bill.cardPayment, amount)}</div>`)}` : 'No payment said. Each bill asks for its money.',
    mailed: once(bills.map(bill => bill.emailTo ? `Each is emailed to ${bill.emailTo} on its day` : 'Not emailed: issued-invoice email is off')),
  }
}

/** What became of a plan that was answered. */
export function planBecame(p: Row): Html {
  const count = (status: string) => p.bills.filter((bill: Row) => bill.status === status).length, held = p.bills.filter((bill: Row) => bill.status === 'held')
  const said = ([['issued', 'issued'], ['planned', 'planned for later'], ['cancelled', 'cancelled']] as const).map(([status, word]) => [count(status), word] as const).filter(([n]) => n).map(([n, word]) => `${n} ${word}`)
  return h`${said.join(', ')}${held.length ? h` <strong>${held.length} held: ${heldWhy(held[0].reason)}</strong>` : ''} <a href="/app/planned-bills?plan=${p.plan}">See each bill</a>`
}
