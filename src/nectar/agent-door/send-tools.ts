// An agent at the door mails a customer one issued bill, or one due reminder. Both use Nectar's own words, records and mail
// service, and each is a kind of mail of its own: the owner's first yes to it lets later ones go, until they take it back.
import type { Bindings } from '../../auth.server'
import { defineTool, ToolRefusal, type ClassAndFacts, type JsonSchema, type ToolContext, type ToolDefinition } from '../../modules/agent-door/index.ts'
import { withMoneyDisplay } from '../../modules/agent-door/page-words.ts'
import type { Actor } from '../actor'
import { planReminder, sendPlannedReminder, type ReminderPlan } from '../agent-reminders'
import { guard, NectarError, one, type Row } from '../core'
import { BILLING_CURRENCIES } from '../currency-codes'
import { planInvoiceMail, sendPlannedInvoice, type InvoiceMailPlan, type NoSend } from '../invoice-delivery'
import { DELIVERY_STATES, deliveryNext, deliveryState, type DeliveryState } from '../invoice-delivery-status'
import type { SendYes } from '../send-yes'
import { proposalFenced } from './bill-tools'
import { requireBillingRead, type BillingScope } from './billing-access'

export const sendScopes = ['send.bills', 'send.reminders'] as const
const text = { type: 'string' }, flag = { type: 'boolean' }, uuid = { type: 'string', format: 'uuid' }
const closed = (properties: Record<string, JsonSchema>, required = Object.keys(properties)) => ({ type: 'object' as const, properties, required, additionalProperties: false })

/** What to do about mail that may have been sent. */
const UNCLEAR = (read: string) => `Do not repeat it, also not another way. Look at this invoice with ${read} and at the mail service, and tell the owner.`
type Told = [message: string, next: string]
/** Why nothing was sent, in words, and who can change it. */
const REFUSALS: Record<string, Told> = {
  invoice_not_found: ['Nectar has no such invoice.', 'Use the invoice ID from nectar.bills.propose, nectar.bills.planned or nectar.reminder.due, not its number.'],
  invoice_not_issued: ['This invoice is not issued yet, so there is nothing to mail.', 'A person with approval issues it in Nectar. Call again after that.'],
  customer_not_active: ['This customer is archived in Nectar, so it is not mailed.', 'Ask a person whether the customer should be active.'],
  invoice_mail_queued: ['Nectar already has this mail waiting to go and sends it by itself, so a second one is not sent.', 'Read nectar.invoice.delivery: next says what it waits for.'],
  invoice_mail_turned_off: ['The owner turned invoice email off, so nothing was sent.', 'Only the owner can turn it on again, in Nectar under Billing, Invoice email delivery (/app/billing#invoice-delivery). Ask them.'],
  mail_off: ['Nectar has no working mail service, so nothing was sent.', 'The owner sets it up or turns it on in this installation’s mail settings. Tell them. Until then a person can share the PDF another way.'],
  business_stopped: ['The Business is stopped, so nothing was sent.', 'Only the owner can start it again.'],
  invoice_resend_with_person: ['A person is reviewing a resend of this invoice in Nectar, so a second one is not sent.', 'Let them finish, or call again when their review has run out after half an hour.'],
  invoice_mail_unclear: ['An earlier email of this invoice got no clear answer. It may have been sent, so it is not sent again.', `${UNCLEAR('nectar.invoice.delivery')} Only when the customer or the mail service says it never came, call with copy: true and a new idempotency_key. That mail says it is a copy.`],
  invoice_copy_unclear: ['An earlier copy of this invoice got no clear answer. It may have been sent, so another is not sent.', `${UNCLEAR('nectar.invoice.delivery')} When the customer or the mail service says it never came, a person with approval can send it again on the invoice in Nectar.`],
  customer_said_stop: ['Every address for this customer said they did not ask for this company’s mail, so not even a bill is mailed to them.', 'Send them nothing, by any route. The bill stays open. Ask the company who else should receive its mail.'],
  invoice_copy_just_sent: ['A copy of this invoice went out within the last day, so another is not sent.', 'Read nectar.invoice.delivery to see what became of it.'],
  invoice_already_mailed: ['This invoice was already mailed to every billing address, so it is not sent again.', 'Do not send it another way. If the customer asks for it again, call with copy: true. That mail says it is a copy.'],
  invoice_bounced: ['The mail with this invoice came back, so the customer does not have it at that address.', 'Get a working billing address, have it corrected on the customer, then call nectar.invoice.send.'],
  invoice_disputed: ['The customer disputes this invoice, or another one on the account, so nothing is mailed.', 'A person settles the dispute in Nectar first.'],
  payment_promised: ['The customer promised to pay by promised_through, so nothing is mailed before then.', 'Look again after that day.'],
  invoice_money_held: ['Money is waiting that may already pay this bill, so Nectar does not ask for payment of it until a person decides.', 'Ask the company whether that money is for this bill. A person with approval opens Credit held on the invoice in Nectar and puts the money on the bill, or presses “Ask for this bill in full”. Then call again with a new idempotency_key. Do not ask the customer another way.'],
  nothing_owed: ['This invoice was voided, credited or written off, so nothing is mailed about it.', 'Do not ask the customer for it.'],
  invoice_paid: ['This invoice is paid, so no reminder is sent.', 'Nothing more is needed.'],
  invoice_delivery_unavailable: ['This invoice cannot be mailed now.', 'Read nectar.invoice.delivery for the reason.'],
  invoice_delivery_recipient_required: ['A billing address of this customer is not valid, so nothing was sent.', 'Have it corrected on the customer, then call again.'],
  invoice_pdf_character_unsupported: ['The invoice has a character its PDF cannot show, so it was not sent.', 'A person corrects the invoice in Nectar.'],
  not_overdue: ['This invoice is not overdue yet, so no reminder is sent.', 'The first reminder can go the day after due_date.'],
  payment_under_way: ['A payment for this invoice is being collected or is under way, so no reminder is sent.', 'Read the invoice again once the payment has an answer.'],
  cadence_sends_it: ['A reminder schedule the owner approved sends this reminder by itself, so a second one is not sent.', 'Read nectar.reminder.delivery later to see what became of it.'],
  cadence_waits_for_person: ['A reminder schedule the owner set up prepares this reminder, and a person approves it in Nectar. A second one is not sent.', 'Tell a person who handles receivables to approve it under Collections cadences.'],
  reminder_waits: ['The mail service is at its sending limit, so this reminder waits. Nectar sends it by itself when the limit passes.', 'Do not send it another way. Read nectar.reminder.delivery later to see what became of it.'],
  reminder_unclear: ['This reminder got no clear answer from the mail service. It may have been sent, so it is not sent again.', `${UNCLEAR('nectar.reminder.delivery')} If the invoice is still unpaid, the next reminder can go from next_reminder_from.`],
  reminder_already_sent: ['The reminder for this stage was already sent, so it is not sent again.', 'If the invoice is still unpaid, the next one can go from next_reminder_from. After the last one, a person takes over.'],
  invoice_never_mailed: ['Nectar never mailed this invoice, so a reminder could reach someone who never had the bill.', 'Send the bill first with nectar.invoice.send. If you know the customer got it another way, call again with has_bill: true.'],
  changed_meanwhile: ['The invoice, its customer or its words changed while this was being sent. Nothing was sent.', 'Call again with a new idempotency_key.'],
}
/** Refusals that end by themselves or with a setting. */
const PASSING = ['invoice_mail_turned_off', 'mail_off', 'business_stopped', 'invoice_money_held', 'invoice_resend_with_person', 'invoice_mail_queued']
/** Refusals about an earlier mail that may have been sent. */
const MAY_HAVE_GONE = ['invoice_mail_unclear', 'invoice_copy_unclear', 'reminder_unclear']
const refuse = ({ refused, detail }: NoSend) => {
  const [message, next] = REFUSALS[refused] ?? ['Nectar did not send this.', 'Read nectar.invoice.delivery, or ask a person to look at the invoice in Nectar.']
  return new ToolRefusal(refused, message, { ...detail, ...(MAY_HAVE_GONE.includes(refused) ? { uncertain: true } : {}), next })
}

const AGAIN = 'Then call nectar.reminder.send again with a new idempotency_key.'
const reminderNext = (state: DeliveryState, code?: string) =>
  state === 'unknown' ? 'No clear answer came back, so it may have been sent. Nectar sends no second one for this stage. ' + UNCLEAR('nectar.reminder.delivery')
    : code === 'mail_off' ? `${REFUSALS.mail_off.join(' ')}` : deliveryNext(state, code, AGAIN)

type Plan = Pick<InvoiceMailPlan, 'invoice' | 'recipients' | 'subject' | 'text'>
interface Kind<P extends Plan> {
  name: string; title: string; description: string; scope: BillingScope; words: string; clauses: string[]
  inputSchema: ReturnType<typeof closed>; outputSchema: JsonSchema; item(plan: P): string
  plan(args: Row): Promise<P | NoSend>
  send(env: Bindings, actor: Actor, plan: P, guards: D1PreparedStatement[], yes: SendYes): Promise<Row>
}

function sendTool<P extends Plan>(env: Bindings, kind: Kind<P>): ToolDefinition {
  const plans = new WeakMap<object, P | NoSend>()
  const planned = async (args: Row, fresh = false) => {
    if (fresh || !plans.has(args)) plans.set(args, await kind.plan(args))
    return plans.get(args)!
  }
  // A refusal is told here and never from classify: there it would use up a yes the owner just gave.
  const sendable = async (args: Row, fresh = false): Promise<P> => {
    const plan = await planned(args, fresh)
    if ('refused' in plan) throw refuse(plan)
    return plan
  }
  // The owner's Today reads a request that waits. One that can no longer go is over there. One that only waits for mail to
  // work again stays. A new call has no request yet, and is told why.
  const over = async (args: Row, ctx: ToolContext) => {
    const plan = await planned(args)
    return 'refused' in plan && !PASSING.includes(plan.refused) && !ctx.approvers.length &&
      await one(env, "SELECT 1 FROM agent_door_approvals WHERE state='pending' AND json_extract(saved,'$.principal.operationId')=?", ctx.operationId) ? plan : null
  }
  return withMoneyDisplay(defineTool({
    name: kind.name, title: kind.title, description: kind.description, scope: kind.scope, readOnly: false, untrusted: true, clauses: kind.clauses, classes: ['external'],
    inputSchema: kind.inputSchema, outputSchema: kind.outputSchema,
    standing: { words: { [kind.name]: kind.words }, async kind(args, ctx) {
      if (await over(args, ctx)) return null
      await sendable(args)
      return kind.name
    } },
    async classify(args, ctx, completed) {
      await requireBillingRead(env, ctx, kind.scope)
      if (completed) return [...completed]
      const plan = await planned(args, true)
      return [{ class: 'external', facts: { measure: 'refused' in plan ? 1 : plan.recipients.length, counterparty: 'known' } }] satisfies ClassAndFacts[]
    },
    target: args => ({ kind: 'invoice', id: String(args.invoice) }),
    async summary(args, ctx) {
      const ended = await over(args, ctx)
      if (ended) return { items: [refuse(ended).message] }
      const plan = await sendable(args), { invoice } = plan
      return { text: `${plan.subject}\n\n${plan.text}`, target: { id: invoice.id, name: `${invoice.number}, ${invoice.customer}` }, recipients: plan.recipients,
        amount: { value: invoice.owedCents / 100, currency: invoice.currency }, items: [kind.item(plan)] }
    },
    async run(args, ctx) {
      const actor: Actor = { kind: 'agent', id: ctx.agent.id, name: ctx.agent.name, email: '', role: null, sessionId: null, capabilities: new Set(await requireBillingRead(env, ctx, kind.scope)) }
      const native = proposalFenced(env, ctx), guards = ctx.standing ? [guard(native, 'standing_approval_withdrawn', ctx.standing.sql, ...ctx.standing.values)] : []
      let plan = await sendable(args)
      const read = [plan.text, plan.subject, ...plan.recipients].join('\n')
      // Any change to the books since the plan was read stops the claim. Look again, and send only what still holds.
      for (let tries = 0; ; tries++) {
        try { return { result: await kind.send(native, actor, plan, guards, ctx.standing ? 'kind' : ctx.approvers.length ? 'words' : 'rule') } } catch (error) {
          if (!(error instanceof NectarError) || !CHANGED.includes(error.code)) throw withdrawn(error)
          if (tries === 3) throw refuse({ refused: 'changed_meanwhile' })
          plan = await sendable(args, true)
          // The owner said yes to exact words. Other words need another yes.
          if (ctx.approvers.length && [plan.text, plan.subject, ...plan.recipients].join('\n') !== read) throw refuse({ refused: 'changed_meanwhile' })
        }
      }
    },
  }), { summary: Object.fromEntries(BILLING_CURRENCIES.map(currency => [currency, 'major' as const])) })
}
const CHANGED = ['cadence_source_changed', 'cadence_already_reserved', 'cadence_already_claimed', 'invoice_delivery_already_claimed', 'already_exists']
const withdrawn = (error: unknown) => error instanceof NectarError && error.code === 'standing_approval_withdrawn'
  ? new ToolRefusal(error.code, 'The owner took back the lasting yes to this kind of mail, or agents were stopped, before it was sent. Nothing was sent.', { next: 'Call again with a new idempotency_key. Company policy or a newer lasting yes can decide it. Otherwise it waits for the owner.' })
  : error instanceof NectarError && REFUSALS[error.code] ? refuse({ refused: error.code }) : error

export const sendTools = (env: Bindings): ToolDefinition[] => [
  sendTool<InvoiceMailPlan>(env, {
    name: 'nectar.invoice.send', title: 'Mail a bill to the customer', scope: 'send.bills', clauses: ['INV-002'],
    description: 'Mail one issued bill to the customer from Nectar, in Nectar’s own words, with the invoice and how to pay. Then Nectar knows it went, to whom and what came of it. Company policy decides whether it goes, and where the policy names no customer mail the first bill waits for the owner’s yes; after a lasting yes later ones go at once. Each address gets a bill once, however often you call. copy: true sends it again on purpose and the mail says it is a copy. status accepted means the mail service took it, never that it was received or read. refused and not_sent mean nothing went; next says who settles it. If Nectar already mailed the bill at issue, this says so. Never mail the bill another way as well.',
    inputSchema: closed({ invoice: { ...uuid, description: 'The issued invoice’s ID.' }, copy: { ...flag, description: 'Only when the customer asked for the bill again, or an earlier mail got no clear answer and the customer or the mail service says it never came.' } }, ['invoice']),
    outputSchema: closed({ invoice: uuid, number: text, copy: flag, status: { enum: [...DELIVERY_STATES] }, next: text, sends: { type: 'array', items: { type: 'object' } } }),
    words: 'Mail customers the bills Nectar has issued to them, each once per billing address, and a copy when it is asked for.',
    item: ({ current: { message }, invoice }) => message.copy ? `Mail a copy of invoice ${invoice.number}, which says that it is a copy` : `Mail invoice ${invoice.number}, with the invoice itself`,
    plan: args => planInvoiceMail(env, String(args.invoice), args.copy === true),
    async send(native, actor, plan, guards, yes) {
      const { status, next, sends } = await sendPlannedInvoice(native, actor, plan, guards, yes)
      return { invoice: plan.invoice.id, number: plan.invoice.number, copy: !!plan.current.message.copy, status, next, sends }
    },
  }),
  sendTool<ReminderPlan>(env, {
    name: 'nectar.reminder.send', title: 'Mail a payment reminder', scope: 'send.reminders', clauses: ['AR-001', 'AGENT-003'],
    description: 'Mail the customer one reminder of one overdue bill from Nectar, with what is paid, what is still owed and how to pay. Reminders are a kind of mail of their own: company policy decides whether one goes, and where the policy names no customer mail the first waits for the owner’s yes; after a lasting yes later ones go at once. One goes at each stage: 1, 7 and 15 days after the due date. None goes when the bill is paid, void, disputed, promised or being collected, or when a reminder schedule the owner approved sends it: the answer then says so. status accepted means the mail service took it, never that it was received or read. Use nectar.reminder.due to find overdue bills. Never remind the customer another way as well.',
    inputSchema: closed({ invoice: { ...uuid, description: 'The overdue invoice’s ID.' }, has_bill: { ...flag, description: 'Only after invoice_never_mailed, when you know the customer got the bill another way.' } }, ['invoice']),
    outputSchema: closed({ invoice: uuid, number: text, stage: { type: 'integer' }, status: { enum: [...DELIVERY_STATES] }, reason: { type: ['string', 'null'] }, next: text }),
    words: 'Mail customers a reminder of a bill that is overdue and still owed, at most once 1, 7 and 15 days after its due date.',
    item: ({ invoice }) => `Mail one reminder of invoice ${invoice.number}, which is overdue`,
    plan: args => planReminder(env, String(args.invoice), args.has_bill === true),
    async send(native, actor, plan, guards, yes) {
      const { status: outcome, code, off } = await sendPlannedReminder(native, actor, plan, guards, yes)
      const status: DeliveryState = off || outcome === 'failed' ? 'not_sent' : deliveryState(outcome)
      const reason = off ? 'business_mail_recipient_forbidden' : outcome === 'failed' ? 'invoice_delivery_transport_unavailable' : code
      return { invoice: plan.invoice.id, number: plan.invoice.number, stage: plan.stage, status, reason: reason ?? null, next: reminderNext(status, reason) }
    },
  }),
]
