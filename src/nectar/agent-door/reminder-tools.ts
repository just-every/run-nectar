import type { Bindings } from '../../auth.server'
import { defineTool, ToolRefusal, type JsonSchema, type ToolContext } from '../../modules/agent-door/index.ts'
import { CADENCE_STAGES } from '../cadence-basis'
import { claimCadenceMail } from '../cadence-mail'
import { cadenceSourceSequence } from '../cadence-policy'
import { cadencePreview, overdueStages, reminderHolds, reminderInvoice } from '../cadence-preview'
import { planCadenceReservation } from '../cadence-reservations'
import { clockInstant } from '../clock'
import { fingerprint, NectarError, one } from '../core'
import { today } from '../dates'
import { billingSnapshot, checkBillingTarget, confirmBillingRead } from './billing-evidence'
import { checkReminderReplay, previewScope, reminderGuards, reminderIdentity, requireReminderAccess, sendScopes, signingBusiness } from './reminder-access'

const closed = (properties: Record<string, JsonSchema>) => ({
  type: 'object' as const, properties, required: Object.keys(properties), additionalProperties: false,
})
const digest = { type: 'string', pattern: '^[0-9a-f]{64}$', maxLength: 64 }
const selection = { invoice: { type: 'string', format: 'uuid' }, stage: { type: 'integer', enum: [...overdueStages] } }
const clauses = ['AR-001', 'AGENT-003']
const reviewPath = (invoice: string, stage: number) => `/app/cadences?invoice=${invoice}&stage=${stage}#reminder`
const outcomes = ['accepted', 'rejected', 'rate_limited', 'suppressed', 'failed', 'uncertain']
const held = (hold: string) => ({ result: { status: 'not_attempted', hold } })

function changed() {
  return new ToolRefusal('approval_evidence_changed', 'This reminder no longer matches the preview.',
    { next: 'Check delivery and request a fresh preview. Never retry an uncertain claim.' })
}

async function inspect(env: Bindings, args: Record<string, unknown>, ctx: ToolContext, send: boolean) {
  const state = await billingSnapshot(env)
  const sequence = await cadenceSourceSequence(env)
  await requireReminderAccess(env, ctx, send)
  const invoice = String(args.invoice), stage = Number(args.stage)
  const business = await signingBusiness(env)
  const current = await cadencePreview(env, invoice, stage)
  const identity = await reminderIdentity(env, { invoice, stage }, ctx, business)
  const confirmation = await fingerprint({ identity, revision: state.revision, reference: current?.reference ?? null })
  if (sequence !== await cadenceSourceSequence(env)) throw changed()
  return { current, invoice, stage, confirmation, sequence, state, business }
}

type Inspection = Awaited<ReturnType<typeof inspect>>

function disclose({ current, invoice, stage, confirmation }: Inspection) {
  if (!current) return { available: false, confirmation }
  const { basis, hold, escalate, reference } = current
  return { available: true, invoice, stage, confirmation, reference, review: reviewPath(invoice, stage),
    currency: 'USD', collectibleCents: basis.invoice.collectibleCents, dueDate: basis.invoice.due_date,
    asOf: basis.invoice.day, currentStage: basis.latest, policyRevision: basis.policy.revision,
    humanRequired: basis.policy.require_human, promisedThrough: basis.invoice.promise?.pay_date ?? null,
    hold, wouldEmailBillingAddress: !hold, wouldOpenOwnerTask: !hold && escalate, wouldSupersedeStages: current.supersede }
}

async function execute(env: Bindings, args: Record<string, unknown>, ctx: ToolContext) {
  const { current, confirmation, sequence, state, business } = await inspect(env, args, ctx, true)
  if (confirmation !== args.confirmation) throw changed()
  // The shared door strips extra arguments and audits their names. For an
  // external action reject even a stripped override on the original call.
  if (!await one(env, `SELECT 1 FROM agent_door_audit WHERE id=?
    AND json_array_length(row,'$.ignored_arguments')=0`, ctx.operationId)) {
    throw new ToolRefusal('invalid_arguments', 'Use only invoice, stage, confirmation and idempotency_key.')
  }
  if (!current) return held('unavailable')
  if (current.hold) return held(current.hold)
  const { basis } = current
  const plan = await planCadenceReservation(env, basis, sequence)
  if ('held' in plan || plan.status !== 'pending' || !plan.approvedBy) throw changed()
  await confirmBillingRead(env, ctx, previewScope, state)
  if (basis.invoice.day !== today(basis.invoice.business.timezone, clockInstant(env))) throw changed()
  const delegation = { operation: ctx.operationId, agent: ctx.agent.id, sponsor: ctx.person.id,
    approvers: ctx.approvers.map(person => person.id) }
  try {
    const result = await claimCadenceMail(env, basis, {
      ...plan, delegation, statements: [...reminderGuards(env, ctx, state, business), ...plan.statements],
    })
    if (!result) throw changed()
    return { result: { status: outcomes.includes(result.status) ? result.status : 'uncertain', hold: null } }
  } catch (error) {
    // Only a failed precondition *before* claim is safe to treat as a refusal.
    // Preserve the door claim on any unknown failure after crossing the edge.
    if (error instanceof NectarError && ['forbidden', 'cadence_already_reserved', 'cadence_owner_changed'].includes(error.code)) throw changed()
    throw error
  }
}

export function reminderTools(env: Bindings) {
  const prepared = new WeakMap<object, Inspection>()
  const request = (args: object) => {
    const value = prepared.get(args)
    if (!value) throw changed()
    return value
  }
  const preview = defineTool({
    name: 'nectar.reminder.preview', title: 'Check one overdue reminder', scope: previewScope, clauses,
    description: 'Use the invoice and current positive stage from nectar.reminder.due. Inspect native holds, amount and effects. Review exact sender, billing address and wording at the signed-in review path. No contact or approval.',
    readOnly: true, classes: ['sensitive'], inputSchema: closed(selection),
    outputSchema: { type: 'object', oneOf: [
      closed({ available: { const: false }, confirmation: digest }),
      closed({ available: { const: true }, ...selection, confirmation: digest, reference: digest, review: { type: 'string' },
        currency: { const: 'USD' }, collectibleCents: { type: 'integer', minimum: 0 },
        dueDate: { type: 'string', format: 'date' }, asOf: { type: 'string', format: 'date' },
        currentStage: { enum: [...CADENCE_STAGES, null] }, policyRevision: { type: 'integer' },
        humanRequired: { type: 'boolean' }, promisedThrough: { type: ['string', 'null'], format: 'date' },
        wouldSupersedeStages: { type: 'array', items: { type: 'integer', enum: [...CADENCE_STAGES] } },
        hold: { enum: [...reminderHolds, null] }, wouldEmailBillingAddress: { type: 'boolean' }, wouldOpenOwnerTask: { type: 'boolean' } }),
    ] },
    classify: () => [{ class: 'sensitive', facts: { kind: 'reminder_preview', measure: 1 } }],
    async target(args, ctx) {
      const value = await inspect(env, args, ctx, false)
      prepared.set(args, value)
      return { kind: 'reminder_preview', id: value.confirmation }
    },
    async run(args, ctx) {
      const value = request(args)
      await checkBillingTarget(env, ctx, value.confirmation)
      await confirmBillingRead(env, ctx, previewScope, value.state)
      return { result: disclose(value) }
    },
  })

  const send = defineTool({
    name: 'nectar.reminder.send', title: 'Send one overdue cadence reminder', scope: sendScopes[0], clauses,
    description: 'Requires send.reminder and read.reminder_preview together. Submit the exact preview confirmation and a unique idempotency_key. One native billing email only. Never override a hold. Resume with identical arguments. Accepted means provider submission only. Check nectar.reminder.delivery and nectar.reminder.recovery separately.',
    readOnly: false, classes: ['external', 'sensitive'], inputSchema: closed({ ...selection, confirmation: digest }),
    outputSchema: { type: 'object', oneOf: [
      closed({ status: { const: 'not_attempted' }, hold: { enum: [...reminderHolds] } }),
      closed({ status: { enum: outcomes }, hold: { const: null } }),
    ] },
    async target(args, ctx) {
      const value = await inspect(env, args, ctx, true)
      prepared.set(args, value)
      return { kind: 'reminder_send', id: await reminderIdentity(env, args, ctx, value.business) }
    },
    async classify(args, ctx, completed) {
      await requireReminderAccess(env, ctx, true)
      const business = await signingBusiness(env)
      const prior = await checkReminderReplay(env, ctx, await reminderIdentity(env, args, ctx, business))
      if (completed) {
        if (!prior || completed.some(item => item.class === 'external' && item.facts.counterparty === 'known')
          && !await reminderInvoice(env, String(args.invoice), Number(args.stage))) throw changed()
        return [...completed]
      }
      const { current, confirmation } = request(args)
      if (prior === 'pending' && confirmation !== args.confirmation) throw changed()
      return [
        { class: 'external', facts: { counterparty: current ? 'known' : 'new', measure: current && !current.hold ? 1 : 0 } },
        { class: 'sensitive', facts: { kind: 'reminder_send', measure: 1 } },
      ]
    },
    summary(args) {
      const { current, invoice, stage, confirmation } = request(args)
      if (args.confirmation !== confirmation) throw changed()
      if (!current) return { items: ['Invoice unavailable. No email.'] }
      const { basis, hold, escalate, reference } = current
      return { target: { id: invoice, name: `Overdue reminder, day +${stage}` },
        items: [hold ? `No email. Held (${hold}).` : 'Email the current billing address once.',
          `Requested amount in USD cents is ${basis.invoice.collectibleCents}. Cadence revision ${basis.policy.revision}.`,
          ...(current.supersede.length ? [`Mark missed stages as skipped (${current.supersede.join(', ')}).`] : []),
          ...(!hold && escalate ? ['Open the owner escalation task.'] : []),
          'Check the exact message and match the reference before approving.', reviewPath(invoice, stage), reference] }
    },
    run: (args, ctx) => execute(env, args, ctx),
  })
  return [preview, send]
}
