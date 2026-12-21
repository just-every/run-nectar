import type { Bindings } from '../../auth.server'
import { defineTool, ToolRefusal, type JsonSchema, type ToolContext } from '../../modules/agent-door/index.ts'
import { one } from '../core'
import { requireBillingRead, type Sponsor } from './billing-access'
import { billingSnapshot, billingTarget, checkBillingTarget, confirmBillingRead } from './billing-evidence'

export const renewalScope = 'read.renewal_dispute'
const kind = 'renewal_dispute'
const closed = (properties: Record<string, JsonSchema>) => ({
  type: 'object' as const, properties, required: Object.keys(properties), additionalProperties: false,
})
const uuid = { type: 'string', maxLength: 36, pattern: '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' }
const date = { type: 'string', format: 'date' }
const definition = 'Historical paid interval at hold, end exclusive. Staff review and current settings do not establish buyer authority, collection, settlement or service now or later.'

// Follow the original receipt even after term rollover or replacement. Never
// choose a dispute by date, receipt, cycle or the position of a history row.
async function evidence(env: Bindings, ctx: ToolContext, { subscription, hold }: Record<string, unknown>) {
  if (ctx.door !== 'mcp' || !ctx.consent) throw new ToolRefusal('forbidden', 'A signed Business grant is required.')
  await requireBillingRead(env, ctx, renewalScope)
  const snapshot = await billingSnapshot(env)
  const row = await one(env, `SELECT h.cycle, h.status AS review, i.period_start AS paidFrom,
      h.renewal_date AS paidUntil, r.number AS receiptNumber,
      CASE WHEN t.id IS NULL THEN 'no_active_term'
        WHEN t.auto_renew=1 AND t.cancelled_at IS NULL AND t.end_date=s.end_date THEN 'on' ELSE 'off' END AS currentAutomaticRenewal,
      CASE WHEN active.id=h.id THEN 'this' WHEN active.id IS NOT NULL THEN 'another' ELSE 'none' END AS currentHold
    FROM nc_renewal_holds h
    JOIN nc_subscriptions s ON s.id=h.subscription_id AND s.customer_id=h.customer_id
    JOIN nc_customers c ON c.id=s.customer_id AND c.erased_at IS NULL
    JOIN nc_renewal_terms original ON original.id=h.term_id AND original.subscription_id=s.id
    JOIN nc_invoices i ON i.id=h.invoice_id AND i.subscription_id=s.id AND i.customer_id=c.id
      AND i.status='issued' AND i.invoice_kind='recurring' AND i.period_end=h.renewal_date
    JOIN nc_payment_receipts r ON r.id=h.receipt_id
    JOIN nc_payments p ON p.id=r.payment_id AND p.customer_id=c.id
    JOIN nc_allocations a ON a.invoice_id=i.id AND a.payment_id=p.id AND a.amount_cents=i.total_cents
    LEFT JOIN nc_renewal_terms t ON t.subscription_id=s.id AND t.status='active'
    LEFT JOIN nc_renewal_holds active ON active.subscription_id=s.id AND active.status='held'
    WHERE s.id=? AND h.id=? AND NOT EXISTS(SELECT 1 FROM nc_erased_records
      WHERE record_id IN (s.id,h.id,c.id,original.id,i.id,r.id,p.id,a.id))`, subscription, hold)
  const result = row ? { available: true, ...row, definition } : { available: false }
  const sponsor: Sponsor = ctx.person
  const id = await billingTarget(env, ctx, snapshot, { kind, subscription, hold, link: sponsor.billingLink ?? null, result })
  return { ...snapshot, id, result }
}

export const renewalDispute = (env: Bindings) => defineTool({
  name: 'nectar.renewal.dispute', title: 'Verify one disputed renewal', scope: renewalScope,
  readOnly: true, classes: ['sensitive'], clauses: ['SUB-004'],
  description: 'Use the exact subscription and original hold IDs supplied by Finance. ' + definition,
  inputSchema: closed({ subscription: uuid, hold: uuid }),
  outputSchema: { anyOf: [closed({ available: { const: false } }), closed({
    available: { const: true }, cycle: { type: 'integer', minimum: 0 }, review: { enum: ['held', 'restored', 'nonrenewal'] },
    paidFrom: date, paidUntil: date, receiptNumber: { type: 'string' },
    currentAutomaticRenewal: { enum: ['on', 'off', 'no_active_term'] }, currentHold: { enum: ['this', 'another', 'none'] },
    definition: { const: definition },
  })] },
  classify: () => [{ class: 'sensitive', facts: { kind, measure: 1 } }],
  async target(args, ctx) {
    return { kind, id: (await evidence(env, ctx, args)).id }
  },
  async run(args, ctx) {
    const basis = await evidence(env, ctx, args)
    await checkBillingTarget(env, ctx, basis.id)
    await confirmBillingRead(env, ctx, renewalScope, basis)
    return { result: basis.result }
  },
})
