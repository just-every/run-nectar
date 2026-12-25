import type { Bindings } from '../../auth.server'
import { defineTool, ToolRefusal, type JsonSchema, type ToolContext, type ToolDefinition } from '../../modules/agent-door/index.ts'
import type { Actor } from '../actor'
import { recoveryScopes, requireBillingRead, type BillingScope } from './billing-access'
import { CADENCE_STAGES } from '../cadence-basis'
import { CARD_CHANGES, CARD_REASONS, cardAttention } from '../card-attention'
import { cadenceSourceSequence } from '../cadence-policy'
import { NectarError, one } from '../core'
import { BILLING_CURRENCIES, workspaceCurrency } from '../currency'
import { invoiceDeliveryStatus } from '../invoice-delivery'
import { DELIVERY_STATES } from '../invoice-delivery-status'
import { invoiceRefunds, REFUND_DELIVERY } from '../invoice-refunds'
import { moneyReceived } from '../money-received'
import { moneyTakenBack, TAKEN_BACK_CHOICES, TAKEN_BACK_KINDS } from '../money-taken-back'
import { countsRealMoneyOnly } from '../payment-mode'
import { plannedBills } from '../planned-bill-records'
import { collectionPlan } from '../proposals'
import { revenueReport } from '../revenue-reports'
import { upcoming } from '../upcoming'
import { reminderBasis } from '../collections'
import { openInvoices } from '../receivables'
import { billingWindow, confirmedCollections, windowInputs } from './billing-summary'
import { isNoFigure, noFigure, noFigureSchema } from './no-figure'
import { recordId } from './record-id'
import { reminderDue, pageSize, MAX_PAGE } from './reminder-due'
import { figures, outcomes, reminderRecovery } from './reminder-recovery'

export const closed = (properties: Record<string, JsonSchema>) => ({
  type: 'object' as const, properties, required: Object.keys(properties), additionalProperties: false,
})
export const integer = { type: 'integer' }, text = { type: 'string' }, flag = { type: 'boolean' }
export const date = { ...text, format: 'date' }
const uuid = { ...text, format: 'uuid' }
const period = { ...text, pattern: '^[0-9]{4}-(0[1-9]|1[0-2])$' }
const currency = { enum: [...BILLING_CURRENCIES] }
export const list = (items: JsonSchema) => ({ type: 'array', items })
const notFound = noFigure('not_found')
const PLANNED_PAGE = 100, CARD_PAGE = 200
const cardLabel = closed({ brand: { type: ['string', 'null'] }, last4: { type: ['string', 'null'] }, expires: text })
export const projection = (fields: Record<string, JsonSchema>, optional: Record<string, JsonSchema> = {}) => {
  const known = closed({ available: { const: true }, ...fields })
  return { type: 'object', oneOf: [noFigureSchema, { ...known, properties: { ...known.properties, ...optional } }] }
}

// A new grant authorizes only the named projection. Check the sponsor's
// native record families too. Never borrow an owner session or write power.
export function bookRead<Args extends Record<string, unknown> = Record<string, string>>(env: Bindings, scope: Exclude<BillingScope, 'read.reports'>, tool: Pick<ToolDefinition,
  'name' | 'title' | 'description' | 'clauses' | 'inputSchema' | 'outputSchema' | 'untrusted'>,
  read: (args: Args, actor: Actor, ctx: ToolContext) => Promise<unknown>) {
  const kind = scope.slice('read.'.length)
  return defineTool({
    ...tool, scope, readOnly: true, classes: ['sensitive'],
    classify: () => [{ class: 'sensitive', facts: { kind, measure: 1 } }],
    async run(args, ctx) {
      const { agent } = ctx
      const capabilities = await requireBillingRead(env, ctx, scope)
      const actor: Actor = { kind: 'agent', id: agent.id, name: agent.name, email: '', role: null,
        sessionId: null, capabilities }
      try {
        return { result: await read(args as Args, actor, ctx) }
      } catch (error) {
        if (error instanceof ToolRefusal) throw error
        if (error instanceof NectarError && isNoFigure(error.code)) return { result: noFigure(error.code) }
        throw new ToolRefusal('book_read_unavailable', 'Nectar could not verify this billing result.', { next: 'Check the source records in Nectar before quoting any figure.' })
      }
    },
  })
}

export function bookReads(env: Bindings) {
  return [
    bookRead(env, 'read.invoice_preview', {
      name: 'nectar.invoice.preview', title: 'Preview subscription invoices', clauses: ['USE-006', 'NEC-09'],
      description: 'Calculate one live subscription for a billing month. Distinguish estimates from issued figures. No saved draft, approval or issue.',
      inputSchema: closed({ subscription: recordId, period }),
      outputSchema: projection({ currency: text, invoices: list(closed({
        state: { enum: ['preview', 'issued'] }, start: date, end: date, billingDate: date,
        subtotalCents: integer, taxCents: integer, totalCents: integer, exceptions: list(text),
      })) }),
    }, async ({ subscription, period }, actor) => {
      const visible = () => one(env, `SELECT c.currency FROM nc_subscriptions s JOIN nc_customers c ON c.id=s.customer_id
        WHERE s.id=? AND s.billing_mode='live' AND c.status='active' AND c.erased_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (s.id,c.id))`, subscription)
      const customer = await visible()
      if (!customer) return notFound
      const view = await upcoming(env, actor, subscription, period)
      const invoices = ('invoices' in view ? view.invoices : [view]).map(row => ({
        state: row.state, start: row.period.start, end: row.period.end, billingDate: row.billingDueDate,
        subtotalCents: row.calculation.subtotalCents, taxCents: row.calculation.taxCents,
        totalCents: row.calculation.totalCents, exceptions: row.calculation.exceptions.map((e: { code: string }) => e.code),
      }))
      if ((await visible())?.currency !== customer.currency) return notFound
      return { available: true, currency: customer.currency, invoices }
    }),

    defineTool({
      ...reminderDue(env),
      name: 'nectar.reminder.due', title: 'Find overdue invoices for review', clauses: ['NEC-12', 'AR-001', 'AGENT-003'],
      description: 'Page through active accounts by overdue invoice, oldest first, each in its own currency. Never add rows in different currencies; the page currency is null when it holds several, or no row. Use customer for nectar.reminder.plan and invoice with recordedStage or stage for nectar.reminder.delivery under separate grants. Respect holds. nectar.reminder.send, under its own grant, sends one. This read gives no permission to contact or retry.',
      inputSchema: { type: 'object', additionalProperties: false, properties: {
        limit: { ...integer, minimum: 1, maximum: MAX_PAGE, default: pageSize({}) },
        cursor: { ...text, pattern: '^v1[.][0-9a-f-]{36}[.][0-9a-f]{64}$', maxLength: 104 },
      } },
      outputSchema: projection({
        asOf: date, currency: { enum: [...BILLING_CURRENCIES, null] }, coverage: { enum: ['complete', 'partial'] },
        reasons: list({ enum: ['more_pages'] }), nextCursor: { type: ['string', 'null'] },
        invoices: { ...list(closed({
          customer: recordId, invoice: uuid, dueDate: date, daysOverdue: { ...integer, minimum: 1 },
          currency, balanceCents: { ...integer, minimum: 1 }, stage: { enum: [...CADENCE_STAGES] },
          recordedStage: { enum: [...CADENCE_STAGES, null] },
          next: { enum: ['review_plan', 'check_delivery', 'review_stale_evidence', 'hold'] },
          hold: { enum: ['account_disputed', 'promise', 'money_held', 'plan_unavailable', null] },
          promisedThrough: { type: ['string', 'null'], format: 'date' },
        })), maxItems: MAX_PAGE },
      }),
    }),

    bookRead(env, 'read.reminder_plan', {
      name: 'nectar.reminder.plan', title: 'Plan an overdue reminder', clauses: ['NEC-12', 'AGENT-003'],
      description: 'Check an active customer for overdue balances, in the customer’s own currency, after promises and account disputes. When there is nothing to plan, reason and next say why. Internal planning only. No recipient, message, approval, contact permission or send: nectar.reminder.send does that, under its own grant.',
      inputSchema: closed({ customer: recordId }),
      outputSchema: projection({ currency, balanceCents: integer, overdue: list(closed({
        dueDate: date, daysOverdue: integer, balanceCents: integer, cause: { enum: ['expired_card', 'missing_po', 'unknown'] },
      })) }),
    }, async ({ customer }) => {
      try {
        const sequence = await cadenceSourceSequence(env)
        const { impact } = await collectionPlan(env, { customer })
        if (sequence !== await cadenceSourceSequence(env)) throw new ToolRefusal('cadence_source_changed', 'The account changed during reminder planning.', { next: 'Read the current plan again before considering any reminder.' })
        if (!Number.isSafeInteger(impact.balanceCents)) throw new ToolRefusal('book_read_unavailable', 'Nectar could not verify this billing result.', { next: 'Check the source records in Nectar before quoting any figure.' })
        const overdue = impact.overdue.map(({ dueDate, daysOverdue, balanceCents }, index) =>
          ({ dueDate, daysOverdue, balanceCents, cause: impact.diagnoses[index].cause }))
        return { available: true, currency: impact.currency, balanceCents: impact.balanceCents, overdue }
      } catch (error) {
        if (!(error instanceof NectarError)) throw error
        if (error.code === 'customer_not_found') return notFound
        if (error.code !== 'nothing_overdue') throw error
        const { day } = await reminderBasis(env, customer), open = await openInvoices(env, customer)
        if (!open.length) return noFigure('nothing_owed')
        return open.every(row => row.due_date >= day) ? noFigure('not_yet_due', `The first unpaid bill is due on ${open[0].due_date}.`) : noFigure('nothing_overdue')
      }
    }),

    bookRead<{ invoice: string; stage: number }>(env, 'read.reminder_delivery', {
      name: 'nectar.reminder.delivery', title: 'Check a reminder', clauses: ['AR-001', 'AGENT-003'],
      description: 'Local evidence for one issued invoice and stage (days from due date), sent by a cadence or by nectar.reminder.send. Acceptance leaves delivery uncertain. Both events can coexist. No proof of payment or permission to contact or retry.',
      inputSchema: closed({ invoice: uuid, stage: { type: 'integer', enum: [...CADENCE_STAGES] } }),
      outputSchema: projection({
        status: { enum: ['no_record', 'not_attempted', 'uncertain', 'accepted', 'rejected', 'rate_limited',
          'suppressed', 'failed', 'delivered', 'bounced', 'delivered_and_bounced'] },
        followUp: { enum: ['none', 'open', 'done', 'unknown'] },
      }),
    }, async ({ invoice, stage }) => {
      // Same event keys as cadenceReport, in one snapshot with visibility and the exact bounce task.
      const row = await one(env, `SELECT d.status,d.claimed_at,delivered.occurred_at AS delivered,
        bounced.occurred_at AS bounced,t.status AS follow_up
        FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id
        LEFT JOIN nc_cadence_deliveries d ON d.invoice_id=i.id AND d.stage=?
        LEFT JOIN nc_cadence_mail_events delivered ON delivered.delivery_id=d.id AND delivered.event='email.delivered'
        LEFT JOIN nc_cadence_mail_events bounced ON bounced.delivery_id=d.id AND bounced.event='email.bounced'
        LEFT JOIN nc_tasks t ON t.id=bounced.task_id AND t.invoice_id=i.id AND t.customer_id=c.id
        WHERE i.id=? AND i.status='issued' AND c.status='active' AND c.erased_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (i.id,c.id,d.id,bounced.task_id))`, stage, invoice)
      if (!row) return notFound
      if (row.bounced !== null) {
        const followUp = ['open', 'done'].includes(row.follow_up) ? row.follow_up : 'unknown'
        return { available: true, status: row.delivered !== null ? 'delivered_and_bounced' : 'bounced', followUp }
      }
      const status = row.delivered !== null ? 'delivered'
        : row.status === null ? 'no_record'
        : row.claimed_at === null && ['awaiting_approval', 'pending', 'superseded'].includes(row.status) ? 'not_attempted'
        : ['accepted', 'rejected', 'rate_limited', 'suppressed', 'failed'].includes(row.status) ? row.status : 'uncertain'
      return { available: true, status, followUp: 'none' }
    }),

    bookRead(env, 'read.invoice_delivery', {
      name: 'nectar.invoice.delivery', title: 'Check an invoice email', clauses: ['INV-002'],
      description: 'Did one issued invoice go by email? status covers the billing recipients, worst first; sends lists each address by role, never the address itself. accepted means the mail service took it, never that it was received, read or paid. not_sent means nothing went out; next says who settles it. refused carries the service’s reason. A person who opted out gets no news and no offers, by any route; only a bill they owe, or its reminder, may still go. A person who did not ask for the company’s mail gets nothing more, bills included. unknown may have been sent: do not repeat it, look at the mail service and tell the owner. delivered and bounced are provider events for the whole message. next is the next step. This read gives no permission to send, resend or contact anyone: nectar.invoice.send does that, under its own grant.',
      inputSchema: closed({ invoice: uuid }),
      outputSchema: projection({ status: { enum: [...DELIVERY_STATES] }, next: text, sends: list(closed({
        role: { enum: ['billing', 'copy', 'archive'] }, status: { enum: [...DELIVERY_STATES] }, reason: { type: ['string', 'null'] },
        delivered: flag, bounced: flag, next: text,
      })) }),
    }, async ({ invoice }) => {
      const visible = () => one(env, `SELECT 1 FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id
        WHERE i.id=? AND i.status='issued' AND c.status='active' AND c.erased_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (i.id,c.id))`, invoice)
      if (!await visible()) return notFound
      const delivery = await invoiceDeliveryStatus(env, invoice)
      return await visible() ? { available: true, ...delivery } : notFound
    }),

    bookRead(env, recoveryScopes[0], {
      name: 'nectar.reminder.recovery', title: 'Measure applications after reminder attempts',
      clauses: ['AR-001', 'AGENT-003', 'RPT-002', 'PAY-004'],
      description: `Requires ${recoveryScopes.join(', ')}. Count distinct invoices in the company’s own currency with newly recorded payments after the first cadence claim in [from,to) UTC through asOf. Check coverage and outcomes. No proof of causation, receipt or settlement. No contact or retry authority.`,
      inputSchema: closed(windowInputs),
      outputSchema: closed({
        ...windowInputs, currency, definition: text, timing: text, limits: text, available: flag,
        coverage: { enum: ['complete', 'partial', 'no_source', 'read_failure'] },
        reasons: list({ enum: ['no_dated_claims', 'attempt_date_unknown', 'refund_date_unknown', 'refund_evidence_incomplete', 'read_failure'] }),
        stages: { type: ['array', 'null'], items: closed({
          stage: { enum: [...CADENCE_STAGES] }, outcome: { enum: [...outcomes, 'not_attempted', 'unknown_date'] }, count: integer,
        }) },
        totals: { anyOf: [closed(figures), { type: 'null' }] },
        byFirstOutcome: { type: ['array', 'null'], items: closed({ outcome: { enum: [...outcomes] }, ...figures }) },
      }),
    }, async (args, _actor, ctx) => ({ ...args, ...await reminderRecovery(ctx.db, billingWindow(args, ctx.now()), await workspaceCurrency(env)) })),

    bookRead<{ status?: string; customer?: string; plan?: string }>(env, 'read.planned_bills', {
      name: 'nectar.bills.planned', title: 'Read planned bills', clauses: ['NEC-14'],
      description: 'The bills of sales with several dates: which day each goes out, what was issued and what is held. Read it every day: needsAttention counts bills that need someone, a plan that waits for approval included, and next says who does what. One approval covers a plan; Nectar then issues each bill on its day by itself, so never prepare one again on its day. To plan a new sale, send all its bills in one nectar.bills.propose call. invoiceId is the ID other tools take, such as nectar.invoice.send. delivery not_emailed on an issued bill means that no email took it to the customer; next then says how to send it. paymentNote appears when bills still to go out would not say how to pay. A planned bill is not owed, overdue or revenue until it is issued.',
      inputSchema: { type: 'object', properties: { status: { enum: ['awaiting_approval', 'planned', 'held', 'issued', 'cancelled'] }, customer: text, plan: text }, required: [], additionalProperties: false },
      outputSchema: projection({ asOf: date, timezone: text, issueHour: integer, note: text, needsAttention: integer, more: flag, bills: list(closed({
        proposal: text, plan: text, reference: text, customer: text, status: text, issueOn: date, dueOn: date, currency, taxCents: integer, totalCents: integer, needsAttention: flag,
        reason: { type: ['string', 'null'] }, next: { type: ['string', 'null'] }, invoice: { type: ['string', 'null'] }, invoiceId: { type: ['string', 'null'] }, balanceCents: { type: ['integer', 'null'] }, delivery: { type: ['string', 'null'] },
      })) }, { paymentNote: text }),
    }, async (args, actor) => {
      const read = await plannedBills(env, actor, new URL(`https://nectar.invalid/?${new URLSearchParams(args as Record<string, string>)}`))
      return { available: true, asOf: read.as_of, timezone: read.timezone, issueHour: read.issue_hour, note: read.note, ...(read.payment_note ? { paymentNote: read.payment_note } : {}), needsAttention: read.needs_attention, more: read.more || read.bills.length > PLANNED_PAGE,
        bills: read.bills.slice(0, PLANNED_PAGE).map(bill => ({ proposal: bill.proposal, plan: bill.plan, reference: bill.reference, customer: bill.customer.id, status: bill.status, issueOn: bill.issue_on, dueOn: bill.due_on,
          currency: bill.currency, taxCents: bill.tax_cents, totalCents: bill.total_cents, needsAttention: bill.needs_attention, reason: bill.held?.reason ?? null,
          // An issued bill that is owed and that no email took to the customer still needs somebody to send it.
          next: bill.next ?? (bill.invoice?.balance_cents && bill.invoice.delivery?.status === 'not_emailed' ? bill.invoice.delivery.next : null),
          invoice: bill.invoice?.number ?? null, invoiceId: bill.invoice?.id ?? null, balanceCents: bill.invoice?.balance_cents ?? null, delivery: bill.invoice?.delivery?.status ?? null })) }
    }),

    bookRead(env, 'read.card_attention', {
      name: 'nectar.cards.attention', title: 'Whose card needs a new one', clauses: ['PAY-005', 'PORT-004'],
      description: 'Every customer whose card the bank declined, that has expired or that expires this month or next (attention), and every card put in use in the last 90 days with who did it: the customer, or a member of the company (changed). declined means the last charge of that card was refused and none has gone through since. From Nectar’s own records; a card changed in Stripe itself shows after the next charge. For one customer, nectar.customer.card asks Stripe now. next says how the customer puts in a new card. It charges nothing and contacts nobody. more is true when the list is longer.',
      inputSchema: closed({}),
      outputSchema: projection({ asOf: date, more: flag, next: text,
        attention: list(closed({ customer: text, livemode: flag, reasons: list({ enum: [...CARD_REASONS] }), card: cardLabel, declinedAt: { type: ['string', 'null'] }, declineCode: { type: ['string', 'null'] } })),
        changed: list(closed({ customer: text, livemode: flag, at: text, change: { enum: [...CARD_CHANGES] }, by: { enum: ['customer', 'member'] }, card: cardLabel })) }),
    }, async (_args, actor) => {
      const read = await cardAttention(env, actor)
      return { available: true, asOf: read.asOf, more: read.more || read.attention.length > CARD_PAGE || read.changed.length > CARD_PAGE, next: read.next,
        attention: read.attention.slice(0, CARD_PAGE).map(({ customer, livemode, reasons, card, declinedAt, declineCode }) => ({ customer, livemode, reasons, card, declinedAt, declineCode })),
        changed: read.changed.slice(0, CARD_PAGE).map(({ customer, livemode, at, change, by, card }) => ({ customer, livemode, at, change, by, card })) }
    }),

    bookRead(env, 'read.money_taken_back', {
      name: 'nectar.money.taken_back', title: 'Bills whose money went back', clauses: ['PAY-004', 'AR-004'],
      description: 'Every bill whose money left again and that waits for a person’s decision: a card dispute the company lost (dispute_lost), or a refund made in Stripe that has no credit note yet (refunded_in_stripe). The bill still counts as paid and access goes on, unless accessEndsOn names a day. choices are what a person with approval can do at the page next names: collect_again makes the bill owed again, end_access ends the subscription, leave closes the item. Tell the owner the bill, the amount and the choices. You cannot decide, and nothing is charged by itself. stripeReports false means that no Stripe webhook is set up: Nectar then hears of no refund or dispute made in Stripe, so an empty list does not mean there were none. more is true when the list is longer.',
      inputSchema: closed({}),
      outputSchema: projection({ asOf: date, stripeReports: flag, more: flag, items: list(closed({ kind: { enum: [...TAKEN_BACK_KINDS] }, reference: text, date, invoice: text, number: text, customer: text, amountCents: integer, currency: text,
        subscription: { type: ['string', 'null'] }, accessEndsOn: { type: ['string', 'null'] }, choices: list({ enum: [...TAKEN_BACK_CHOICES] }), next: text })) }),
    }, async (_args, actor) => {
      const read = await moneyTakenBack(env, actor)
      return { available: true, asOf: read.asOf, stripeReports: read.stripeReports, more: read.more || read.items.length > CARD_PAGE,
        items: read.items.slice(0, CARD_PAGE).map(({ customerName: _name, ...item }) => item) }
    }),

    bookRead(env, 'read.refund_status', {
      name: 'nectar.refund.status', title: 'Check invoice refund requests', clauses: ['INV-005'],
      description: 'Local refund requests of one invoice, in its currency. delivery sent means the processor accepted it at completedAt; it does not show the customer’s bank posted it. mode null is a returned wire or check a person recorded; the person sent that money. A refund made in the processor is listed only once a person prepares or issues its credit; its money already went back. Claimed or uncertain means unresolved. Never retry a debit or refund. Use collections for verified cash including outside refunds.',
      inputSchema: closed({ invoice: uuid }),
      outputSchema: projection({ currency: text, requests: list(closed({
        status: { enum: ['pending', 'claimed', 'uncertain', 'completed', 'failed', 'stopped'] },
        mode: { enum: ['test', 'live', null] }, destination: { enum: ['balance', 'original'] }, amountCents: integer,
        delivery: { enum: [...REFUND_DELIVERY] }, completedAt: { type: ['string', 'null'] },
      })) }),
    }, async ({ invoice }, actor) => {
      const visible = () => one(env, `SELECT i.currency FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id
        WHERE i.id=? AND i.status='issued' AND c.status='active' AND c.erased_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (i.id,c.id))`, invoice)
      const issued = await visible()
      if (!issued) return notFound
      const requests = (await invoiceRefunds(env, actor, invoice)).map(({ status, mode, destination, amountCents, delivery, completedAt }) =>
        ({ status, mode, destination, amountCents, delivery, completedAt: completedAt ? new Date(completedAt).toISOString() : null }))
      return await visible() ? { available: true, currency: issued.currency, requests } : notFound
    }),

    bookRead(env, 'read.collection_detail', {
      name: 'nectar.collections.detail', title: 'Reconcile collections by evidence', clauses: ['RPT-002', 'PAY-004'],
      description: 'Split confirmed_collections for [from,to) UTC through asOf by currency and first evidence. Sum netCents within a currency. Legacy includes both possible instants once. Only complete coverage establishes zero.',
      inputSchema: closed(windowInputs),
      outputSchema: closed({
        ...windowInputs, available: flag, testPayments: { enum: ['included', 'excluded'] }, coverage: { enum: ['complete', 'partial', 'no_source', 'read_failure'] },
        reasons: list(closed({ code: text, detail: text })),
        amounts: { type: ['array', 'null'], items: closed({
          basis: { enum: ['application', 'native', 'processor', 'legacy'] }, currency: text,
          paymentCount: integer, grossCents: integer, refundCount: integer, refundedCents: integer, netCents: integer,
        }) },
      }),
    }, async (args, _actor, ctx) => {
      const result = await confirmedCollections(ctx.db, billingWindow(args, ctx.now()), 'source', await countsRealMoneyOnly(env))
      return { ...args, ...result, available: result.coverage === 'complete' }
    }),

    bookRead(env, 'read.money_received', {
      name: 'nectar.money.received', title: 'Money that came in between two days', clauses: ['RPT-002', 'PAY-004'],
      description: 'What came in from one calendar day to another, both included, and how much it is together: payments by the day they arrived, each currency by itself, with one entry in days for each day that has any. Use it for “what came in since Friday”. receivedCents is the total and equals its days. Money given back stands beside it in givenBackCents and is not taken off. unclearReturns counts returns whose evidence does not agree and which are in no figure. note names what else is left out: say it with the total. Never add two currencies.',
      inputSchema: closed({ from: date, to: date }),
      outputSchema: projection({ from: date, to: date, timezone: text, testPayments: { enum: ['included', 'excluded'] }, unclearReturns: integer, note: text,
        currencies: list(closed({ currency, receivedCents: integer, payments: integer, givenBackCents: integer, returns: integer,
          days: list(closed({ date, receivedCents: integer, payments: integer, givenBackCents: integer, returns: integer })) })) }),
    }, async ({ from, to }, actor) => {
      try { return { available: true, ...await moneyReceived(env, actor, from, to) } }
      catch (error) {
        if (error instanceof NectarError && error.code === 'invalid_period') throw new ToolRefusal('invalid_arguments', 'from may not be after to, to may not be after today, and one read covers at most 366 days.')
        throw error
      }
    }),

    bookRead(env, 'read.revenue_month', {
      name: 'nectar.revenue.month', title: 'Reconcile monthly revenue', clauses: ['REV-001'],
      description: 'Read the native pretax roll-forward for one business-local month, in the one currency the company uses. Unavailable when records use several currencies. Opening plus net billings less recognition equals closing. When refundsNotCreditedCents is present, the month is not final: that much cash was refunded, tax included, and no credit has taken it out of this revenue yet. No close, journal posting or sync.',
      inputSchema: closed({ period }),
      outputSchema: projection({ currency, period, closed: flag,
        openingCents: integer, billingsCents: integer, creditsCents: integer, netBillingsCents: integer,
        recognizedCents: integer, closingCents: integer, accruedContractAssetCents: integer, deferredLiabilityCents: integer,
      }, { refundsNotCreditedCents: integer }),
    }, async ({ period }, actor, { origin }) => {
      const url = new URL('/app/revenue', origin)
      url.searchParams.set('period', period)
      const { currency, months: [month], refundsNotCredited } = await revenueReport(env, actor, url)
      const { openingCents, billingsCents, creditsCents, netBillingsCents, recognizedCents, closingCents,
        accruedContractAssetCents, deferredLiabilityCents, closed } = month
      return { available: true, currency, period, closed, openingCents, billingsCents, creditsCents,
        netBillingsCents, recognizedCents, closingCents, accruedContractAssetCents, deferredLiabilityCents,
        ...(refundsNotCredited?.count ? { refundsNotCreditedCents: -refundsNotCredited.amountCents } : {}) }
    }),
  ]
}
