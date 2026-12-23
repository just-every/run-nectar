// A customer asks for the right name on a bill they already have. An agent at
// the door prepares it; a person approves it, and only then the bill changes.
import type { Bindings } from '../../auth.server'
import { defineTool, ToolRefusal } from '../../modules/agent-door/index.ts'
import { NectarError, type Row } from '../core'
import { Input } from '../input'
import { quoted } from '../outside-text'
import { proposeDraft } from '../proposals'
import { refusalNext } from '../refusal-next'
import { billScope, object, preparer, proposalFenced, text } from './bill-tools'
import { requireBillingRead } from './billing-access'

export const correctionTool = (env: Bindings) => defineTool({
  name: 'nectar.bill.correct', title: 'Prepare a corrected name or address on a bill', scope: billScope, readOnly: false, untrusted: true, clauses: ['INV-005'], classes: ['standard'],
  description: 'A customer asks for another name or address on a bill already issued, such as the full company name. This prepares the correction; it changes nothing yet. A person approves it once in Nectar. Then the bill’s page and PDF print the new name and address and say that it was corrected and when. The amount, the tax and the number never change; for those a person issues a credit note and a new bill is prepared. Use the exact words the customer gave you. Nothing is mailed by this: after approval a person sends the bill again from its page, or you send a copy with nectar.invoice.send and copy true, to the same address if need be.',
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
    return { target: { name }, items: [`Prepare a correction of invoice ${quoted(invoice)} for approval`, `Name: ${quoted(name, 160)}`, ...(address === undefined ? [] : [`Address: ${address ? quoted(address, 400) : 'none'}`]), ...(update_customer ? ['Also on the customer’s record'] : []), `The agent’s reason: ${quoted(reason, 500)}`] }
  },
  async run(args, ctx) {
    const actor = preparer(ctx, await requireBillingRead(env, ctx, billScope)), asked = args as Row
    try {
      const made = await proposeDraft(proposalFenced(env, ctx), actor, Input.of({ kind: 'amendment', title: `Correct the name on ${asked.invoice}`.slice(0, 200), payload: { ...asked, invoice_correction: true } })) as Row
      const { correction } = made.impact
      return { result: { proposal: made.id, status: 'pending', replayed: !!made.replayed, invoice: { id: correction.invoice, number: correction.number, totalCents: correction.totalCents, currency: correction.currency },
        from: correction.from, to: correction.to, update_customer: correction.updateCustomer, approve_at: `${env.AUTH_ORIGIN}/app/proposals/${made.id}`, invoice_at: `${env.AUTH_ORIGIN}/app/invoices/${correction.invoice}#invoice-email`,
        next: 'A person with approval reads it at approve_at and approves or rejects it. Until then the bill prints what it printed. Give them the link. After approval the customer’s earlier link shows the corrected bill; to mail it, a person presses Send it again at invoice_at, or you call nectar.invoice.send with copy true. To see whether it was approved, call again with the same words and a new idempotency_key: invoice_details_unchanged means the bill now prints them.' } }
    } catch (error) {
      if (!(error instanceof NectarError) || error.status >= 500) throw error
      const next = refusalNext(error.code, actor, 'proposal.create')
      throw new ToolRefusal(error.code, 'Nectar did not prepare this. Nothing was made.', next ? { next } : {})
    }
  },
})
