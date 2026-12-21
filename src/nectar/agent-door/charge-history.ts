import type { Bindings } from '../../auth.server'
import { defineTool, ToolRefusal, type ToolContext } from '../../modules/agent-door/index.ts'
import { fingerprint } from '../core'
import { requireBillingRead } from './billing-access'
import { billingSnapshot, billingTarget, changed, checkBillingTarget, confirmBillingRead } from './billing-evidence'
import { cursorPattern, defaultLimit, historyOutput, maxCharges, readChargePage, stalePage } from './charge-page'

export const historyScope = 'read.charge_history'
const kind = 'charge_history'
type Selection = { customer: string; limit: number; cursor?: string }
type Summary = { pageDigest: string; limit: number }

async function basis(env: Bindings, ctx: ToolContext, summary: Summary) {
  await requireBillingRead(env, ctx, historyScope)
  const state = await billingSnapshot(env)
  const link = 'billingLink' in ctx.person ? ctx.person.billingLink : null
  const id = await billingTarget(env, ctx, state, { kind, link, ...summary })
  const cursorFor = async (customer: string, offset: number) => {
    const hash = await billingTarget(env, ctx, state, { kind, link, customer, limit: summary.limit, offset })
    return 'v1.' + offset + '.' + hash
  }
  return { ...state, id, cursorFor }
}

export function chargeHistory(env: Bindings) {
  // Read-only summaries and held arguments are saved verbatim by the door.
  // It binds the original request digest before target(). Reduce its working
  // copy to a checkable digest before review/hold. Only a live MCP call can
  // supply the private selection, never a stored summary or an approval POST.
  const selections = new WeakMap<object, Selection>()
  return defineTool({
    name: 'nectar.customer.charges', title: 'Review verified customer charges', scope: historyScope,
    clauses: ['CUS-001', 'NEC-11', 'PAY-004'], classes: ['sensitive'], readOnly: true,
    description: [
      'Verify account association independently. Use only the exact internal customer UUID.',
      'Newest receipt date and sequence first. Repeat the same customer and limit with nextCursor.',
      'Discard prior pages on a stale cursor. Account totals repeat by currency. Never sum pages.',
      'Net subtracts only verified linked refunds and reversals. Partial evidence cannot establish zero.',
      'No settlement, contact or refund authority.',
    ].join(' '),
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['customer'], properties: {
        customer: { type: 'string', format: 'uuid', maxLength: 36 },
        limit: { type: 'integer', minimum: 1, maximum: maxCharges, default: defaultLimit },
        cursor: { type: 'string', pattern: cursorPattern, maxLength: 83 },
      },
    },
    outputSchema: historyOutput,
    async target(args, ctx) {
      if (!ctx.approvers.length) {
        const { customer, cursor, limit = defaultLimit } = args as Selection
        const pageDigest = await fingerprint([customer, limit, cursor ?? null])
        selections.set(args, { customer, cursor, limit })
        delete args.customer
        delete args.cursor
        Object.assign(args, { pageDigest, limit })
      }
      return { kind, id: (await basis(env, ctx, args as Summary)).id }
    },
    classify: () => [{ class: 'sensitive', facts: { kind, measure: 1 } }],
    async run(args, ctx) {
      try {
        const snapshot = await basis(env, ctx, args as Summary)
        await checkBillingTarget(env, ctx, snapshot.id)
        const selection = selections.get(args)
        selections.delete(args)
        // Authorize this exact page without copying any amounts into the
        // retained approval outcome. The door re-runs reads on signed resume.
        if (!selection) {
          if (!ctx.approvers.length) throw changed()
          await confirmBillingRead(env, ctx, historyScope, snapshot)
          return { result: { available: false } }
        }
        const { customer, limit, cursor } = selection
        const cursorFor = (offset: number) => snapshot.cursorFor(customer, offset)
        const offset = cursor ? Number(cursor.split('.')[1]) : 0
        if (cursor && cursor !== await cursorFor(offset)) throw stalePage()
        const result = await readChargePage(env, customer, snapshot.timezone, limit, offset, cursorFor)
        await confirmBillingRead(env, ctx, historyScope, snapshot)
        return { result }
      } catch (error) {
        if (error instanceof ToolRefusal) throw error
        throw new ToolRefusal('book_read_unavailable', 'Cannot verify charge history. Check the native records.')
      }
    },
  })
}
