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

const bill = object({
  reference: text(120, 'A lasting ID for this one amount, such as one instalment of one offer revision. It is billed once, however often you call.'),
  source: object({
    agreement: text(120, 'The signed offer’s own ID.'), revision: { type: 'integer', minimum: 1, description: 'Which revision was signed. 1 if there was only one.' },
    stage: text(200, 'Which part this bill asks for, such as Deposit.'), title: text(200), signed_on: day('The day it was signed.'),
    changes: text(120, 'The agreement this one changes, if any.'),
    also_billed: { type: 'array', maxItems: 40, items: text(120), description: 'Only after other_revision_billed, once a person decided to bill both.' },
  }, ['agreement', 'revision']),
  customer: object({
    external_id: text(80, 'The customer’s ID in the tool that holds the offer, or one you give it for good.'), name: text(160), billing_email: text(200), address: text(400),
    language: text(20), tax_exempt: { type: 'boolean' }, tax_exempt_ref: text(200), tax_country: text(2), tax_number: text(40), tax_destination_state: text(2),
    id: text(100, 'Only after customer_may_exist: the existing customer that is the same buyer.'), create: { type: 'boolean', description: 'Only after customer_may_exist: true when the buyer really is new.' },
  }, ['external_id', 'name', 'billing_email'], 'As signed. Nectar uses the customer with this external_id, or adds it on approval.'),
  currency: { enum: [...BILLING_CURRENCIES], description: 'As signed. It may differ from the company’s own; a customer keeps one currency for good.' },
  lines: { type: 'array', minItems: 1, maxItems: 20, items: object({ description: text(300), amount: decimal('Without tax.'), taxable: { type: 'boolean', description: 'The company’s own fact. Ask if it is not decided.' } }, ['description', 'amount', 'taxable']) },
  tax: object({ label: text(60), rate: text(12, 'Percent, such as "10.00".'), amount: decimal('The tax as signed.') }, ['rate', 'amount'], 'Leave out when the offer states no tax.'),
  total: decimal('Lines plus tax, exactly as signed.'),
  service_date: day('Today or earlier in the company’s timezone. Default: today. Prepare a later instalment when its day comes.'),
  due_date: day('Today or later.'),
  replaces: text(100, 'Only after a rejection: the rejected proposal’s ID.'),
  tax_on_top: { type: 'boolean', description: 'True only when the offer states no tax and the company adds its tax on top.' },
  tax_note: text(400, 'Words about tax the customer signed, such as why none is charged. Printed on the bill as given.'),
}, ['reference', 'source', 'customer', 'currency', 'lines', 'total', 'due_date'])

/** The proposal is one native transaction, fenced by this call's admission. Telling the approvers about it follows,
 * in transactions of its own that a lost admission must not undo. */
function proposalFenced(env: Bindings, ctx: ToolContext): Bindings {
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
  pending: 'A person with approval reads it at approve_at and approves or rejects it. Nothing is issued, emailed or charged before that. Give them the link. To see what became of it, call again with the same bill and a new idempotency_key: nothing is made twice.',
  approved: 'It is approved; invoice says whether it was issued and what is still owed. Issued is not paid. To bring the bill and its payments back to the tool that holds the offer, call nectar.bills.read under the grant read.bills.',
  rejected: 'A person rejected this bill. Ask why. To prepare it again, send replaces with this proposal’s ID.',
}

export const billTool = (env: Bindings) => defineTool({
  name: 'nectar.bills.propose', title: 'Prepare a bill for a signed offer', scope: billScope, readOnly: false, untrusted: true, clauses: ['NEC-14'], classes: ['standard'],
  description: 'Prepare one bill for an amount a customer signed: a deposit, an instalment or the whole price. Nectar works out the tax itself and refuses the bill if its rate or total differs from the signed one; next then says what does not fit, who changes it and where. This makes a proposal, never an invoice: a person approves it in Nectar, and that approval issues the invoice the same day. It needs no Stripe key. Send later instalments when their day comes, not together. A repeat returns the same proposal and its state. payment_note appears when the bill would not tell the customer how to pay; it says who can cure that, and holds nothing back. Send the offer’s own figures; never guess a tax treatment, a date or a customer.',
  inputSchema: bill, outputSchema: { type: 'object' },
  async classify(_args, ctx, completed) {
    await requireBillingRead(env, ctx, billScope)
    return completed ? [...completed] : [{ class: 'standard', facts: { measure: 1 } }]
  },
  summary(args) {
    const { customer, currency, total, lines, reference, due_date } = args as unknown as { customer: Row; currency: string; total: string; lines: Row[]; reference: string; due_date: string }
    return { target: { name: customer.name, email: customer.billing_email }, amount: { value: Number(total), currency },
      items: [`Prepare a bill for approval, reference ${reference}, due ${due_date}`, ...lines.map(line => `${line.description}: ${currency} ${line.amount}`)] }
  },
  async run(args, ctx) {
    const reads = await requireBillingRead(env, ctx, billScope)
    const actor: Actor = { kind: 'agent', id: ctx.agent.id, name: ctx.agent.name, email: '', role: null, sessionId: null, capabilities: new Set([...reads, 'propose' as const]) }
    const { results: [made] } = await proposeBills(proposalFenced(env, ctx), actor, Input.of({ bills: [args] })) as { results: Row[] }
    if (made.refused) throw new ToolRefusal(made.refused, 'Nectar did not prepare this bill. Nothing was made.', { ...(made.detail === undefined ? {} : { detail: made.detail }), ...(made.next ? { next: made.next } : {}) })
    const { invoice, next: _next, ...rest } = made
    const next = `${made.payment_note ? 'Tell the company what payment_note says before anyone approves. ' : ''}${NEXT[made.status]}`
    return { result: { ...rest, approve_at: `${env.AUTH_ORIGIN}/app/proposals/${made.proposal}`, invoice: invoice ? (await oneOffInvoiceState(env, invoice)).invoiceState : null, next } }
  },
})
