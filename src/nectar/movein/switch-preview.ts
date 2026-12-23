// "What would have happened last month if we had already switched?" The old
// biller's own records, run through this tool's calendar, prices and tax, in the
// shared rer-switch-preview/1 answer. Reading it writes, bills and mails nothing.
import type { Bindings } from '../../auth.server'
import { requireRead, type Actor } from '../actor'
import { requireBusiness, type Business } from '../business'
import { clockInstant } from '../clock'
import { all, insist, one, parseJson, type Row } from '../core'
import { addMonths, daysBetween, formatDate, isDate, today, zonedStart } from '../dates'
import { money } from '../decimal'
import { examplesOf, failures, headlineOf, iso, mails, many, measuresOf, total, type Example, type Findings, type Measure } from './switch-findings'
import { replay, type SwitchCase } from './switch-replay'
import { moveRecords, type MoveRecords } from './switch-records'

export const SWITCH_SCHEMA = 'rer-switch-preview/1'
export const SWITCH_PAGE = '/app/import/switch'
export interface SwitchPreview {
  schema: typeof SWITCH_SCHEMA; basis: 'replay'; period: { from: string; to: string }; ran_at: string; cases: number; headline: string
  measures: Measure[]; examples: Example[]; not_compared: string[]; url: string
}

/** Local days, `to` exclusive. Without them: the last calendar month the files cover in full. */
function range(asked: { from?: string; to?: string }, records: MoveRecords, day: string) {
  if (asked.from === undefined && asked.to === undefined) {
    const end = `${(records.takenFirst && records.takenFirst < day ? records.takenFirst : day).slice(0, 7)}-01`
    return { from: addMonths(end, -1), to: end }
  }
  insist(isDate(asked.from) && isDate(asked.to) && asked.from < asked.to && daysBetween(asked.from, asked.to) <= 366, 'invalid_period')
  return { from: asked.from, to: asked.to }
}

/** What the invoices of the period hold beyond the moved subscriptions. */
async function outside(env: Bindings, from: string, to: string) {
  const rows = await all(env, `SELECT i.total_cents, i.source_json FROM nc_incumbent_invoices i JOIN nc_customers c ON c.id = i.customer_id
    WHERE i.provider = 'stripe' AND i.document_kind = 'invoice' AND i.status <> 'void' AND i.subscription_id IS NULL AND i.total_cents <> 0 AND c.erased_at IS NULL AND i.issue_date >= ? AND i.issue_date < ?`, from, to)
  const staying = rows.filter(row => { const source = parseJson<Row>(row.source_json, {}); return source.subscription || source.parent?.subscription_details?.subscription }).length
  return { count: rows.length, cents: total(rows.map(row => row.total_cents)), staying, byHand: rows.length - staying }
}

/** The answer an agent passes on, and the same cases for the owner's page. */
export async function switchPreview(env: Bindings, actor: Actor, origin: string, asked: { from?: string; to?: string } = {}): Promise<{ answer: SwitchPreview; cases: SwitchCase[]; business: Business; days: { from: string; to: string } }> {
  for (const family of ['customers', 'subscriptions', 'invoices', 'payments'] as const) requireRead(actor, family)
  const business = await requireBusiness(env), zone = business.timezone, records = await moveRecords(env, zone), days = range(asked, records, today(zone, clockInstant(env)))
  const { from, to } = days, shape = { schema: SWITCH_SCHEMA, basis: 'replay', period: { from: iso(zonedStart(from, zone)), to: iso(zonedStart(to, zone)) }, ran_at: iso(clockInstant(env)) } as const
  if (!records.takenOn) return { business, cases: [], days, answer: { ...shape, cases: 0, headline: 'Nothing can be said yet: no Stripe records have been brought into Nectar, so there is no past month to compare.', measures: [], examples: [],
    not_compared: ['Everything: what Stripe billed, and what Nectar would have, is unknown until the company’s Stripe records are applied on the Move in page. Applying them bills nobody and changes nothing in Stripe.'], url: `${origin}/app/import` } }
  const { cases, uncovered, afterFiles } = await replay(env, business, from, to, records)
  const [failed, mail, rest, first, returned] = await Promise.all([failures(env, from, to), mails(env, cases), outside(env, from, to), one(env, "SELECT MIN(issue_date) AS day FROM nc_incumbent_invoices WHERE provider = 'stripe' AND document_kind = 'invoice'"),
    all(env, `SELECT kind, COUNT(*) AS n FROM (SELECT kind FROM nc_incumbent_history WHERE provider = 'stripe' AND kind = 'refund' AND occurred_on >= ?1 AND occurred_on < ?2
      UNION ALL SELECT document_kind FROM nc_incumbent_invoices WHERE provider = 'stripe' AND document_kind = 'credit-note' AND issue_date >= ?1 AND issue_date < ?2) GROUP BY kind`, from, to)])
  const refused = records.refusedInvoices.filter(day => day >= from && day < to).length, count = (kind: string) => returned.find(row => row.kind === kind)?.n ?? 0
  const silent = from >= records.takenOn || !first?.day || to <= first.day || uncovered > 0 || afterFiles > 0
  const findings: Findings = { business, period: days, cases, records, failed, mail, silent }
  const gaps = [uncovered && `${many(uncovered, 'bill')} due before the first invoice the files hold for that subscription`, afterFiles && `${many(afterFiles, 'bill')} due on or after the day the files were taken`].filter(Boolean)
  const others = [rest.staying && `${rest.staying} of a subscription that stays in Stripe`, rest.byHand && `${rest.byHand} made by hand`].filter(Boolean)
  const not_compared = [
    `The files were taken ${records.takenFirst! < records.takenOn ? `in parts from ${formatDate(records.takenFirst!)} to` : 'on'} ${formatDate(records.takenOn)}. The replay uses each plan, quantity and discount as it stood ${records.takenFirst! < records.takenOn ? 'on the day of its own part' : 'that day'}, so a change made after a bill shows as a difference in it${to > records.takenOn ? ', and nothing after that day is known' : ''}.`,
    ...(rest.count || refused ? [`${[rest.count && `${many(rest.count, 'other Stripe invoice')} of this period, ${money(rest.cents, business.currency)} in all, ${rest.count === 1 ? 'is' : 'are'} in no figure above: ${others.join(' and ')}`, refused && `${many(refused, 'invoice')} could not be brought in at all, because of ${refused === 1 ? 'its' : 'their'} currency, tax or form`].filter(Boolean).join('; ')}.`] : []),
    ...(gaps.length ? [`Not looked at: ${gaps.join(', and ')}.`] : []),
    ...(cases.some(row => row.kind === 'no_figure') ? [`Usage and open questions: where Nectar holds no usage, tax policy or answer for a bill it gives no amount, so its totals leave out what Stripe billed there, ${money(total(cases.filter(row => row.kind === 'no_figure').map(row => row.stripe?.totalCents ?? 0)), business.currency)}.`] : []),
    `Money given back is in no total: the files hold ${many(count('refund'), 'refund')} and ${many(count('credit-note'), 'credit note')} dated in this period. Credit on a customer’s Stripe balance does not move either.`,
    `The files do not show which mails Stripe sent or who would have paid Nectar’s bills${failed.known ? '' : ', and they hold no payments, so failed ones may be missing'}. The replay takes each bill as approved here on its day; unless automatic issue is on, a person does that.`,
  ]
  return { business, cases, days, answer: { ...shape, cases: cases.length, headline: headlineOf(findings), measures: measuresOf(findings), examples: examplesOf(findings, origin), not_compared, url: `${origin}${SWITCH_PAGE}?from=${from}&to=${to}` } }
}
