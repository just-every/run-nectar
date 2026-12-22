// An agent at the door prepares the bills of one signed sale. It gets native
// proposals and nothing more: a person approves them in Nectar, once, and only
// that lets any bill go out.
import type { Bindings } from '../../auth.server'
import { defineTool, ToolRefusal, type JsonSchema, type ToolContext } from '../../modules/agent-door/index.ts'
import type { Actor, Capability } from '../actor'
import { billedLater } from '../bill-plans'
import { proposeBills } from '../bills'
import { NectarError, type Row } from '../core'
import { BILLING_CURRENCIES } from '../currency-codes'
import { plainMoney } from '../decimal'
import { Input } from '../input'
import { oneOffInvoiceState, repeatedOneOffInvoice } from '../invoice-proposals'
import { proposeDraft } from '../proposals'
import { refusalNext } from '../refusal-next'
import { fenced } from './bank-tools'
import { requireBillingRead } from './billing-access'

export const billScope = 'prepare.bills'
const text = (maxLength: number, description?: string) => ({ type: 'string', minLength: 1, maxLength, ...(description ? { description } : {}) })
const object = (properties: Record<string, JsonSchema>, required: string[], description?: string) =>
  ({ type: 'object' as const, properties, required, additionalProperties: false, ...(description ? { description } : {}) })
const day = (description: string) => ({ type: 'string', format: 'date', description })
const decimal = (description: string) => text(20, `${description} Decimal text such as "315.00", without a currency sign.`)

const reference = text(120, 'A lasting ID for this one amount, such as one instalment of one offer revision. It is billed once, however often you call.')
const stage = text(200, 'Which part this bill asks for, such as Deposit.')
/** What differs between the bills of one sale. */
const amounts = {
  lines: { type: 'array', minItems: 1, maxItems: 20, items: object({ description: text(200), amount: decimal('Without tax.'), taxable: { type: 'boolean', description: 'The company’s own fact. Ask if it is not decided.' } }, ['description', 'amount', 'taxable']) },
  tax: object({ label: text(60), rate: text(12, 'Percent, such as "10.00".'), amount: decimal('The tax as signed.') }, ['rate', 'amount'], 'Leave out when the offer states no tax.'),
  total: decimal('Lines plus tax, exactly as signed.'),
  due_date: day('Today or later, and not before service_date.'),
  replaces: text(100, 'Only after a rejection or a cancellation: that proposal’s ID.'),
  tax_on_top: { type: 'boolean', description: 'True only when the offer states no tax and the company adds its tax on top.' },
}

const later = object({ reference, stage, service_date: day('The day this bill goes out, after today in the company’s timezone.'), ...amounts }, ['reference', 'service_date', 'lines', 'total', 'due_date'])

const bill = object({
  reference,
  source: object({
    agreement: text(120, 'The signed offer’s own ID.'), revision: { type: 'integer', minimum: 1, description: 'Which revision was signed. 1 if there was only one.' },
    stage, title: text(200), signed_on: day('The day it was signed.'),
    changes: text(120, 'The agreement this one changes, if any.'),
    also_billed: { type: 'array', maxItems: 40, items: text(120), description: 'Only after other_revision_billed, once a person decided to bill both.' },
  }, ['agreement', 'revision']),
  customer: object({
    external_id: text(80, 'The customer’s ID in the tool that holds the offer, or one you give it for good.'), name: text(160), billing_email: text(200), address: text(400),
    language: text(20), tax_exempt: { type: 'boolean' }, tax_exempt_ref: text(200), tax_country: text(2), tax_number: text(40), tax_destination_state: text(2),
    id: text(100, 'Only after customer_may_exist: the existing customer that is the same buyer.'), create: { type: 'boolean', description: 'Only after customer_may_exist: true when the buyer really is new.' },
  }, ['external_id', 'name', 'billing_email'], 'As signed. Nectar uses the customer with this external_id, or adds it on approval.'),
  currency: { enum: [...BILLING_CURRENCIES], description: 'As signed. It may differ from the company’s own; a customer keeps one currency for good.' },
  service_date: day('The day this bill goes out, in the company’s timezone. Leave out for an amount due now. A later day is approved now and issued then.'),
  ...amounts,
  later: { type: 'array', minItems: 1, maxItems: 19, items: later, description: 'The other amounts of the same sale, each with the later day it goes out. They share source, customer and currency, and one approval covers them all.' },
}, ['reference', 'source', 'customer', 'currency', 'lines', 'total', 'due_date'])

/** Every bill of the call in full. */
function billsOf({ later: rest, ...first }: Row): Row[] {
  const { stage: _stage, ...source } = first.source as Row
  return [first, ...((rest ?? []) as Row[]).map(({ stage: part, ...own }) => ({ ...own, source: { ...source, ...(part === undefined ? {} : { stage: part }) }, customer: first.customer, currency: first.currency }))]
}

/** The proposals are one native transaction, fenced by this call's admission. Telling the approvers about it follows,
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

const AGAIN = 'To see what became of it, call again with the same bill and a new idempotency_key: nothing is made twice.'
const NEXT: Record<string, string> = {
  pending: `A person with approval reads it at approve_at and approves or rejects it. Nothing is issued, emailed or charged before that. Give them the link. ${AGAIN}`,
  approved: 'It is approved; invoice says whether it was issued and what is still owed. Issued is not paid.',
  rejected: 'A person rejected this bill. Ask why. To prepare it again, send replaces with this proposal’s ID.',
}
const PLAN_NEXT: Record<string, string> = {
  pending: `A person with approval reads every bill of the plan at approve_at and approves or rejects them once. Nothing is issued, emailed or charged before that. Give them the link. After approval Nectar issues each bill on its issue_on by itself. ${AGAIN}`,
  approved: 'It is approved. planned says whether each bill is planned, held, issued or cancelled. A planned bill goes out on its issue_on by itself and is not owed before then: do not bill it again. A held bill says why and who acts. Issued is not paid.',
  rejected: 'A person rejected this plan. Ask why. To prepare it again, send replaces with each rejected proposal’s ID.',
  cancelled: 'A person cancelled this. Ask why. To prepare a bill again, send replaces with its proposal’s ID.',
}

const preparer = (ctx: ToolContext, reads: Iterable<Capability>): Actor =>
  ({ kind: 'agent', id: ctx.agent.id, name: ctx.agent.name, email: '', role: null, sessionId: null, capabilities: new Set([...reads, 'propose' as const]) })

export const billTools = (env: Bindings) => [billTool(env), correctionTool(env)]

/** A customer asks for the right name on a bill they already have. The agent prepares it; a person approves it. */
const correctionTool = (env: Bindings) => defineTool({
  name: 'nectar.bill.correct', title: 'Prepare a corrected name or address on a bill', scope: billScope, readOnly: false, untrusted: true, clauses: ['INV-005'], classes: ['standard'],
  description: 'A customer asks for another name or address on a bill already issued, such as the full company name. This prepares the correction; it changes nothing yet. A person approves it once in Nectar. Then the bill’s page and PDF print the new name and address and say that it was corrected and when. The amount, the tax and the number never change; for those a person issues a credit note and a new bill is prepared. Use the exact words the customer gave you. Nothing is mailed by this: after approval a person sends the bill again from its page, to the same address if need be.',
  inputSchema: object({
    invoice: text(100, 'The invoice number the customer sees, or its ID.'),
    name: text(160, 'The whole name the bill should print.'),
    address: { type: 'string', maxLength: 400, description: 'The whole address the bill should print, one line per line. Leave out to keep the address it has; send an empty text to print none.' },
    reason: text(500, 'Who asked for it and why. The company reads this; it is not printed.'),
    update_customer: { type: 'boolean', description: 'True to put the same name and address on the customer’s record too, for later bills. Say so to the company.' },
  }, ['invoice', 'name', 'reason']),
  outputSchema: { type: 'object' },
  async classify(_args, ctx, completed) {
    await requireBillingRead(env, ctx, billScope)
    return completed ? [...completed] : [{ class: 'standard', facts: { measure: 1 } }]
  },
  summary(args) {
    const { invoice, name, address, reason, update_customer } = args as unknown as Row
    return { target: { name }, items: [`Prepare a correction of invoice ${invoice} for approval`, `Name: ${name}`, ...(address === undefined ? [] : [`Address: ${address || 'none'}`]), ...(update_customer ? ['Also on the customer’s record'] : []), `Reason: ${reason}`] }
  },
  async run(args, ctx) {
    const actor = preparer(ctx, await requireBillingRead(env, ctx, billScope)), asked = args as Row
    try {
      const made = await proposeDraft(proposalFenced(env, ctx), actor, Input.of({ kind: 'amendment', title: `Correct the name on ${asked.invoice}`.slice(0, 200), payload: { ...asked, invoice_correction: true } })) as Row
      const { correction } = made.impact
      return { result: { proposal: made.id, status: 'pending', replayed: !!made.replayed, invoice: { id: correction.invoice, number: correction.number, totalCents: correction.totalCents, currency: correction.currency },
        from: correction.from, to: correction.to, update_customer: correction.updateCustomer, approve_at: `${env.AUTH_ORIGIN}/app/proposals/${made.id}`, invoice_at: `${env.AUTH_ORIGIN}/app/invoices/${correction.invoice}#invoice-email`,
        next: 'A person with approval reads it at approve_at and approves or rejects it. Until then the bill prints what it printed. Give them the link. After approval the customer’s earlier link shows the corrected bill; to mail it, a person presses Send it again at invoice_at. To see whether it was approved, call again with the same words and a new idempotency_key: invoice_details_unchanged means the bill now prints them.' } }
    } catch (error) {
      if (!(error instanceof NectarError) || error.status >= 500) throw error
      const next = refusalNext(error.code, actor, 'proposal.create')
      throw new ToolRefusal(error.code, 'Nectar did not prepare this. Nothing was made.', next ? { next } : {})
    }
  },
})

const billTool = (env: Bindings) => defineTool({
  name: 'nectar.bills.propose', title: 'Prepare the bills of a signed offer', scope: billScope, readOnly: false, untrusted: true, clauses: ['NEC-14'], classes: ['standard'],
  description: 'Prepare the bills for what a customer signed. Send an amount due now (a deposit or the whole price) as the bill. For a sale with several dates, send every amount in this one call: the others in later, each with the service_date it goes out on. Nectar works out the tax itself and refuses a bill whose total differs from the signed one. This makes proposals, never invoices: one person approves them once in Nectar. That issues a bill due now the same day, and Nectar issues each later bill on its day without asking again. It needs no Stripe key. A repeat returns the same proposals and their state. payment_note appears when a bill would not tell the customer how to pay; it says who can cure that, and holds nothing back. Send the offer’s own figures; never guess a tax treatment, a date or a customer.',
  inputSchema: bill, outputSchema: { type: 'object' },
  async classify(_args, ctx, completed) {
    await requireBillingRead(env, ctx, billScope)
    return completed ? [...completed] : [{ class: 'standard', facts: { measure: 1 } }]
  },
  summary(args) {
    const { customer, currency } = args as unknown as { customer: Row; currency: string }, bills = billsOf(args as Row)
    // A policy or an approver reads the whole sum this call asks a person to bill. A total that is not a number is refused later.
    const cents = bills.reduce((sum, row) => sum + Math.round(Number(row.total) * 100), 0)
    return { target: { name: customer.name, email: customer.billing_email }, amount: { value: Number.isFinite(cents) ? Number(plainMoney(cents)) : 0, currency },
      items: bills.flatMap(row => [`Prepare a bill for approval, reference ${row.reference}${row.service_date ? `, goes out ${row.service_date}` : ''}, due ${row.due_date}`, ...(row.lines as Row[]).map(line => `${line.description}: ${currency} ${line.amount}`)]) }
  },
  async run(args, ctx) {
    const reads = await requireBillingRead(env, ctx, billScope)
    const actor = preparer(ctx, reads)
    const bills = billsOf(args as Row), several = bills.length > 1
    // later is for later days. Without one, each bill would be prepared and approved by itself.
    if (several && !await billedLater(env, bills) && !(await Promise.all(bills.map(row => repeatedOneOffInvoice(env, { one_off_invoice: true, bill: row }).catch(() => null)))).every(Boolean))
      throw new ToolRefusal('later_needs_a_later_date', 'Nothing was made.', { next: 'Give each entry of later the day it goes out, after today in the company’s timezone. Send an amount that is due now in its own call.' })
    const { results } = await proposeBills(proposalFenced(env, ctx), actor, Input.of({ bills })) as { results: Row[] }
    const refused = results.find(row => row.refused && row.refused !== 'plan_not_prepared') ?? results.find(row => row.refused)
    if (refused) throw new ToolRefusal(refused.refused, 'Nectar did not prepare this. Nothing new was made.', { ...(several ? { reference: refused.reference } : {}), ...(refused.detail === undefined ? {} : { detail: refused.detail }), ...(refused.next ? { next: refused.next } : {}) })
    const answered = await Promise.all(results.map(async ({ invoice, ...row }): Promise<Row> => ({ ...row, invoice: invoice ? (await oneOffInvoiceState(env, invoice)).invoiceState : null })))
    const [{ next: own, ...made }, ...others] = answered
    // What still waits for a person speaks for the call, then what was approved.
    const waiting = answered.find(row => row.status === 'pending')
    const status = waiting ? 'pending' : answered.some(row => row.status === 'approved') ? 'approved' : made.status as string
    // An issued bill says what is held inside invoice.
    const notes = ['payment_note', 'credit_note'].filter(name => answered.some(row => row[name])), credited = !notes.includes('credit_note') && answered.some(row => row.invoice?.creditNote)
    const told = `${notes.length ? `Tell the company what ${notes.join(' and ')} say${notes.length > 1 ? '' : 's'}${waiting ? ' before anyone approves' : ''}. ` : ''}${credited ? 'Tell the company what invoice.creditNote says. ' : ''}`
    return { result: { ...made, ...(several ? { later: others } : {}), approve_at: `${env.AUTH_ORIGIN}/app/proposals/${(waiting ?? made).proposal}`,
      next: `${told}${(answered.some(row => row.plan) ? PLAN_NEXT : NEXT)[status]}${made.planned === 'held' ? ` This bill: ${own}` : ''}` } }
  },
})
