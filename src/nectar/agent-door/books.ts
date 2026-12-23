// Three tools that link Nectar's sales to the company's books: send what is new
// to Pantry, check a period against it, and list the same entries for any other ledger.
import type { Bindings } from '../../auth.server'
import { defineTool, ToolRefusal, type ClassAndFacts, type JsonSchema, type ToolContext } from '../../modules/agent-door/index.ts'
import { withMoneyDisplay } from '../../modules/agent-door/page-words.ts'
import { requireBusiness } from '../business'
import { clockInstant } from '../clock'
import { fingerprint, NectarError } from '../core'
import { isDate, today } from '../dates'
import { checkBooks, requirePeriod } from '../ledger/books-check'
import { booksRefusal } from '../ledger/books-messages'
import { kindCounts, leftAbroad, planSend, SEND_LIMIT, sendBooks, type SendChoices, type SendPlan } from '../ledger/books-send'
import { inBooksWords } from '../ledger/sales-currency'
import { salesEntries } from '../ledger/sales-entries'
import { SHAPE, SOURCE } from '../ledger/sales-shape'
import { quoted } from '../outside-text'
import { booksAuthority, requireBooksAccess } from './books-authority'
import { BILLING_CURRENCIES } from '../currency'
import type { Capability } from '../actor'

export const BOOKS_SCOPES = { send: 'books:send', check: 'books:check', entries: 'books:entries' } as const
const PAGE = 100

/** Which connected people can lend a books scope to an agent. Undefined for any other scope. */
export function permitsBooks(held: Set<Capability>, scope: string): boolean | undefined {
  if (!(Object.values(BOOKS_SCOPES) as string[]).includes(scope)) return undefined
  return held.has('read') && (scope !== BOOKS_SCOPES.send || held.has('approve'))
}

const text = { type: 'string' }, integer = { type: 'integer' }, maybe = { type: ['string', 'null'] }
const date = { type: 'string', format: 'date' }, account = { type: 'string', minLength: 1, maxLength: 200 }
const list = (items: JsonSchema) => ({ type: 'array', items })
const closed = (properties: Record<string, JsonSchema>, optional: Record<string, JsonSchema> = {}) => ({
  type: 'object' as const, properties: { ...properties, ...optional }, required: Object.keys(properties), additionalProperties: false,
})

async function refusing<T>(work: () => Promise<T>): Promise<T> {
  try { return await work() } catch (error) {
    if (!(error instanceof NectarError)) throw error
    const known = booksRefusal(error.code)
    if (!known) throw error
    const said = typeof error.detail === 'string' ? { pantrySaid: error.detail } : error.detail as Record<string, unknown> | undefined
    throw new ToolRefusal(error.code, known.message, { ...said, next: known.next })
  }
}

const facts = (plan: SendPlan): ClassAndFacts[] => [
  { class: 'standard', facts: { measure: plan.batch.length } },
  ...(plan.batch.length ? [{ class: 'commitment' as const, facts: { measure: plan.money, currency: plan.books.currency, counterparty: 'internal' as const } }] : []),
]

function sendTool(env: Bindings) {
  // The summary describes the same plan the policy classified.
  const plans = new WeakMap<object, SendPlan>()
  return withMoneyDisplay(defineTool({
    name: 'nectar.books.send', title: 'Send new sales to the books', scope: BOOKS_SCOPES.send, readOnly: false, untrusted: true,
    classes: ['standard', 'commitment'], clauses: ['BOOK-001', 'AGENT-003'],
    description: `Record in Pantry each invoice, credit note, void, payment, refund, returned payment, write-off and recovery in Nectar that Pantry does not hold yet, in order, with its own date, tax and customer. A payment settles its invoice on the day the money came, however late it was matched. Never sent but listed in other: goodwill credit; prepaid purchase invoices; records of a separate billing entity; an invoice below zero or whose tax cannot be stated as sales lines; credits, write-offs and recoveries on those invoices; a refund without its credit note, or a credit without its money; a refund the payment processor later failed; records of a customer erased before sending; a payment of an invoice from before the books start, which a person records once against the opening receivable, as its next says. An invoice in another currency goes at the rate recorded for its day, and its payment as the amount that arrived in the bank. attention names one without: supply it in inBooks, a published rate with its source or the amount on the bank statement, never an estimate. Nothing is recorded twice, so repeating it is safe. A payment sent here can no longer be moved to another bill in Nectar, so correct wrong bills first. When the company is paid by bank transfer, call nectar.statement.record with the bank file before this. One call sends up to ${SEND_LIMIT}; when more is true, call again with after. Leave the account IDs and salesTaxCodeId out first: if Pantry has several, the refusal lists the choices. recordLateOn is a day in an open month for entries dated in a closed month; ask the accountant for it. attention lists each entry not recorded, with what to do next. The books must handle other by hand. Then call nectar.books.check for the month.`,
    inputSchema: closed({}, { incomeAccountId: account, bankAccountId: account, badDebtAccountId: account, salesTaxCodeId: { ...account, description: 'The code in Pantry for US sales tax. Needed only when Pantry has several at the rate the bills charge.' }, exchangeAccountId: { ...account, description: 'The account for exchange gains and losses. The owner chooses it once.' },
      inBooks: { ...list(closed({ entry: account }, { rate: { type: 'string', maxLength: 13, description: 'For an invoice: the book currency for one unit of its own, such as 0.79.' }, source: { type: 'string', minLength: 1, maxLength: 300, description: 'Where that rate is published, and for which day.' },
        amount: { type: 'integer', minimum: 1, description: 'For a payment or refund: what the bank moved, in the smallest unit of the book currency.' } })), maxItems: SEND_LIMIT, description: 'What entries in another currency are worth in the books, by the entry IDs in attention.' },
      recordLateOn: date, after: account }),
    outputSchema: closed({
      message: text, currency: text, booksStart: date, recorded: integer, already: integer, waiting: integer, refused: integer,
      recordedKinds: { type: 'object', additionalProperties: integer },
      attention: list(closed({ id: text, kind: text, number: maybe, customer: text, date, amount: integer, currency: text, status: text, code: text, message: text, next: text })),
      late: list(closed({ id: text, number: maybe, date, recordedOn: date })),
      other: list(closed({ id: text, number: maybe, customer: text, date, amount: integer, currency: text, reason: text }, { next: text })),
      stopped: maybe, more: { type: 'boolean' }, after: maybe,
    }),
    async classify(args, ctx, completed) {
      await requireBooksAccess(env, ctx, BOOKS_SCOPES.send, true)
      if (completed) return [...completed]
      const plan = await refusing(() => planSend(env, args as SendChoices))
      plans.set(args, plan)
      return facts(plan)
    },
    async summary(args) {
      const plan = plans.get(args) ?? await refusing(() => planSend(env, args as SendChoices))
      const counts = Object.entries(kindCounts(plan.batch)).map(([kind, count]) => `${count} ${kind.replace('_', ' ')}${count === 1 ? '' : 's'}`)
      // A yes can come weeks later. Name the exact entries, so another batch of the same size and total is not sent for it.
      const dates = plan.batch.map(entry => entry.date).toSorted()
      const which = plan.batch.length
        ? [`Dated ${dates[0]} to ${dates.at(-1)}, batch ${(await fingerprint(plan.batch.map(entry => entry.id))).slice(0, 32)}`] : []
      // Whoever says yes sees each rate and each amount an agent may have supplied.
      const abroad = plan.batch.flatMap(entry => { const words = inBooksWords(entry, plan.books.currency); return words ? [`${quoted(entry.customer.name)}, ${entry.kind} of ${entry.date}: ${words}`] : [] })
      return {
        items: [`${plan.batch.length} new entries for Pantry${counts.length ? `: ${counts.join(', ')}` : ''}`, ...which, ...abroad,
          ...(plan.more ? ['More entries wait for a later call'] : []),
          ...(plan.recordLateOn ? [`Entries dated in a closed month are recorded on ${plan.recordLateOn}`] : []),
          ...(plan.other.length ? [`${plan.other.length} amount${plan.other.length === 1 ? '' : 's'} not sent, to be handled by hand`] : [])],
        amount: { value: plan.money / 100, currency: plan.books.currency },
      }
    },
    async run(args, ctx) {
      const authorize = await booksAuthority(env, ctx, BOOKS_SCOPES.send)
      const plan = await refusing(() => planSend(env, args as SendChoices)), answer = await refusing(() => sendBooks(env, 'agent', plan, authorize))
      const { recorded, attention, other, more } = answer
      const early = recorded && plan.stripeInBank ? ` ${plan.stripeInBank} Stripe ${plan.stripeInBank === 1 ? 'payment or refund went' : 'payments or refunds went'} to the bank account on its own day, before Stripe paid it out: Pantry has no single account for Stripe’s money. It makes one when it records the first Stripe payout, and later sends use it. Tell whoever keeps the books.` : ''
      const message = answer.stopped ? `Sending stopped after ${recorded} entries (${answer.stopped}). Put that right, then send again.`
        : !recorded && !attention.length && !more ? `Nothing is new. Pantry holds everything Nectar can send${other.length ? '; other lists what it cannot' : ''}.`
        : `${recorded} recorded.${attention.length ? ` ${attention.length} need attention; each says what to do next.` : ''}${leftAbroad(answer)}${other.length ? ` ${other.length} cannot be sent: other says why.` : ''}${early}${more ? ' More are waiting: call again with after.' : ' Now check the month with nectar.books.check. In Pantry, record card payouts with pantry.payout.record, import the bank file Nectar has read, and match it by its statementId with pantry.match.record: each payment sent here is found there by its reference.'}`
      return { result: { message, ...answer } }
    },
  }), { commitment: Object.fromEntries(BILLING_CURRENCIES.map(code => [code, 'minor' as const])), summary: Object.fromEntries(BILLING_CURRENCIES.map(code => [code, 'major' as const])) })
}

function booksRead(env: Bindings, scope: string, tool: { name: string; title: string; description: string; inputSchema: ReturnType<typeof closed>; outputSchema: JsonSchema },
  read: (args: Record<string, string>, ctx: ToolContext) => Promise<unknown>) {
  return defineTool({ ...tool, scope, readOnly: true, untrusted: true, classes: ['sensitive'], clauses: ['BOOK-001', 'AGENT-003'],
    classify: () => [{ class: 'sensitive', facts: { kind: 'books', measure: 1 } }],
    async run(args, ctx) {
      await requireBooksAccess(env, ctx, scope, false)
      return { result: await refusing(() => read(args as Record<string, string>, ctx)) }
    } })
}

const figure = closed({ tool: integer, pantry: integer, elsewhere: integer, difference: integer })
const maybeInteger = { type: ['integer', 'null'] }, compared = closed({ tool: integer, pantry: maybeInteger, difference: maybeInteger })

export function booksTools(env: Bindings) {
  return [
    sendTool(env),
    booksRead(env, BOOKS_SCOPES.check, {
      name: 'nectar.books.check', title: 'Check a period against the books',
      description: 'Compare Nectar with Pantry from one day to another, normally a whole month, after nectar.books.send. It changes nothing. agrees is true only when every entry is the same on both sides and all four figures match: what customers owe at the end of to, tax on sales, sales, and money received less refunded. Otherwise differences names each entry, its problem and what it means. currencies compares what is owed in each other currency, and shows what the books hold for it. outsideBooks names what Pantry has no place for in this period, with what to do; it is no difference, so tell the owner once, or leave it where next says that nothing is left to do. outsideBefore counts the earlier ones, which the checks of their own months name. elsewhere lists records made in Pantry itself. Never call a month finished while agrees is false. Amounts are whole numbers in the smallest unit, so 12000 is 120.00.',
      inputSchema: closed({ from: date, to: date }),
      outputSchema: closed({
        message: text, from: date, to: date, currency: text, booksStart: date, agrees: { type: 'boolean' }, entries: integer,
        figures: closed({ customersOwe: figure, taxOnSales: figure, sales: figure, money: figure }),
        differences: list(closed({ problem: text, id: maybe, kind: maybe, date: maybe, number: maybe, customer: maybe, amount: maybeInteger, currency: text, message: text })),
        currencies: list(closed({ currency: text, customersOwe: compared, inBooks: closed({ currency: text, billed: compared, money: compared, customersOwe: integer, fees: integer, exchangeGain: integer }) })),
        outsideBooks: list(closed({ id: text, kind: text, date, number: maybe, customer: text, amount: integer, currency: text, message: text, next: text })), outsideBefore: integer,
        elsewhere: list({ type: 'object' }), elsewhereCount: integer,
      }),
    }, async ({ from, to }) => {
      const answer = await checkBooks(env, from, to)
      const outside = answer.outsideBooks.length ? ` ${answer.outsideBooks.length} ${answer.outsideBooks.length === 1 ? 'record is' : 'records are'} left out of these books: outsideBooks says why, and what next asks of the owner.` : ''
      return { message: `${answer.agrees ? `Nectar and Pantry agree from ${from} to ${to}.`
        : `Nectar and Pantry do not agree from ${from} to ${to}. ${answer.differences.length} differences are named.`}${outside}`, ...answer }
    }),
    booksRead(env, BOOKS_SCOPES.entries, {
      name: 'nectar.books.entries', title: 'List sales entries for another ledger',
      description: 'List every sale, credit, receipt, refund and bad debt in Nectar from one day to another as plain bookkeeping entries, for books kept outside Pantry. Record each id once. A period that runs past today is answered up to today: cutTo and to then name that day, and later entries, also of that day, need another read; cutTo is null when nothing was cut. A payment moved to another bill changes its entries under the same or new ids, so after a move read those days again and replace that payment’s entries. An application counts from its date, the day the money came. One with matched was matched later, and is listed for that day too; if that month is closed in your books, record it on the day in matched. An entry can name another by id in invoice or of; record that one first, reading earlier days if needed. kind other is an amount with no ordinary kind, with its reason. It covers every currency. Pass nextCursor as cursor until it is null. For Pantry use nectar.books.send. Amounts are whole numbers in the smallest unit.',
      inputSchema: closed({ from: date, to: date }, { cursor: account }),
      outputSchema: closed({ shape: text, source: text, from: date, to: date, cutTo: { ...maybe, format: 'date' }, count: integer, entries: { ...list({ type: 'object' }), maxItems: PAGE }, nextCursor: maybe }),
    }, async ({ from, to: asked, cursor }) => {
      const day = today((await requireBusiness(env)).timezone, clockInstant(env)), cutTo = isDate(asked) && asked > day && from <= day ? day : null, to = cutTo ?? asked
      await requirePeriod(env, from, to)
      // What settles by itself on a later day is no entry for a ledger: the refund and its credit note both are.
      const all = (await salesEntries(env, to, { apart: true })).entries.filter(entry => entry.kind === 'other' && entry.next ? false : entry.date >= from || entry.kind === 'application' && entry.matched && entry.matched >= from && entry.matched <= to)
      const start = cursor ? all.findIndex(entry => entry.id === cursor) + 1 : 0
      if (cursor && !start) throw new ToolRefusal('cursor_unknown', 'That cursor is not in this period.', { next: 'Start again without cursor.' })
      const entries = all.slice(start, start + PAGE)
      return { shape: SHAPE, source: SOURCE, from, to, cutTo, count: all.length, entries, nextCursor: start + entries.length < all.length ? entries.at(-1)!.id : null }
    }),
  ]
}
