import type { Bindings } from '../../auth.server'
import { defineTool, ToolRefusal, type JsonSchema, type ToolContext } from '../../modules/agent-door/index.ts'
import { invoiceAllocations, invoiceDefinition } from '../allocation-report'
import { clockInstant } from '../clock'
import { requireBillingRead } from './billing-access'
import { billingSnapshot, billingTarget, checkBillingTarget, confirmBillingRead } from './billing-evidence'

const closed = (properties: Record<string, JsonSchema>) => ({
  type: 'object' as const, properties, required: Object.keys(properties), additionalProperties: false,
})
const text = { type: 'string' }, date = { ...text, format: 'date' }, uuid = { ...text, format: 'uuid' }
const instant = { ...text, format: 'date-time', pattern: '^.{10}T.{8}(\\.[0-9]{1,3})?Z$' }
const count = { type: 'integer', minimum: 0 }
const nullable = (schema: JsonSchema) => ({ anyOf: [schema, { type: 'null' }] })
const list = (properties: Record<string, JsonSchema>) => ({ type: 'array', items: closed(properties), maxItems: 100 })
const refund = nullable(count)
export const allocationAmounts = closed({
  currency: text,
  activity: closed({
    recordedCents: count, firstAppliedPayments: count, firstAppliedPaymentCents: count,
    applications: count, appliedCents: count, appliedFromOlderPaymentsCents: count,
    reversals: count, reversedCents: count, reversedFromEarlierApplicationsCents: count,
    returnedUnappliedCents: count, refunds: refund, refundedCents: refund,
  }),
  windowApplications: closed({ reversedCents: count, allocatedCents: count }),
  atCutoff: closed({
    recordedCents: count, appliedCents: count, reversedCents: count, allocatedCents: count,
    accountsWithAllocations: count, invoicesWithAllocations: count, unappliedCents: count,
    returnedUnappliedCents: count, refundedCents: refund, reopenedCents: count, reopenedInvoices: count,
  }),
})

export const allocationScope = 'read.invoice_allocations'
const kind = 'invoice_allocations'
const inputs = { invoice: uuid, asOf: instant }

async function basis(env: Bindings, ctx: ToolContext, args: Record<string, unknown>) {
  await requireBillingRead(env, ctx, allocationScope)
  const { invoice, asOf } = args as Record<string, string>
  if (!(Date.parse(asOf) <= clockInstant(env))) throw new ToolRefusal('invalid_arguments', 'Choose a cutoff no later than now.')
  const snapshot = await billingSnapshot(env)
  const id = await billingTarget(env, ctx, snapshot, { kind, invoice, asOf, definition: invoiceDefinition })
  return { snapshot, id, invoice, asOf }
}

export const invoiceAllocationTool = (env: Bindings) => defineTool({
  name: 'nectar.invoice.allocations', title: 'Reconcile an issued invoice with applications and returns',
  scope: allocationScope, readOnly: true, classes: ['sensitive'], clauses: ['NEC-11', 'PAY-004', 'RPT-002', 'RPT-003'],
  description: 'One invoice under separate consent. ' + invoiceDefinition,
  inputSchema: closed(inputs),
  outputSchema: closed({
    available: { type: 'boolean' }, coverage: { enum: ['complete', 'partial', 'no_source', 'read_failure'] },
    reasons: list({ code: text, detail: text }), definition: text, asOf: instant, observedAt: instant,
    evidence: nullable(closed({
      invoice: uuid, currency: text, issueDate: date, dueDate: date, issuedAt: instant, totalCents: count,
      creditsAndNetWriteOffsCents: count, balanceCents: count, appliedCents: count, reversedCents: count,
      allocatedCents: count, reopenedCents: count,
      applications: list({ allocation: uuid, payment: uuid, receivedOn: date, recordedAt: instant, firstAppliedAt: instant,
        appliedAt: instant, paymentCents: count, unappliedCents: count, amountCents: count, allocatedCents: count }),
      reversals: list({ allocation: uuid, amountCents: count, effectiveAt: instant, firstNoticeAt: nullable(instant) }),
      refunds: nullable(list({ payment: uuid, amountCents: count, source: { enum: ['native', 'processor'] },
        effectiveAt: instant, firstNoticeAt: nullable(instant) })),
    })),
  }),
  classify: () => [{ class: 'sensitive', facts: { kind, measure: 1 } }],
  async target(args, ctx) {
    return { kind, id: (await basis(env, ctx, args)).id }
  },
  async run(args, ctx) {
    const { snapshot, id, invoice, asOf } = await basis(env, ctx, args)
    await checkBillingTarget(env, ctx, id)
    const result = await invoiceAllocations(env, invoice, asOf, clockInstant(env))
    await confirmBillingRead(env, ctx, allocationScope, snapshot)
    return { result }
  },
})
