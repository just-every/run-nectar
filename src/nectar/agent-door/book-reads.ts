import type { Bindings } from '../../auth.server'
import { defineTool, ToolRefusal, type JsonSchema, type ToolContext, type ToolDefinition } from '../../modules/agent-door/index.ts'
import type { Actor } from '../actor'
import { requireBillingRead, type BillingScope } from './billing-access'
import { cadenceSourceSequence } from '../cadence-policy'
import { NectarError, one } from '../core'
import { invoiceRefunds } from '../invoice-refunds'
import { collectionPlan } from '../proposals'
import { revenueReport } from '../revenue-reports'
import { upcoming } from '../upcoming'
import { billingWindow, confirmedCollections, windowInputs } from './billing-summary'

const closed = (properties: Record<string, JsonSchema>) => ({
  type: 'object' as const, properties, required: Object.keys(properties), additionalProperties: false,
})
const integer = { type: 'integer' }, text = { type: 'string' }, flag = { type: 'boolean' }
const uuid = { ...text, format: 'uuid' }, date = { ...text, format: 'date' }
const period = { ...text, pattern: '^[0-9]{4}-(0[1-9]|1[0-2])$' }
const list = (items: JsonSchema) => ({ type: 'array', items })
const unavailable = { available: false }
const projection = (fields: Record<string, JsonSchema>) => ({
  type: 'object', oneOf: [closed({ available: { const: false } }), closed({ available: { const: true }, ...fields })],
})

// A new grant authorizes only the named projection. Check the sponsor's
// native record families too. Never borrow an owner session or write power.
function bookRead(env: Bindings, scope: Exclude<BillingScope, 'read.reports'>, tool: Pick<ToolDefinition,
  'name' | 'title' | 'description' | 'clauses' | 'inputSchema' | 'outputSchema'>,
  read: (args: Record<string, string>, actor: Actor, ctx: ToolContext) => Promise<unknown>) {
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
        return { result: await read(args as Record<string, string>, actor, ctx) }
      } catch (error) {
        if (error instanceof ToolRefusal) throw error
        if (error instanceof NectarError && ['business_not_configured', 'subscription_not_in_period',
          'previous_biller_period', 'billing_window_not_due', 'usd_report_requires_currency_report'].includes(error.code)) {
          return { result: unavailable }
        }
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
      inputSchema: closed({ subscription: uuid, period }),
      outputSchema: projection({ currency: text, invoices: list(closed({
        state: { enum: ['preview', 'issued'] }, start: date, end: date, billingDate: date,
        subtotalCents: integer, taxCents: integer, totalCents: integer, exceptions: list(text),
      })) }),
    }, async ({ subscription, period }, actor) => {
      const visible = () => one(env, `SELECT c.currency FROM nc_subscriptions s JOIN nc_customers c ON c.id=s.customer_id
        WHERE s.id=? AND s.billing_mode='live' AND c.status='active' AND c.erased_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (s.id,c.id))`, subscription)
      const customer = await visible()
      if (!customer) return unavailable
      const view = await upcoming(env, actor, subscription, period)
      const invoices = ('invoices' in view ? view.invoices : [view]).map(row => ({
        state: row.state, start: row.period.start, end: row.period.end, billingDate: row.billingDueDate,
        subtotalCents: row.calculation.subtotalCents, taxCents: row.calculation.taxCents,
        totalCents: row.calculation.totalCents, exceptions: row.calculation.exceptions.map((e: { code: string }) => e.code),
      }))
      if ((await visible())?.currency !== customer.currency) return unavailable
      return { available: true, currency: customer.currency, invoices }
    }),

    bookRead(env, 'read.reminder_plan', {
      name: 'nectar.reminder.plan', title: 'Plan an overdue reminder', clauses: ['NEC-12', 'AGENT-003'],
      description: 'Check an active USD customer for overdue balances after promises and account disputes. Internal planning only. No recipient, message, approval, contact permission or send.',
      inputSchema: closed({ customer: uuid }),
      outputSchema: projection({ currency: { const: 'USD' }, balanceCents: integer, overdue: list(closed({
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
        return { available: true, currency: 'USD', balanceCents: impact.balanceCents, overdue }
      } catch (error) {
        if (error instanceof NectarError && ['customer_not_found', 'nothing_overdue', 'collection_account_disputed',
          'invalid_recipient', 'currency_path_not_supported'].includes(error.code)) return unavailable
        throw error
      }
    }),

    bookRead(env, 'read.refund_status', {
      name: 'nectar.refund.status', title: 'Check invoice refund requests', clauses: ['INV-005'],
      description: 'Local USD invoice refund requests only. Claimed or uncertain means unresolved. Never retry a debit or refund. Use collections for verified cash including outside refunds.',
      inputSchema: closed({ invoice: uuid }),
      outputSchema: projection({ currency: { const: 'USD' }, requests: list(closed({
        status: { enum: ['pending', 'claimed', 'uncertain', 'completed', 'failed', 'stopped'] },
        destination: { enum: ['balance', 'original'] }, amountCents: integer,
      })) }),
    }, async ({ invoice }, actor) => {
      const visible = () => one(env, `SELECT 1 FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id
        WHERE i.id=? AND i.status='issued' AND i.currency='USD' AND c.status='active' AND c.erased_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (i.id,c.id))`, invoice)
      if (!await visible()) return unavailable
      const requests = (await invoiceRefunds(env, actor, invoice)).map(({ status, destination, amountCents }) =>
        ({ status, destination, amountCents }))
      return await visible() ? { available: true, currency: 'USD', requests } : unavailable
    }),

    bookRead(env, 'read.collection_detail', {
      name: 'nectar.collections.detail', title: 'Reconcile collections by evidence', clauses: ['RPT-002', 'PAY-004'],
      description: 'Split confirmed_collections for [from,to) UTC through asOf by currency and first evidence. Sum netCents within a currency. Legacy includes both possible instants once. Only complete coverage establishes zero.',
      inputSchema: closed(windowInputs),
      outputSchema: closed({
        ...windowInputs, available: flag, coverage: { enum: ['complete', 'partial', 'no_source', 'read_failure'] },
        reasons: list(closed({ code: text, detail: text })),
        amounts: { type: ['array', 'null'], items: closed({
          basis: { enum: ['application', 'native', 'processor', 'legacy'] }, currency: text,
          paymentCount: integer, grossCents: integer, refundCount: integer, refundedCents: integer, netCents: integer,
        }) },
      }),
    }, async (args, _actor, ctx) => {
      const result = await confirmedCollections(ctx.db, billingWindow(args, ctx.now()), 'source')
      return { ...args, ...result, available: result.coverage === 'complete' }
    }),

    bookRead(env, 'read.revenue_month', {
      name: 'nectar.revenue.month', title: 'Reconcile monthly revenue', clauses: ['REV-001'],
      description: 'Read the native USD pretax roll-forward for one business-local month. Opening plus net billings less recognition equals closing. No close, journal posting or sync.',
      inputSchema: closed({ period }),
      outputSchema: projection({ currency: { const: 'USD' }, period, closed: flag,
        openingCents: integer, billingsCents: integer, creditsCents: integer, netBillingsCents: integer,
        recognizedCents: integer, closingCents: integer, accruedContractAssetCents: integer, deferredLiabilityCents: integer,
      }),
    }, async ({ period }, actor, { origin }) => {
      const url = new URL('/app/revenue', origin)
      url.searchParams.set('period', period)
      const { months: [month] } = await revenueReport(env, actor, url)
      const { openingCents, billingsCents, creditsCents, netBillingsCents, recognizedCents, closingCents,
        accruedContractAssetCents, deferredLiabilityCents, closed } = month
      return { available: true, currency: 'USD', period, closed, openingCents, billingsCents, creditsCents,
        netBillingsCents, recognizedCents, closingCents, accruedContractAssetCents, deferredLiabilityCents }
    }),
  ]
}
