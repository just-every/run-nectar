import type { Bindings } from '../../auth.server'
import { defineTool, ToolRefusal, type JsonSchema, type ToolContext } from '../../modules/agent-door/index.ts'
import type { Actor } from '../actor'
import { clockInstant } from '../clock'
import { fingerprint, NectarError, one } from '../core'
import { today } from '../dates'
import { NORMALIZED_POLICY } from '../normalized-metrics'
import { normalizedReport } from '../normalized-reports'
import type { SaasMonth } from '../saas-metrics'
import { requireBillingRead } from './billing-access'

export const retentionScope = 'read.retention_month'
const kind = 'retention_month'
const periodSchema = { type: 'string', maxLength: 7, pattern: '^(?!0000|9999-12)[0-9]{4}-(0[1-9]|1[0-2])$' }
const closed = (properties: Record<string, JsonSchema>) => ({
  type: 'object' as const, properties, required: Object.keys(properties), additionalProperties: false,
})
const count = { type: 'integer', minimum: 0 }
const ratio = closed({ numerator: count, denominator: count, value: { type: ['number', 'null'] } })
const movementCounts = { new: count, expansion: count, contraction: count, churn: count, reactivation: count }
const totals = {
  openingCustomers: count, payingCustomers: count, openingMrrCents: count, closingMrrCents: count,
  newMrrCents: count, expansionMrrCents: count, reactivationMrrCents: count,
  contractionMrrCents: { type: 'integer', maximum: 0 }, churnMrrCents: { type: 'integer', maximum: 0 },
  logoChurn: ratio, revenueChurn: ratio, netRetention: ratio, grossRetention: ratio,
  arpaCents: { type: ['integer', 'null'], minimum: 0 },
} satisfies Partial<Record<keyof SaasMonth, JsonSchema>>
const definition = [
  'A paying customer has positive normalized USD MRR across their subscriptions at business-local month end.',
  'First positive MRR is new. A return after a zero month is reactivation. Add all five movements to opening MRR.',
  'Contraction and churn are negative. Retention covers opening customers only. Null means no denominator.',
  'Contract run rate is independent of paid_starts, applied cash, collections and recognized revenue.',
].join(' ')

// Only project native totals. Movement rows, cohorts and source operands are private.
function aggregate(month: SaasMonth) {
  const fields = Object.keys(totals) as (keyof typeof totals)[]
  const movementCustomers = { new: 0, expansion: 0, contraction: 0, churn: 0, reactivation: 0 }
  for (const movement of month.movements) movementCustomers[movement.kind]++
  return { ...Object.fromEntries(fields.map(field => [field, month[field]])), movementCustomers }
}

type BillingState = { generation: number; timezone: string | null; sequence: number; revision: number }
const hasEnded = (env: Bindings, timezone: string | null, period: string) =>
  !!timezone && period < today(timezone, clockInstant(env)).slice(0, 7)

// The native privacy generation advances with billing writes, including erasure.
// Bind even a change that leaves every total identical, without saving any rows
// in the approval. A month becoming observable also requires a new decision.
async function evidence(env: Bindings, ctx: ToolContext, period: string) {
  const row = await one<BillingState>(env, `SELECT g.value AS generation,b.timezone,
    json_extract(s.envelope,'$.seq') AS sequence,json_extract(s.envelope,'$.revision') AS revision
    FROM nc_privacy_generation g LEFT JOIN nc_business b ON b.singleton=1
    JOIN agent_door_state s ON s.id=1 WHERE g.id=1`)
  if (!row || !Number.isSafeInteger(row.generation)) throw new ToolRefusal('book_read_unavailable', 'Cannot verify billing history.')
  const ended = hasEnded(env, row.timezone, period)
  const id = await fingerprint({ kind, period, ended, generation: row.generation, timezone: row.timezone,
    revision: row.revision, definition: NORMALIZED_POLICY, installation: env.RER_OWNER_CLAIM_INSTALLATION_ID,
    sponsor: ctx.person.id, agent: ctx.agent.id, client: ctx.clientId, consent: ctx.consent })
  return { ...row, id, ended }
}

type Basis = Awaited<ReturnType<typeof evidence>>

// The report reads several tables. Confirm visibility, policy and the same
// generation after evaluating history, before releasing even a zero.
async function confirmRead(env: Bindings, ctx: ToolContext, period: string, basis: Basis) {
  await requireBillingRead(env, ctx, retentionScope)
  const current = await one<{ generation: number }>(env, `SELECT g.value AS generation FROM agent_door_state s
    JOIN agent_door_agents a ON a.id=? JOIN nc_privacy_generation g ON g.id=1
    WHERE s.id=1 AND a.sponsor=? AND a.revoked=0 AND s.local_paused=0 AND json_extract(s.envelope,'$.paused')=0
    AND json_extract(s.envelope,'$.seq')=? AND json_extract(s.envelope,'$.exp')*1000>?
    AND NOT EXISTS(SELECT 1 FROM json_each(s.envelope,'$.revoked.consents') WHERE value=?)
    AND NOT EXISTS(SELECT 1 FROM json_each(s.envelope,'$.revoked.agents') WHERE value=a.id)`,
    ctx.agent.id, ctx.person.id, basis.sequence, ctx.now(), ctx.consent ?? null)
  if (!current) throw new ToolRefusal('forbidden', 'The authority for this billing read changed.')
  if (current.generation !== basis.generation || hasEnded(env, basis.timezone, period) !== basis.ended) throw changed()
}

async function readMonth(env: Bindings, actor: Actor, origin: string, period: string, basis: Basis) {
  const { timezone, ended } = basis
  if (!timezone) return { period, available: false, coverage: 'no_source', reason: 'business_not_configured' }
  if (!ended) return { period, available: false, coverage: 'partial', reason: 'month_not_ended' }
  const url = new URL('/app/reports/normalized-mrr', origin)
  url.searchParams.set('period', period)
  const report = await normalizedReport(env, actor, 'normalized-mrr', url)
  const month = report.saas?.months.find(row => row.period === period)
  if (!month) return { period, available: false, coverage: 'no_source', reason: 'no_contract_history' }
  return { period, timezone, available: true, coverage: 'complete', currency: 'USD', definition, ...aggregate(month) }
}

export const retentionMonth = (env: Bindings) => defineTool({
  name: 'nectar.retention.month', title: 'Explain monthly MRR growth and retention', scope: retentionScope,
  readOnly: true, classes: ['sensitive'], clauses: ['RPT-001'],
  description: 'One elapsed business-local month, across retained contracts. Only complete coverage establishes zero. ' + definition,
  inputSchema: closed({ period: periodSchema }),
  outputSchema: { type: 'object', oneOf: [
    closed({ period: periodSchema, available: { const: false }, coverage: { enum: ['no_source', 'partial'] },
      reason: { enum: ['business_not_configured', 'no_contract_history', 'month_not_ended'] } }),
    closed({ period: periodSchema, timezone: { type: 'string' }, available: { const: true }, coverage: { const: 'complete' },
      currency: { const: 'USD' }, definition: { const: definition },
      ...totals, movementCustomers: closed(movementCounts) }),
  ] },
  async target({ period }, ctx) {
    await requireBillingRead(env, ctx, retentionScope)
    return { kind, id: (await evidence(env, ctx, period as string)).id }
  },
  classify: () => [{ class: 'sensitive', facts: { kind, measure: 1 } }],
  async run(args, ctx) {
    const capabilities = await requireBillingRead(env, ctx, retentionScope)
    const actor: Actor = { kind: 'agent', id: ctx.agent.id, name: ctx.agent.name, email: '', role: null, sessionId: null, capabilities }
    const period = args.period as string
    try {
      const basis = await evidence(env, ctx, period)
      // Execution checks the held summary. On resume the door runs the read
      // afresh under the original operation, so compare that target here too.
      if (!await one(env, `SELECT 1 FROM agent_door_audit WHERE id=? AND json_extract(row,'$.resource.id')=?`,
        ctx.operationId, basis.id)) throw changed()
      const result = await readMonth(env, actor, ctx.origin, period, basis)
      await confirmRead(env, ctx, period, basis)
      return { result }
    } catch (error) {
      if (error instanceof ToolRefusal) throw error
      // Native errors can carry a subscription ID and exclusion details.
      if (error instanceof NectarError && error.code.startsWith('normalized_')) {
        throw new ToolRefusal(error.code, 'The normalized report cannot cover this month. Check USD pricing and retained contract history in Nectar.')
      }
      throw new ToolRefusal('book_read_unavailable', 'Nectar could not verify monthly retention.')
    }
  },
})

function changed() {
  return new ToolRefusal('approval_evidence_changed', 'The billing evidence changed.', { next: 'Request a fresh decision without requestState.' })
}
