// An agent at the door prepares the bills of one signed sale. It gets native
// proposals and nothing more: a person approves them in Nectar, once, and only
// that lets any bill go out.
import type { Bindings } from '../../auth.server'
import { defineTool, ToolRefusal, type JsonSchema, type ToolContext } from '../../modules/agent-door/index.ts'
import type { Actor, Capability } from '../actor'
import { billedLater } from '../bill-plans'
import { proposeBills } from '../bills'
import { NectarError, onlyReads, type Row } from '../core'
import { BILLING_CURRENCIES } from '../currency-codes'
import { plainMoney } from '../decimal'
import { Input } from '../input'
import { oneOffInvoiceState, repeatedOneOffInvoice } from '../invoice-proposals'
import { quoted } from '../outside-text'
import { proposeDraft } from '../proposals'
import { refusalNext } from '../refusal-next'
import { fenced } from './bank-tools'
import { requireBillingRead } from './billing-access'

export const billScope = 'prepare.bills'
export const text = (maxLength: number, description?: string) => ({ type: 'string', minLength: 1, maxLength, ...(description ? { description } : {}) })
export const object = (properties: Record<string, JsonSchema>, required: string[], description?: string) =>
  ({ type: 'object' as const, properties, required, additionalProperties: false, ...(description ? { description } : {}) })
const day = (description: string) => ({ type: 'string', format: 'date', description })
const decimal = (description: string) => text(20, `${description} Decimal text such as "315.00", without a currency sign.`)

const reference = text(120, 'A lasting ID for this one amount, such as one instalment of one offer revision. It is billed once, however often you call.')
const stage = text(200, 'Which part this bill asks for, such as Deposit.')
/** What differs between the bills of one sale. */
const amounts = {
  lines: { type: 'array', minItems: 1, maxItems: 20, items: object({ description: text(300), amount: decimal('Without tax.'), taxable: { type: 'boolean', description: 'The company’s own fact. Ask if it is not decided.' } }, ['description', 'amount', 'taxable']) },
  tax: object({ label: text(60), rate: text(12, 'Percent, such as "10.00".'), amount: decimal('The tax as signed.') }, ['rate', 'amount'], 'Leave out when the offer states no tax.'),
  total: decimal('Lines plus tax, exactly as signed.'),
  due_date: day('Today or later, and not before service_date.'),
  replaces: text(100, 'Only after a rejection or a cancellation: that proposal’s ID.'),
  tax_on_top: { type: 'boolean', description: 'True only when the offer states no tax and the company adds its tax on top.' },
  tax_note: text(400, 'Words about tax the customer signed, such as why none is charged. Printed on the bill as given.'),
}

const later = object({ reference, stage, service_date: day('The day this bill goes out, after today in the company’s timezone.'), ...amounts }, ['reference', 'service_date', 'lines', 'total', 'due_date'])

export const cardScope = 'prepare.card_payments'
/** What is said about one card payment taken outside Nectar, beside the bill it pays or in a list. */
export const cardFacts = {
  amount: decimal('What was charged to the card, all of it. What is above the bill stays as the customer’s credit.'), received_on: day('The day the card was charged.'),
  reference: text(120, 'The number on the card receipt or payment page that names this one payment. Never a card number. If one number covers several bills or a whole day, add the bill’s own number or reference to it.'),
  told: text(400, 'What you were told, in their words, such as “Paid $90 on the desk terminal”.'),
  told_by: text(120, 'Who told you: a person’s name, or the tool that said so.'),
  separate_from: text(100, 'Only once a person confirmed that this is other money than what is already in: the ID the earlier answer gave, in detail.separate_from or payment.'),
}
export const CARD_FACTS_NEEDED = ['amount', 'received_on', 'reference', 'told', 'told_by']

const bill = object({
  reference,
  source: object({
    agreement: text(120, 'The signed offer’s own ID.'), revision: { type: 'integer', minimum: 1, description: 'Which revision was signed. 1 if there was only one.' },
    stage, title: text(200), signed_on: day('The day it was signed.'),
    changes: text(120, 'The agreement this one changes, if any.'),
    also_billed: { type: 'array', maxItems: 40, items: text(120), description: 'Only after other_revision_billed, once a person decided to bill both.' },
  }, ['agreement', 'revision']),
  customer: object({
    external_id: text(80, 'The customer’s ID in the tool that holds the offer, or one you give it for good: letters, digits and . _ : - only, starting with a letter or digit. An email address does not fit.'), name: text(160), billing_email: text(200), address: text(400),
    language: text(20), tax_exempt: { type: 'boolean' }, tax_exempt_ref: text(200), tax_country: text(2), tax_number: text(40), tax_destination_state: text(2),
    id: text(100, 'Only after customer_may_exist: the existing customer that is the same buyer.'), create: { type: 'boolean', description: 'Only after customer_may_exist: true when the buyer really is new.' },
  }, ['external_id', 'name', 'billing_email'], 'As signed. Nectar uses the customer with this external_id, or adds it on approval.'),
  currency: { enum: [...BILLING_CURRENCIES], description: 'As signed. It may differ from the company’s own; a customer keeps one currency for good.' },
  service_date: day('The day this bill goes out, in the company’s timezone. Leave out for an amount due now. A later day is approved now and issued then.'),
  ...amounts,
  card_payment: object(cardFacts, CARD_FACTS_NEEDED, `Only when the customer already paid by card outside Nectar, at a card machine or on another payment page, and only for a bill due now. The one yes that issues the bill then records it, so the bill and its mail say paid. Needs the scope ${cardScope} too.`),
  later: { type: 'array', minItems: 1, maxItems: 19, items: later, description: 'The other amounts of the same sale, each with the later day it goes out. They share source, customer and currency, and one approval covers them all.' },
}, ['reference', 'source', 'customer', 'currency', 'lines', 'total', 'due_date'])

/** Every bill of the call in full. What the customer signed about tax holds for the whole sale, so a later bill without its own words prints the first one's. */
function billsOf({ later: rest, ...first }: Row): Row[] {
  const { stage: _stage, ...source } = first.source as Row
  return [first, ...((rest ?? []) as Row[]).map(({ stage: part, ...own }) => ({ ...(first.tax_note === undefined ? {} : { tax_note: first.tax_note }), ...own, source: { ...source, ...(part === undefined ? {} : { stage: part }) }, customer: first.customer, currency: first.currency }))]
}

/** The proposals are one native transaction, fenced by this call's admission. Telling the approvers about it follows,
 * in transactions of its own that a lost admission must not undo. */
export function proposalFenced(env: Bindings, ctx: ToolContext): Bindings {
  const admitted = fenced(env, ctx)
  let proposed = false
  const DB = new Proxy(env.DB, { get(db, name) {
    if (name === 'batch') return async (statements: D1PreparedStatement[]) => {
      if (proposed || onlyReads.has(statements)) return db.batch(statements)
      const results = await admitted.DB.batch(statements)
      proposed = true
      return results
    }
    const value = Reflect.get(db, name)
    return typeof value === 'function' ? value.bind(db) : value
  } })
  return { ...env, DB }
}

const AGAIN = 'To see what became of it, call again with the same bill and a new idempotency_key: nothing is made twice.'
const BACK = 'To bring the bill and its payments back to the tool that holds the offer, call nectar.bills.read under the grant read.bills.'
const NEXT: Record<string, string> = {
  pending: `A person with approval reads it at approve_at and approves or rejects it. Nothing is issued, emailed or charged before that. Give them the link. For several bills, one link at the top of Proposals opens them all, with a yes or a no for each. ${AGAIN}`,
  approved: `It is approved; invoice says whether it was issued and what is still owed. Issued is not paid, and not mailed either: invoice.delivery says whether the customer was sent it. If not, nectar.invoice.send sends it. ${BACK}`,
  rejected: 'A person rejected this bill. Ask why. To prepare it again, send replaces with this proposal’s ID.',
}
const PLAN_NEXT: Record<string, string> = {
  pending: `A person with approval reads every bill of the plan at approve_at and approves or rejects them once. Nothing is issued, emailed or charged before that. Give them the link. After approval Nectar issues each bill on its issue_on by itself. ${AGAIN}`,
  approved: `It is approved. planned says whether each bill is planned, held, issued or cancelled. A planned bill goes out on its issue_on by itself and is not owed before then: do not bill it again. A held bill says why and who acts. Issued is not paid, and not mailed either: invoice.delivery says whether the customer was sent it. If not, nectar.invoice.send sends it. ${BACK}`,
  rejected: 'A person rejected this plan. Ask why. To prepare it again, send replaces with each rejected proposal’s ID.',
  cancelled: 'A person cancelled this. Ask why. To prepare a bill again, send replaces with its proposal’s ID.',
}

/** The agent as Nectar sees it while it prepares something: what it may read, and preparing. */
export const preparer = (ctx: ToolContext, reads: Iterable<Capability>): Actor =>
  ({ kind: 'agent', id: ctx.agent.id, name: ctx.agent.name, email: '', role: null, sessionId: null, capabilities: new Set([...reads, 'propose' as const]) })

/** Word of card money needs its own grant, so a grant to prepare bills gains nothing by it. */
async function billReads(env: Bindings, ctx: ToolContext, args: Record<string, unknown>) {
  const reads = await requireBillingRead(env, ctx, billScope)
  if (!args.card_payment) return [...reads]
  if (!ctx.scopes.includes(cardScope)) throw new ToolRefusal('forbidden', `card_payment needs the scope ${cardScope}, which this grant does not have. Nothing was made.`,
    { next: `Ask the owner for ${cardScope}, or send the bill without card_payment and tell the company that its mail will ask for the money.` })
  return [...reads, ...await requireBillingRead(env, ctx, cardScope)]
}

export const billTool = (env: Bindings) => defineTool({
  name: 'nectar.bills.propose', title: 'Prepare the bills of a signed offer', scope: billScope, readOnly: false, untrusted: true, clauses: ['NEC-14'], classes: ['standard'],
  description: 'Prepare the bills for what a customer signed. Send an amount due now (a deposit or the whole price) as the bill. For a sale with several dates, send every amount in this one call: the others in later, each with the service_date it goes out on. Nectar works out the tax itself and refuses a bill whose rate or total differs from the signed one; next then says what does not fit, who changes it and where. This makes proposals, never invoices: one person approves them once in Nectar. That issues a bill due now the same day, and Nectar issues each later bill on its day without asking again. It needs no Stripe key. A repeat returns the same proposals and their state. payment_note appears when a bill would not tell the customer how to pay; it says who can cure that, and holds nothing back. If the customer has already paid an amount due now by card outside Nectar, take that first and send it as card_payment: the bill then goes out as paid instead of asking for the money. Send the offer’s own figures; never guess a tax treatment, a date or a customer.',
  inputSchema: bill, outputSchema: { type: 'object' },
  async classify(args, ctx, completed) {
    await billReads(env, ctx, args)
    return completed ? [...completed] : [{ class: 'standard', facts: { measure: 1 } }]
  },
  summary(args) {
    const { customer, currency, card_payment: card } = args as unknown as { customer: Row; currency: string; card_payment?: Row }, bills = billsOf(args as Row)
    // A policy or an approver reads the whole sum this call asks a person to bill. A total that is not a number is refused later.
    const cents = bills.reduce((sum, row) => sum + Math.round(Number(row.total) * 100), 0)
    return { target: { name: customer.name, email: customer.billing_email }, amount: { value: Number.isFinite(cents) ? Number(plainMoney(cents)) : 0, currency },
      items: [...bills.flatMap(row => [`Prepare a bill for approval, reference ${quoted(row.reference)}${row.service_date ? `, goes out ${row.service_date}` : ''}, due ${row.due_date}`, ...(row.lines as Row[]).map(line => `${quoted(line.description, 500)}: ${currency} ${line.amount}`)]),
        ...(card ? [`The agent says it was already paid by card outside Nectar: ${currency} ${card.amount} on ${card.received_on}, reference ${quoted(card.reference)}, told by ${quoted(card.told_by)}`] : [])] }
  },
  async run(args, ctx) {
    const actor = preparer(ctx, await billReads(env, ctx, args))
    const bills = billsOf(args as Row), several = bills.length > 1
    // later is for later days. Without one, each bill would be prepared and approved by itself.
    if (several && !await billedLater(env, bills) && !(await Promise.all(bills.map(row => repeatedOneOffInvoice(env, { one_off_invoice: true, bill: row }).catch(() => null)))).every(Boolean))
      throw new ToolRefusal('later_needs_a_later_date', 'Nothing was made.', { next: 'Give each entry of later the day it goes out, after today in the company’s timezone. Send an amount that is due now in its own call.' })
    const { results } = await proposeBills(proposalFenced(env, ctx), actor, Input.of({ bills })) as { results: Row[] }
    const refused = results.find(row => row.refused && row.refused !== 'plan_not_prepared') ?? results.find(row => row.refused)
    if (refused) throw new ToolRefusal(refused.refused, 'Nectar did not prepare this. Nothing new was made.', { ...(several ? { reference: refused.reference } : {}), ...(refused.detail === undefined ? {} : { detail: refused.detail }), ...(refused.next ? { next: refused.next } : {}) })
    const answered = await Promise.all(results.map(async ({ invoice, ...row }): Promise<Row> => ({ ...row, invoice: invoice ? (await oneOffInvoiceState(env, invoice)).invoiceState : null })))
    const [{ next: own, card_payment: card, ...first }, ...rest] = answered, others = rest.map(({ card_payment: _card, ...row }) => row)
    // Word of card money is answered only to a call that brought it.
    const made: Row = { ...first, ...(card && args.card_payment ? { card_payment: card } : {}) }
    // What still waits for a person speaks for the call, then what was approved.
    const waiting = answered.find(row => row.status === 'pending')
    const status = waiting ? 'pending' : answered.some(row => row.status === 'approved') ? 'approved' : made.status as string
    // An issued bill says what is held inside invoice.
    const notes = ['still_planned_note', 'payment_note', 'credit_note'].filter(name => answered.some(row => row[name])), credited = !notes.includes('credit_note') && answered.some(row => row.invoice?.creditNote)
    const told = `${notes.length ? `Tell the company what ${notes.join(' and ')} ${notes.length > 1 ? 'say' : 'says'}${waiting ? ' before anyone approves' : ''}. ` : ''}${credited ? 'Tell the company what invoice.creditNote says. ' : ''}`
    return { result: { ...made, ...(several ? { later: others } : {}), approve_at: `${env.AUTH_ORIGIN}/app/proposals/${(waiting ?? made).proposal}`,
      next: `${told}${(answered.some(row => row.plan) ? PLAN_NEXT : NEXT)[status]}${made.planned === 'held' ? ` This bill: ${own}` : ''}` } }
  },
})
