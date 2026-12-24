import type { Bindings } from '../../auth.server'
import { ToolRefusal, type ToolContext, type ToolDefinition } from '../../modules/agent-door/index.ts'
import { BALANCE_SQL } from '../balance-sql'
import { latestCadenceStage } from '../cadence-basis'
import { collectionHold } from '../cadence-holds'
import { cadenceSourceSequence } from '../cadence-policy'
import { clockInstant } from '../clock'
import { MAX_OBSERVATION_AGE } from '../collection-diagnosis'
import { all, fingerprint, insist, NectarError, one } from '../core'
import { daysBetween, today } from '../dates'
import { collectionPlanFacts } from '../proposals'
import { requireBillingRead } from './billing-access'
import { noFigure } from './no-figure'

const scope = 'read.reminder_due'
type DuePage = { limit?: number; cursor?: string }
export const MAX_PAGE = 10
export const pageSize = ({ limit = 5 }: DuePage) => limit

type Invoice = {
  customer: string; invoice: string; dueDate: string; currency: string; balanceCents: number; recordedStage: number | null
}

const overdue = `FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id
  WHERE i.status='issued' AND i.due_date<? AND c.status='active' AND c.erased_at IS NULL
  AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (i.id,c.id))
  AND ${BALANCE_SQL}>0`

async function action(env: Bindings, row: Invoice) {
  try {
    const { basis, diagnoses } = await collectionPlanFacts(env, row.customer, { invoice: row.invoice, purpose: 'discovery' })
    insist(basis.overdue[0].invoiceBalanceCents === row.balanceCents, 'cadence_source_changed')
    const next = diagnoses[0].reason === 'payment_evidence_stale' ? 'review_stale_evidence'
      : row.recordedStage !== null ? 'check_delivery' : 'review_plan'
    return { next, hold: null, promisedThrough: null }
  } catch (error) {
    if (!(error instanceof NectarError)) throw error
    if (error.code === 'collection_account_disputed') return { next: 'hold', hold: 'account_disputed', promisedThrough: null }
    if (error.code === 'invalid_recipient') return { next: 'hold', hold: 'plan_unavailable', promisedThrough: null }
    if (error.code !== 'nothing_overdue') throw error
    const held = await collectionHold(env, row.invoice)
    if (held.hold === 'money_held') return { next: 'hold', hold: 'money_held', promisedThrough: null }
    if (!held.paused) throw error
    return { next: 'hold', hold: 'promise', promisedThrough: held.promisedThrough }
  }
}

function restart() {
  return new ToolRefusal('cursor_stale', 'This page no longer matches the overdue queue or request.',
    { next: 'Discard prior pages and start again without a cursor.' })
}

function changedApproval() {
  return new ToolRefusal('approval_evidence_changed', 'The approved overdue page changed.',
    { next: 'Discard prior pages and request a new decision without a cursor or requestState.' })
}

// Resolve only the ordered row positions and the first expiry of current
// payment evidence. No account, invoice, balance or plan payload goes into
// policy facts or the approval. Native writes advance the cadence journal.
async function pageIndex(env: Bindings, args: DuePage, ctx: ToolContext) {
  const sequence = await cadenceSourceSequence(env)
  const settings = await one(env, `SELECT json_extract(envelope,'$.seq') AS policySequence,
    (SELECT timezone FROM nc_business WHERE singleton=1) AS timezone FROM agent_door_state WHERE id=1`)
  if (!settings) throw new ToolRefusal('policy_unavailable', 'The company policy is unavailable.')
  const { timezone, policySequence } = settings
  const instant = clockInstant(env), limit = pageSize(args)
  const asOf = timezone ? today(timezone, instant) : null
  const source = { kind: 'reminder_due', installation: env.RER_OWNER_CLAIM_INSTALLATION_ID,
    sponsor: ctx.person.id, agent: ctx.agent.id, consent: ctx.consent, asOf, sequence, limit }
  const cursorFor = async (invoice: string) => 'v1.' + invoice + '.' + await fingerprint({ ...source, invoice })
  const after = args.cursor?.split('.')[1] ?? ''
  if (args.cursor) {
    if (!asOf || args.cursor !== await cursorFor(after)
      || !await one(env, `SELECT 1 ${overdue} AND i.id=?`, asOf, after)) {
      throw ctx.approvers.length ? changedApproval() : restart()
    }
  }
  const positions = !asOf ? [] : await all<{ position: number; expires: number | null }>(env, `
    SELECT i.rowid AS position,(SELECT MIN(reconciled_at)+? FROM nc_native_collections
      WHERE invoice_id=i.id AND status='declined' AND reconciled_at BETWEEN ? AND ?) AS expires
    ${overdue} AND (i.due_date,i.id)>(COALESCE((SELECT due_date FROM nc_invoices WHERE id=?),''),?)
    ORDER BY i.due_date,i.id LIMIT ?`,
    MAX_OBSERVATION_AGE, instant - MAX_OBSERVATION_AGE, instant, asOf, after, after, limit + 1)
  const page = positions.slice(0, limit), more = positions.length > limit
  const id = await fingerprint({ source, client: ctx.clientId, after, page, more })
  const check = async () => {
    const current = await cadenceSourceSequence(env), now = clockInstant(env)
    if (sequence !== current || timezone && asOf !== today(timezone, now)
      || page.some(({ expires }) => expires !== null && now > expires)) throw restart()
  }
  return { id, asOf, positions: page.map(row => row.position), more, cursorFor, check, policySequence }
}

type PageIndex = Awaited<ReturnType<typeof pageIndex>>

async function disclose(env: Bindings, index: PageIndex) {
  const { asOf, positions, more, cursorFor } = index
  if (!asOf) return noFigure('business_not_configured')
  // Never fill a vacated position from a new query. The lookahead is only
  // for cursor continuity and never enters the charged or disclosed set.
  const rows = await all<Invoice>(env, `SELECT c.id AS customer,i.id AS invoice,i.due_date AS dueDate,i.currency,
    ${BALANCE_SQL} AS balanceCents,(SELECT MAX(d.stage) FROM nc_cadence_deliveries d
      WHERE d.invoice_id=i.id AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=d.id)) AS recordedStage
    ${overdue} AND i.rowid IN (SELECT value FROM json_each(?)) ORDER BY i.due_date,i.id`,
    asOf, JSON.stringify(positions))
  if (rows.length !== positions.length) throw restart()
  const reasons = []
  if (more) reasons.push('more_pages')
  const invoices = await Promise.all(rows.map(async row => {
    insist(Number.isSafeInteger(row.balanceCents), 'invalid_balance')
    return { ...row, daysOverdue: daysBetween(row.dueDate, asOf), stage: latestCadenceStage(row.dueDate, asOf),
      ...await action(env, row) }
  }))
  const nextCursor = more ? await cursorFor(rows[rows.length - 1].invoice) : null
  // One heading currency only when the whole page shares it; balances in several currencies are never added. A page
  // without rows names none: the company's own could be read as the currency of a bill that is open but not overdue.
  const currencies = new Set(rows.map(row => row.currency))
  const currency = currencies.size === 1 ? rows[0].currency : null
  return { available: true, asOf, currency, coverage: reasons.length ? 'partial' : 'complete', reasons, nextCursor, invoices }
}

function unavailable(error: unknown): never {
  if (error instanceof ToolRefusal) throw error
  throw new ToolRefusal('book_read_unavailable', 'Nectar could not verify this billing result.',
    { next: 'Check the source records in Nectar before quoting any figure.' })
}

// A policy replacement (including consent withdrawal), local pause or
// sponsor change during native evaluation needs a new door decision.
async function confirmAccess(env: Bindings, ctx: ToolContext, index: PageIndex) {
  await requireBillingRead(env, ctx, scope)
  const active = await one(env, `SELECT 1 FROM agent_door_state s JOIN agent_door_agents a ON a.id=?
    WHERE s.id=1 AND a.sponsor=? AND a.revoked=0 AND s.local_paused=0
    AND json_extract(s.envelope,'$.seq')=? AND json_extract(s.envelope,'$.exp')*1000>?
    AND json_extract(s.envelope,'$.paused')=0
    AND NOT EXISTS(SELECT 1 FROM json_each(s.envelope,'$.revoked.consents') WHERE value=?)
    AND NOT EXISTS(SELECT 1 FROM json_each(s.envelope,'$.revoked.agents') WHERE value=a.id)`,
    ctx.agent.id, ctx.person.id, index.policySequence, ctx.now(), ctx.consent ?? null)
  if (!active) throw new ToolRefusal('forbidden', 'The authority for this billing read changed.')
  await index.check()
}

export function reminderDue(env: Bindings): Pick<ToolDefinition, 'scope' | 'readOnly' | 'classes' | 'target' | 'classify' | 'run'> {
  // The door resolves the target before classification. Keep only this
  // call's index. Approval and replay each resolve their own current index.
  const prepared = new WeakMap<object, PageIndex>()
  async function current(args: DuePage, ctx: ToolContext) {
    await requireBillingRead(env, ctx, scope)
    const index = prepared.get(args)
    if (!index) throw restart()
    await index.check()
    return index
  }
  return {
    scope, readOnly: true, classes: ['sensitive'],
    async target(args, ctx) {
      await requireBillingRead(env, ctx, scope)
      const index = await pageIndex(env, args, ctx).catch(unavailable)
      prepared.set(args, index)
      return { kind: 'reminder_due', id: index.id }
    },
    async classify(args, ctx) {
      const index = await current(args, ctx)
      return [{ class: 'sensitive', facts: { kind: 'reminder_due', measure: index.positions.length } }]
    },
    async run(args, ctx) {
      try {
        const index = await current(args, ctx)
        prepared.delete(args)
        // The door compares the target on approval execution. A completed
        // read can also be resumed later, under the original operation ID.
        if (ctx.approvers.length && !await one(env, `SELECT 1 FROM agent_door_audit WHERE id=?
          AND json_extract(row,'$.resource.id')=?`, ctx.operationId, index.id)) throw changedApproval()
        const result = await disclose(env, index)
        await confirmAccess(env, ctx, index)
        return { result }
      } catch (error) {
        unavailable(error)
      }
    },
  }
}
