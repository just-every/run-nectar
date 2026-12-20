import type { Bindings } from '../../auth.server'
import { ToolRefusal, type ToolContext } from '../../modules/agent-door/index.ts'
import { requireBusiness } from '../business'
import { BALANCE_SQL } from '../balance-sql'
import { latestCadenceStage } from '../cadence-basis'
import { collectionHold } from '../cadence-holds'
import { cadenceSourceSequence } from '../cadence-policy'
import { clockInstant } from '../clock'
import { all, fingerprint, insist, NectarError, one } from '../core'
import { daysBetween, today } from '../dates'
import { collectionPlanFacts } from '../proposals'

export type DuePage = { limit?: number; cursor?: string }
export const MAX_PAGE = 10
// Charge the full page capacity to sensitive policy, even on a short page or
// before approval. A later execution can have more records than the first.
export const pageSize = ({ limit = 5 }: DuePage) => limit

type Invoice = {
  customer: string; invoice: string; dueDate: string; balanceCents: number; recordedStage: number | null
}

const overdue = `FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id
  WHERE i.status='issued' AND i.due_date<? AND c.status='active' AND c.erased_at IS NULL
  AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (i.id,c.id))
  AND ${BALANCE_SQL}>0`
const usd = `i.currency='USD' AND c.currency='USD'`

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
    if (!held.paused) throw error
    return { next: 'hold', hold: 'promise', promisedThrough: held.promisedThrough }
  }
}

function restart() {
  return new ToolRefusal('cursor_stale', 'This page no longer matches the overdue queue or request.',
    { next: 'Discard prior pages and start again without a cursor.' })
}

export async function dueReminders(env: Bindings, args: DuePage, ctx: ToolContext) {
  const sequence = await cadenceSourceSequence(env)
  const { timezone } = await requireBusiness(env)
  const asOf = today(timezone, clockInstant(env)), limit = pageSize(args)
  // A cursor checks continuity, never authority. Bind the last key to this
  // reader and the same audited source revision without exposing the journal.
  const cursorFor = async (invoice: string) => 'v1.' + invoice + '.' + await fingerprint({
    kind: 'reminder_due', installation: env.RER_OWNER_CLAIM_INSTALLATION_ID, sponsor: ctx.person.id,
    agent: ctx.agent.id, consent: ctx.consent, asOf, sequence, limit, invoice,
  })
  let after: [string, string] = ['', '']
  if (args.cursor) {
    const invoice = args.cursor.split('.')[1]
    if (args.cursor !== await cursorFor(invoice)) throw restart()
    const anchor = await one(env, `SELECT i.due_date ${overdue} AND ${usd} AND i.id=?`, asOf, invoice)
    if (!anchor) throw restart()
    after = [anchor.due_date, invoice]
  }

  // Limit candidates in D1 before evaluating the native plan. The stage is
  // just a lookup key. Only reminder.delivery discloses outcomes and tasks.
  const rows = await all<Invoice>(env, `SELECT c.id AS customer,i.id AS invoice,i.due_date AS dueDate,
    ${BALANCE_SQL} AS balanceCents,(SELECT MAX(d.stage) FROM nc_cadence_deliveries d
      WHERE d.invoice_id=i.id AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=d.id)) AS recordedStage
    ${overdue} AND ${usd} AND (i.due_date,i.id)>(?,?) ORDER BY i.due_date,i.id LIMIT ?`,
    asOf, ...after, limit + 1)
  const reasons = []
  if (rows.length > limit) reasons.push('more_pages')
  if (await one(env, `SELECT 1 ${overdue} AND NOT (${usd}) LIMIT 1`, asOf)) reasons.push('unsupported_currency')
  const invoices = await Promise.all(rows.slice(0, limit).map(async row => {
    insist(Number.isSafeInteger(row.balanceCents), 'invalid_balance')
    return { ...row, daysOverdue: daysBetween(row.dueDate, asOf), stage: latestCadenceStage(row.dueDate, asOf),
      ...await action(env, row) }
  }))
  const nextCursor = rows.length > limit ? await cursorFor(rows[limit - 1].invoice) : null
  if (sequence !== await cadenceSourceSequence(env) || asOf !== today(timezone, clockInstant(env))) throw restart()
  return { available: true, asOf, currency: 'USD', coverage: reasons.length ? 'partial' : 'complete', reasons, nextCursor, invoices }
}
