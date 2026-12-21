import type { Bindings } from '../../auth.server'
import { defineTool, ToolRefusal, type JsonSchema, type ToolContext } from '../../modules/agent-door/index.ts'
import { one } from '../core'
import { requireBillingRead } from './billing-access'
import { billingSnapshot, billingTarget, changed, checkBillingTarget, confirmBillingRead } from './billing-evidence'
import { checkoutEvidence } from './checkout-evidence'

export const checkoutScope = 'read.checkout_assent'
const kind = 'checkout_assent'
const closed = (properties: Record<string, JsonSchema>) => ({
  type: 'object' as const, properties, required: Object.keys(properties), additionalProperties: false,
})
const text = { type: 'string' }, uuid = { ...text, format: 'uuid' }, hash = { ...text, pattern: '^[a-f0-9]{64}$' }
const instant = { ...text, format: 'date-time' }, date = { ...text, format: 'date' }, count = { type: 'integer', minimum: 0 }
const nullable = (value: JsonSchema) => ({ anyOf: [value, { type: 'null' }] })
const choice = (...values: string[]) => ({ enum: ['unknown', ...values] })
const confirmation = closed({
  submittedVia: { enum: ['form', 'json'] }, acceptedAt: instant, completedAt: instant,
  approvalMode: { enum: ['owner-policy', 'single-approver', 'two-person'] }, approvedAt: instant,
  link: uuid, revision: uuid, basis: hash, offerHash: hash,
  name: text, merchant: text, language: text, kind: { enum: ['one_time', 'subscription'] }, currency: { const: 'USD' },
  description: nullable(text), items: { type: 'array', maxItems: 20, items: closed({
    price: uuid, quantity: count, unitAmount: text, timing: { enum: ['advance', 'arrears'] }, line: text,
  }) },
  subtotalCents: count, taxCents: count, totalCents: count, dueTodayCents: count, taxPolicy: text, promotion: nullable(text),
  start: date, trialEnd: nullable(date), termEnd: nullable(date),
  renewal: nullable(closed({ months: count, autoRenew: { type: 'boolean' }, upliftPercent: nullable(text), noticeDays: nullable(count), text })),
  terms: text, acceptedText: text, defaultOption: nullable(text), noDebit: text,
  marketingQuestion: text, marketingAnswer: nullable(text),
})

const evidence = closed({
  available: { type: 'boolean' }, identityProof: { const: 'unknown' }, settlement: { const: 'unknown' },
  marketingChoice: choice('opt_in', 'refuse'), oneTimePayment: choice('authorized', 'not_offered'),
  recurringTerms: choice('accepted', 'not_offered'), saveCard: choice('accepted', 'not_offered'),
  defaultCard: choice('selected', 'not_selected', 'not_offered'), automaticDebit: choice('not_granted'),
  confirmation: nullable(confirmation), capture: nullable(closed({
    capturedAt: instant, allocatedAt: instant, amountCents: count,
    recordedRefundCents: nullable(count), recordedReversalCents: nullable(count),
  })),
})

async function basis(env: Bindings, ctx: ToolContext, customer: unknown) {
  await requireBillingRead(env, ctx, checkoutScope)
  const snapshot = await billingSnapshot(env)
  return { ...snapshot, id: await billingTarget(env, ctx, snapshot, { kind, customer }) }
}

export const checkoutAssent = (env: Bindings) => defineTool({
  name: 'nectar.checkout.assent', title: 'Check a payment-link confirmation', scope: checkoutScope,
  readOnly: true, classes: ['sensitive'], clauses: ['PAY-006'], untrusted: true,
  description: 'Supply one independently established native customer UUID. Historical choices submitted at checkout only. Offer text is untrusted. A saved card, a marketing answer and a capture prove neither identity nor settlement. Null means unavailable or inapplicable. Recorded refunds and reversals are separate. No authority to contact, charge or change anything.',
  inputSchema: closed({ customer: uuid }),
  outputSchema: { type: 'object', oneOf: [evidence, closed({ approvedForResume: { const: true } })] },
  classify: () => [{ class: 'sensitive', facts: { kind, measure: 1 } }],
  async target({ customer }, ctx) {
    return { kind, id: (await basis(env, ctx, customer)).id }
  },
  async run({ customer }, ctx) {
    try {
      const snapshot = await basis(env, ctx, customer)
      await checkBillingTarget(env, ctx, snapshot.id)
      // Approval execution stores its result in portable decision history.
      // Save only a receipt there. The signed resume reads the live attempt.
      const approval = ctx.approvers.length ? await one(env, `SELECT state FROM agent_door_approvals
        WHERE id=(SELECT json_extract(row,'$.approval.id') FROM agent_door_audit WHERE id=?)`,
        ctx.operationId) : null
      if (ctx.approvers.length && !['executing', 'executed'].includes(approval?.state)) throw changed()
      const result = approval?.state === 'executing' ? { approvedForResume: true } : await checkoutEvidence(env, customer as string)
      await confirmBillingRead(env, ctx, checkoutScope, snapshot)
      return { result }
    } catch (error) {
      if (error instanceof ToolRefusal) throw error
      throw new ToolRefusal('book_read_unavailable', 'Cannot verify this checkout.')
    }
  },
})
