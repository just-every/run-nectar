// An agent at the door prepares one signed bill. It gets the native proposal
// and nothing more: a person approves it in Nectar, and only that issues it.
import type { Bindings } from '../../auth.server'
import { defineTool, ToolRefusal, type JsonSchema, type ToolContext } from '../../modules/agent-door/index.ts'
import type { Actor } from '../actor'
import { proposeBills } from '../bills'
import type { Row } from '../core'
import { BILLING_CURRENCIES } from '../currency-codes'
import { Input } from '../input'
import { oneOffInvoiceState } from '../invoice-proposals'
import { fenced } from './bank-tools'
import { requireBillingRead } from './billing-access'

export const billScope = 'prepare.bills'
const text = (maxLength: number, description?: string) => ({ type: 'string', minLength: 1, maxLength, ...(description ? { description } : {}) })
const object = (properties: Record<string, JsonSchema>, required: string[], description?: string) =>
  ({ type: 'object' as const, properties, required, additionalProperties: false, ...(description ? { description } : {}) })
const day = (description: string) => ({ type: 'string', format: 'date', description })
const decimal = (description: string) => text(20, `${description} Decimal text such as "315.00", without a currency sign.`)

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
  reference: text(120, 'A lasting ID for this one amount, such as one instalment of one offer revision. It is billed once, however often you call.'),
  source: object({
    agreement: text(120, 'The signed offer’s own ID.'), revision: { type: 'integer', minimum: 1, description: 'Which revision was signed. 1 if there was only one.' },
    stage: text(200, 'Which part this bill asks for, such as Deposit.'), title: text(200), signed_on: day('The day it was signed.'),
    changes: text(120, 'The agreement this one changes, if any.'),
    also_billed: { type: 'array', maxItems: 40, items: text(120), description: 'Only after other_revision_billed, once a person decided to bill both.' },
  }, ['agreement', 'revision']),
  customer: object({
    external_id: text(80, 'The customer’s ID in the tool that holds the offer, or one you give it for good: letters, digits and . _ : - only, starting with a letter or digit. An email address does not fit.'), name: text(160), billing_email: text(200), address: text(400),
    language: text(20), tax_exempt: { type: 'boolean' }, tax_exempt_ref: text(200), tax_country: text(2), tax_number: text(40), tax_destination_state: text(2),
    id: text(100, 'Only after customer_may_exist: the existing customer that is the same buyer.'), create: { type: 'boolean', description: 'Only after customer_may_exist: true when the buyer really is new.' },
  }, ['external_id', 'name', 'billing_email'], 'As signed. Nectar uses the customer with this external_id, or adds it on approval.'),
  currency: { enum: [...BILLING_CURRENCIES], description: 'As signed. It may differ from the company’s own; a customer keeps one currency for good.' },
  lines: { type: 'array', minItems: 1, maxItems: 20, items: object({ description: text(200), amount: decimal('Without tax.'), taxable: { type: 'boolean', description: 'The company’s own fact. Ask if it is not decided.' } }, ['description', 'amount', 'taxable']) },
  tax: object({ label: text(60), rate: text(12, 'Percent, such as "10.00".'), amount: decimal('The tax as signed.') }, ['rate', 'amount'], 'Leave out when the offer states no tax.'),
  total: decimal('Lines plus tax, exactly as signed.'),
  service_date: day('Today or earlier in the company’s timezone. Default: today. Prepare a later instalment when its day comes.'),
  due_date: day('Today or later.'),
  replaces: text(100, 'Only after a rejection: the rejected proposal’s ID.'),
  tax_on_top: { type: 'boolean', description: 'True only when the offer states no tax and the company adds its tax on top.' },
  card_payment: object(cardFacts, CARD_FACTS_NEEDED, `Only when the customer already paid by card outside Nectar, at a card machine or on another payment page. The one yes that issues the bill then records it, so the bill and its mail say paid. Needs the scope ${cardScope} too.`),
}, ['reference', 'source', 'customer', 'currency', 'lines', 'total', 'due_date'])

/** The proposal is one native transaction, fenced by this call's admission. Telling the approvers about it follows,
 * in transactions of its own that a lost admission must not undo. */
export function proposalFenced(env: Bindings, ctx: ToolContext): Bindings {
  const admitted = fenced(env, ctx)
  let proposed = false
  const DB = new Proxy(env.DB, { get(db, name) {
    if (name === 'batch') return async (statements: D1PreparedStatement[]) => {
      if (proposed) return db.batch(statements)
      const results = await admitted.DB.batch(statements)
      proposed = true
      return results
    }
    const value = Reflect.get(db, name)
    return typeof value === 'function' ? value.bind(db) : value
  } })
  return { ...env, DB }
}

const NEXT: Record<string, string> = {
  pending: 'A person with approval reads it at approve_at and approves or rejects it. Nothing is issued, emailed or charged before that. Give them the link. For several bills, one link at the top of Proposals opens them all, with a yes or a no for each. To see what became of it, call again with the same bill and a new idempotency_key: nothing is made twice.',
  approved: 'It is approved; invoice says whether it was issued and what is still owed. Issued is not paid.',
  rejected: 'A person rejected this bill. Ask why. To prepare it again, send replaces with this proposal’s ID.',
}

/** Word of card money needs its own grant, so a grant to prepare bills gains nothing by it. */
async function billReads(env: Bindings, ctx: ToolContext, args: Record<string, unknown>) {
  const reads = await requireBillingRead(env, ctx, billScope)
  if (!args.card_payment) return [...reads]
  if (!ctx.scopes.includes(cardScope)) throw new ToolRefusal('forbidden', `card_payment needs the scope ${cardScope}, which this grant does not have. Nothing was made.`,
    { next: `Ask the owner for ${cardScope}, or send the bill without card_payment and tell the company that its mail will ask for the money.` })
  return [...reads, ...await requireBillingRead(env, ctx, cardScope)]
}

export const billTool = (env: Bindings) => defineTool({
  name: 'nectar.bills.propose', title: 'Prepare a bill for a signed offer', scope: billScope, readOnly: false, untrusted: true, clauses: ['NEC-14'], classes: ['standard'],
  description: 'Prepare one bill for an amount a customer signed: a deposit, an instalment or the whole price. Nectar works out the tax itself and refuses the bill if its total differs from the signed one. This makes a proposal, never an invoice: a person approves it in Nectar, and that approval issues the invoice the same day. It needs no Stripe key. Send later instalments when their day comes, not together. A repeat returns the same proposal and its state. payment_note appears when the bill would not tell the customer how to pay; it says who can cure that, and holds nothing back. If the customer has already paid by card outside Nectar, take that first and send it as card_payment: the bill then goes out as paid instead of asking for the money. Send the offer’s own figures; never guess a tax treatment, a date or a customer.',
  inputSchema: bill, outputSchema: { type: 'object' },
  async classify(args, ctx, completed) {
    await billReads(env, ctx, args)
    return completed ? [...completed] : [{ class: 'standard', facts: { measure: 1 } }]
  },
  summary(args) {
    const { customer, currency, total, lines, reference, due_date, card_payment: card } = args as unknown as { customer: Row; currency: string; total: string; lines: Row[]; reference: string; due_date: string; card_payment?: Row }
    return { target: { name: customer.name, email: customer.billing_email }, amount: { value: Number(total), currency },
      items: [`Prepare a bill for approval, reference ${reference}, due ${due_date}`, ...lines.map(line => `${line.description}: ${currency} ${line.amount}`),
        ...(card ? [`Already paid by card outside Nectar: ${currency} ${card.amount} on ${card.received_on}, reference ${card.reference}, told by ${card.told_by}`] : [])] }
  },
  async run(args, ctx) {
    const reads = await billReads(env, ctx, args)
    const actor: Actor = { kind: 'agent', id: ctx.agent.id, name: ctx.agent.name, email: '', role: null, sessionId: null, capabilities: new Set([...reads, 'propose' as const]) }
    const { results: [made] } = await proposeBills(proposalFenced(env, ctx), actor, Input.of({ bills: [args] })) as { results: Row[] }
    if (made.refused) throw new ToolRefusal(made.refused, 'Nectar did not prepare this bill. Nothing was made.', { ...(made.detail === undefined ? {} : { detail: made.detail }), ...(made.next ? { next: made.next } : {}) })
    const { invoice, next: _next, card_payment: card, ...rest } = made
    if (card && args.card_payment) rest.card_payment = card
    const next = `${made.payment_note ? 'Tell the company what payment_note says before anyone approves. ' : ''}${NEXT[made.status]}`
    return { result: { ...rest, approve_at: `${env.AUTH_ORIGIN}/app/proposals/${made.proposal}`, invoice: invoice ? (await oneOffInvoiceState(env, invoice)).invoiceState : null, next } }
  },
})
