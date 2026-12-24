// The move from the previous biller as the company's agent may read it: what can
// start here, what is held and why, and how each customer pays the first bill.
// Uploading, starting and undoing stay a signed-in person's work.
import type { Bindings } from '../../auth.server'
import type { JsonSchema } from '../../modules/agent-door/index.ts'
import type { Row } from '../core'
import { movedFrom, moveCheck, WHOLE_LIST } from '../movein/cutover'
import { PAY_WAYS } from '../movein/first-payment'
import { MOVE_SOURCES, moveSourceName, type MoveSource } from '../movein/sources'
import { bookRead, closed, date, flag, integer, list, projection, text } from './book-reads'

export const moveScope = 'read.move_check' as const
const PAGE = 50
const orNull = (type: string) => ({ type: ['null', type] })
// An imported record's ID is 32 hex digits without the dashes of a UUID.
const id = { ...text, pattern: '^[0-9a-f-]{32,36}$' }, person = { customer: text, customerId: id }, bill = { due: orNull('string'), currency: text, totalCents: orNull('integer') }
const LISTS = {
  no_way: closed({ ...person, ...bill, why: text, do: text }),
  ready: closed({ ...person, subscription: id, cutover: date, ...bill, payBy: { type: ['array', 'null'], items: { enum: [...PAY_WAYS] } }, attention: orNull('string') }),
  held: closed({ ...person, subscription: id, cutover: date, reasons: list(text) }),
  ending: closed({ ...person, subscription: id, ends: date }),
  cards_to_link: closed({ ...person, stripeCustomer: text, stripeAccount: text }),
  open_invoices: closed({ customer: text, number: orNull('string'), currency: text, remainingCents: integer, due: orNull('string') }),
  open_disputes: closed({ customer: text, currency: text, amountCents: integer, status: text, replyBy: orNull('string') }),
} satisfies Record<string, JsonSchema>
type List = keyof typeof LISTS | 'started'
type Check = Awaited<ReturnType<typeof moveCheck>>

function rowsOf(which: List, check: Check): Row[] {
  const who = (row: Row) => ({ customer: row.customer, customerId: row.customerId }), { howCustomersPay: pay, stays } = check
  const billed = (row: Row) => ({ ...who(row), subscription: row.subscription, cutover: row.cutover, due: row.firstInvoice?.due ?? null, currency: row.currency, totalCents: row.firstInvoice?.totalCents ?? null, payBy: row.payBy, attention: row.attention ?? null })
  switch (which) {
    case 'no_way': return pay.noWay
    case 'ready': return check.ready.map(billed)
    case 'started': return check.started.map(billed)
    case 'held': return check.held.map(row => ({ ...who(row), subscription: row.subscription, cutover: row.cutover, reasons: row.reasons }))
    case 'ending': return check.ending.map(row => ({ ...who(row), subscription: row.subscription, ends: row.ends }))
    case 'cards_to_link': return pay.cardsToLink.list.map(row => ({ ...who(row), stripeCustomer: row.stripe_customer_ref, stripeAccount: row.account_ref }))
    case 'open_invoices': return stays.openInvoices.map(row => ({ customer: row.customer, number: row.number, currency: row.currency, remainingCents: row.remainingCents, due: row.due }))
    case 'open_disputes': return stays.openDisputes.map(row => ({ customer: row.customer, currency: row.currency, amountCents: row.amountCents, status: row.status, replyBy: row.replyBy }))
  }
}

const journalGuidance = 'Even with zero held subscriptions, this check cannot clear a move. It excludes Recurly accounts and cannot tell whether an import, undo or rollback is complete. Ask the owner to inspect the Move journal at /app/import#jobs and the erasure journal. Pause billing and collection for unresolved accounts in both services. A new draft cannot verify the original usage, charges or tax.'

function nextStep({ source, summary, started, howCustomersPay: pay }: Check) {
  const biller = moveSourceName(source), page = `/app/import?source=${source}&check=yes`
  const steps = [
    `${biller} subscription cutover only. ${journalGuidance}`,
    ...pay.withoutAWay ? [`${pay.withoutAWay} customer(s) have no way to pay the first bill: list no_way names each with what a person does.`] : [],
    ...pay.cardsToLink.customers ? [`The owner can link ${pay.cardsToLink.customers} card(s) from Stripe at ${page}.`] : [],
    ...summary.ready ? [`Only the owner starts the ready subscriptions at ${page}, once finance clears every included account. In ${biller}, a person then sets each one to cancel at the end of its period before its cutover date.`] : [],
    ...started.length ? [`Nectar cannot see whether ${biller} has stopped. A person sends a fresh ${biller} subscriptions list to shadow.handover (${WHOLE_LIST[source]}), which names every subscription that both would bill or neither would.`] : [],
    ...summary.held ? [`List held says why each stays in ${biller} for now.`] : [],
  ]
  return steps.join(' ')
}

const way = closed({ customers: integer, how: text })
export const moveCheckTool = (env: Bindings) => bookRead<{ list?: List; page?: number; source?: MoveSource }>(env, moveScope, {
  name: 'nectar.move.check', title: 'Check subscription cutover for one biller', untrusted: true, clauses: ['NEC-16', 'AGENT-005'],
  description: `Check subscription cutover for one source (Stripe Billing, Chargebee or Paddle). ${journalGuidance} Reports how many subscriptions can start here, are held or end there, the first invoices by month and currency, how each customer will pay the first bill, who has no way to pay it, what stays there and the next step. Without source, the check prefers a biller with waiting subscriptions and defaults to Stripe if none were imported. otherBillers lists other subscription sources. It asks Stripe about saved cards now. howCustomersPay counts customers whose first bill is ahead, ready and already started ones together; one customer can count under several ways, and how says what each way takes. names holds one list, ${PAGE} rows a page: no_way (default: who cannot pay yet, why, and what a person does), ready or started (every subscription with its first invoice and payBy: saved_card, pay_page, bank_transfer; an empty payBy means no way, null means nothing is due), held (why), ending, cards_to_link, open_invoices and open_disputes (these stay with that biller). Never add amounts in different currencies. Read nextPage until it is null. Nothing here starts, charges or tells anyone anything, and a way to pay is not a payment.`,
  inputSchema: { type: 'object', additionalProperties: false, required: [], properties: {
    source: { enum: Object.keys(MOVE_SOURCES), description: 'Subscription source. Defaults to Stripe when no subscriptions have moved.' },
    list: { enum: [...Object.keys(LISTS), 'started'], description: 'Which names to return. no_way when left out.' }, page: { ...integer, minimum: 1, description: 'From nextPage of the last answer. 1 when left out.' } } },
  outputSchema: projection({
    asOf: date, currency: text, source: { enum: Object.keys(MOVE_SOURCES) }, otherBillers: list({ enum: Object.keys(MOVE_SOURCES) }),
    summary: closed({ ready: integer, held: integer, endingThere: integer, started: integer }),
    firstInvoices: list(closed({ month: text, currency: text, subscriptions: integer, totalCents: integer })),
    howCustomersPay: closed({ customers: integer, nothingDue: integer, withAWay: integer, withoutAWay: integer, savedCard: way, payPage: way, bankTransfer: way,
      invoiceEmail: closed({ on: flag, withoutAddress: integer, how: text }), cardsToLink: closed({ customers: integer, how: orNull('string') }) }),
    staysThere: closed({ openInvoices: integer, remaining: list(closed({ currency: text, remainingCents: integer })), openDisputes: integer }),
    names: closed({ list: text, total: integer, page: integer, nextPage: orNull('integer'), rows: list({ anyOf: Object.values(LISTS) }) }),
    next: text,
  }),
}, async ({ list: which = 'no_way', page = 1, source: asked }) => {
  const moved = (await movedFrom(env)).map(row => row.source), check = await moveCheck(env, asked ?? moved[0]), rows = rowsOf(which, check)
  const { howCustomersPay: pay, stays, summary, source } = check
  const { list: _cards, ...cardsToLink } = pay.cardsToLink, { noWay: _names, ...ways } = pay, remaining = new Map<string, number>()
  for (const row of stays.openInvoices) remaining.set(row.currency, (remaining.get(row.currency) ?? 0) + row.remainingCents)
  return {
    available: true, asOf: check.asOf, currency: check.currency, source, otherBillers: moved.filter(name => name !== source),
    summary: { ready: summary.ready, held: summary.held, endingThere: check.ending.length, started: check.started.length },
    firstInvoices: check.firstBills,
    howCustomersPay: { ...ways, cardsToLink },
    staysThere: { openInvoices: stays.openInvoices.length, remaining: [...remaining].sort().map(([currency, remainingCents]) => ({ currency, remainingCents })), openDisputes: stays.openDisputes.length },
    names: { list: which, total: rows.length, page, nextPage: rows.length > page * PAGE ? page + 1 : null, rows: rows.slice((page - 1) * PAGE, page * PAGE) },
    next: nextStep(check),
  }
})
