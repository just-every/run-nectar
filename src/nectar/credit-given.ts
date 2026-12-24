// What one person or agent gave one customer in the last 24 hours, in credits,
// goodwill and write-offs together. The owner's limits hold for this sum.
import type { Bindings } from '../auth.server'
import { actorLabel, type Actor } from './actor'
import { clockInstant } from './clock'
import { guard, one, type Row } from './core'
import { plainMoney } from './decimal'

const DAY = 24 * 60 * 60 * 1000

/** A credit two people decided: one prepared it and another issued it. */
const TWO_PEOPLE_SQL = `(EXISTS(SELECT 1 FROM nc_credit_requests q WHERE q.credit_id=n.id AND q.prepared_name<>n.issued_by)
  OR EXISTS(SELECT 1 FROM nc_usage_corrections c JOIN nc_members m ON m.id=COALESCE(c.authorized_by_id,c.prepared_by_id) WHERE c.id=n.correction_id AND m.email<>n.issued_by AND (c.authorized_by_id IS NOT NULL OR m.role IN ('owner','finance'))))`
/** An agent's credit is one it prepared and a person approved. */
const AGENT_SQL = `(EXISTS(SELECT 1 FROM nc_proposals p WHERE p.id=n.proposal_id AND p.created_by_kind='agent' AND p.created_by=g.agent)
  OR EXISTS(SELECT 1 FROM nc_usage_corrections c WHERE c.id=n.correction_id AND c.prepared_by_kind='agent' AND c.prepared_by=g.agent))`
/** The credit note of money already sent back gives nothing, and neither does a void, whose replacement asks for the same total. */
const notes = (whose: string) => `COALESCE((SELECT SUM(n.amount_cents) FROM nc_credit_notes n WHERE n.customer_id=g.customer AND n.currency=g.currency AND n.issued_at>g.since AND ${whose}
  AND n.invoice_refund_id IS NULL AND n.void_replacement_id IS NULL AND NOT EXISTS(SELECT 1 FROM nc_prepaid_refund_credits r WHERE r.credit_id=n.id) AND NOT ${TWO_PEOPLE_SQL}),0)`
const PERSON_SQL = `${notes('n.issued_by=g.label')}
  +COALESCE((SELECT SUM(b.amount_cents) FROM nc_balance_requests b WHERE b.kind='goodwill' AND b.status='executed' AND b.approval_mode='single-person' AND b.customer_id=g.customer AND b.currency=g.currency AND b.approved_at>g.since AND b.approved_by_id=g.id),0)
  +COALESCE((SELECT SUM(w.amount_cents) FROM nc_write_offs w WHERE w.status='executed' AND w.approval_mode='single-person' AND w.customer_id=g.customer AND w.currency=g.currency AND w.approved_at>g.since AND w.approved_by_id=g.id),0)`
/** The larger of the two sums: a limit holds for the person who approves and for the agent that prepared. */
const GIVEN_SQL = `(SELECT MAX(${PERSON_SQL},${notes(AGENT_SQL)}) FROM (SELECT ? AS customer,? AS currency,? AS since,? AS label,? AS id,? AS agent) g)`

const params = (env: Bindings, actor: Actor, customer: string, currency: string, agent: string) =>
  [customer, currency, clockInstant(env) - DAY, actorLabel(actor), actor.id, agent || (actor.kind === 'agent' ? actorLabel(actor) : '')]

/** `agent` is the label of the agent that prepared the piece, when one did. */
export async function givenLastDay(env: Bindings, actor: Actor, customer: string, currency: string, agent = '') {
  return (await one<{ cents: number }>(env, `SELECT ${GIVEN_SQL} AS cents`, ...params(env, actor, customer, currency, agent)))!.cents
}

/** The same sum inside the batch, so two pieces at one moment cannot both pass. */
export const givenGuard = (env: Bindings, code: string, actor: Actor, customer: string, currency: string, amountCents: number, limitCents: number, agent = '') =>
  guard(env, code, `${GIVEN_SQL}+?<=?`, ...params(env, actor, customer, currency, agent), amountCents, limitCents)

/** What a refusal says: the sum so far, this piece and the limit. */
export const givenDetail = (currency: string, givenCents: number, amountCents: number, limitCents: number | null) =>
  ({ lastHours: 24, currency, givenCents, amountCents, limitCents: currency === 'USD' ? limitCents : null })

const SUM = /^[A-Z]{3} \d{1,13}\.\d\d$/
/** A page takes the sum through its address, and shows nothing there that is not one. */
export const givenText = (detail: unknown) => typeof (detail as Row | undefined)?.givenCents === 'number' ? `${(detail as Row).currency} ${plainMoney((detail as Row).givenCents)}` : null
export const givenWords = (value: string | null | undefined) => value && SUM.test(value) ? ` Given to this customer in the last 24 hours, in credits, goodwill and write-offs together: ${value}.` : ''
