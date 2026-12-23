// The move from the previous biller to Nectar, whichever biller that was: when each moved-in subscription
// can start here, proof that Nectar would have billed what the previous biller last billed, and one owner
// decision for every subscription that is ready. handover.ts then looks again that nobody is billed by both
// or by neither.
import type { Bindings } from '../../auth.server'
import { actorLabel, requireMember, requireOwner, type Actor } from '../actor'
import { billingPeriodContaining, dueBillingWindows, MONTHLY_ARREARS, type BillingTerms } from '../billing-calendar'
import { composeBillingWindows } from '../billing-composition'
import { subscriptionCalendar } from '../billing-plan'
import { draftFor } from '../billruns'
import { requireBusiness, taxReady, type Business } from '../business'
import { clockInstant } from '../clock'
import { all, commit, fingerprint, guard, insist, NectarError, newId, now, one, readsTogether, stmt, type Row } from '../core'
import { addDays, isDate, localDate, periodContaining, today } from '../dates'
import { money as moneyText } from '../decimal'
import type { Input } from '../input'
import { requireFreshFactor } from '../mfa'
import { howCustomersPay } from './first-payment'
import { openAtPreviousBiller } from './open-elsewhere'
import { customerSourceSql, importedBySource, isMoveSource, MOVE_DESTINATION, MOVE_SOURCES, moveSourceName, sourceOfRecord, theirReference, type MoveSource } from './sources'

const BLOCKS_ISSUE = new Set(['tax_undeclared', 'exemption_certificate', 'negative_total', 'po_required'])

function termsOf(sub: Row): BillingTerms {
  return sub.interval_unit ? { unit: sub.interval_unit, count: sub.interval_count, timing: sub.billing_timing } : MONTHLY_ARREARS
}
const anchorOf = (sub: Row) => sub.billing_anchor_date ?? periodContaining(sub.anchor_day, sub.start_date).start

/** Not billed by anyone yet: the first bill is due when the trial ends. */
const onTrial = (sub: Row, day: string) => !!sub.trial_end && sub.trial_end > day

/** The previous biller renews at an instant and Nectar on a date, so a renewal near midnight can fall a day apart across a clock change. */
function firstStart(sub: Row, day: string) {
  const terms = termsOf(sub), floor = terms.unit === 'day' ? day : addDays(day, -1)
  const period = billingPeriodContaining(anchorOf(sub), terms, floor)
  return period.start === floor ? floor : period.end
}

const IN_SHADOW = "s.billing_mode = 'shadow'"
/** Started here after a move, with no bill issued here yet. */
const FIRST_BILL_AHEAD = `s.billing_mode = 'live' AND s.origin = 'import' AND s.cutover_start IS NOT NULL AND (s.end_date IS NULL OR s.end_date > s.cutover_start)
  AND NOT EXISTS(SELECT 1 FROM nc_invoices i WHERE i.subscription_id = s.id AND i.issued_at IS NOT NULL)`

/** Who billed the subscriptions that moved in. Those still waiting to start here come first. */
export async function movedFrom(env: Bindings): Promise<{ source: MoveSource; waits: boolean }[]> {
  const moved = new Map<MoveSource, boolean>()
  // Several moves can come from one biller, so the source is counted, not the move.
  for (const row of await all(env, "SELECT created_by, MAX(billing_mode = 'shadow') AS waits FROM nc_subscriptions WHERE origin = 'import' GROUP BY created_by ORDER BY 1 DESC")) {
    const source = sourceOfRecord(row.created_by)
    moved.set(source, !!row.waits || !!moved.get(source))
  }
  return [...moved].map(([source, waits]) => ({ source, waits })).sort((a, b) => Number(b.waits) - Number(a.waits))
}

/** The biller asked for, or the only one whose subscriptions wait here, or else the only one a move came from. */
export async function previousBiller(env: Bindings, asked?: string | null): Promise<MoveSource> {
  if (asked) { insist(isMoveSource(asked), 'unknown_import_source'); return asked }
  const moved = await movedFrom(env), waiting = moved.filter(row => row.waits), sources = (waiting.length ? waiting : moved).map(row => row.source)
  insist(sources.length < 2, 'move_source_required', 400, { sources })
  return sources[0] ?? 'stripe'
}

/** Invoices land last, so a half-landed move would call almost every subscription unproven. */
export const LANDING = ['applying', 'undoing', 'rolling_back']
const unfinished = `FROM ik_jobs WHERE destination = ? AND namespace = ? AND mapping_version = ? AND state IN (${LANDING.map(() => '?')})`
const moveParams = (source: MoveSource) => [MOVE_DESTINATION, source, MOVE_SOURCES[source], ...LANDING]
// An undo can start after the readiness check, before the adoption commits.
const landedGuard = (env: Bindings, source: MoveSource) => guard(env, 'move_unfinished', `NOT EXISTS(SELECT 1 ${unfinished})`, ...moveParams(source))
async function requireLanded(env: Bindings, source: MoveSource) {
  const landing = await one<{ id: string; state: string }>(env, `SELECT id, state ${unfinished} LIMIT 1`, ...moveParams(source))
  if (!landing) return
  // A reversal may need a person's decision. Only a forward apply can run to completion.
  const { id: job, state } = landing
  const next = state === 'applying' ? { action: 'import.job', body: { job, action: 'resume' }, until: 'state is completed' } : undefined
  throw new NectarError('move_unfinished', 409, { job, state, next })
}

/** The last period billed is read from the prices a subscription still has; an old add-on's longer term does not move its renewal. */
async function movedRows(env: Bindings, which: typeof IN_SHADOW | typeof FIRST_BILL_AHEAD, includeErased = false) {
  const day = today((await requireBusiness(env)).timezone, clockInstant(env))
  const subs = await all(env, `SELECT s.*, c.name AS customer_name, c.billing_email, c.currency,
      billed.last_start, billed.last_end, b.interval_unit, b.interval_count, b.billing_timing,
      EXISTS(SELECT 1 FROM nc_invoices i WHERE i.subscription_id = s.id AND i.status = 'shadow' AND json_extract(i.comparison_json, '$.incumbent.reconciled') = 1) AS agreed,
      EXISTS(SELECT 1 FROM nc_invoices i WHERE i.subscription_id = s.id AND i.status = 'shadow') AS compared
    FROM nc_subscriptions s JOIN nc_customers c ON c.id = s.customer_id
    LEFT JOIN (SELECT subscription_id, COALESCE(MAX(CASE WHEN held THEN starts END), MAX(starts)) AS last_start, COALESCE(MAX(CASE WHEN held THEN ends END), MAX(ends)) AS last_end
      FROM (SELECT i.subscription_id, json_extract(l.value, '$.period_start') AS starts, json_extract(l.value, '$.period_end') AS ends,
        EXISTS(SELECT 1 FROM nc_items n JOIN nc_prices p ON p.id = n.price_id WHERE n.subscription_id = i.subscription_id AND p.provider_ref = json_extract(l.value, '$.price_ref')) AS held
        FROM nc_incumbent_invoices i, json_each(i.lines_json) l WHERE i.document_kind = 'invoice' AND i.subscription_id IS NOT NULL)
      GROUP BY subscription_id) billed ON billed.subscription_id = s.id
    LEFT JOIN nc_price_intervals b ON b.price_id = (SELECT i.price_id FROM nc_items i LEFT JOIN nc_price_intervals p ON p.price_id = i.price_id WHERE i.subscription_id = s.id ORDER BY p.price_id IS NULL, i.id LIMIT 1)
    WHERE ${which}${includeErased ? '' : ' AND c.erased_at IS NULL'} ORDER BY c.name, s.id`)
  return subs.map((sub): Row => {
    const source = sourceOfRecord(sub.created_by)
    if (which === FIRST_BILL_AHEAD) return { ...sub, day, source, earliest: sub.cutover_start }
    // Without a captured invoice, whatever period the previous biller is in today is theirs.
    const earliest = firstStart(sub, sub.last_end ?? (onTrial(sub, day) ? sub.trial_end : addDays(day, 2)))
    return { ...sub, day, source, reconciled: !!sub.agreed, earliest: sub.end_date && sub.end_date <= addDays(earliest, 1) ? null : earliest }
  })
}

/** Moved-in subscriptions still in shadow, with the last billed period and first available cutover. */
export async function shadowSubscriptions(env: Bindings, actor: Actor, purpose: 'history' | 'cutover' = 'history') {
  requireMember(actor, 'read')
  // Preserve the anonymous inventory for reconciliation. It cannot be adopted or rated.
  return (await movedRows(env, IN_SHADOW, purpose === 'history')).map((sub): Row => ({
    id: sub.id, anchor_day: sub.anchor_day, start_date: sub.start_date, provider_ref: sub.provider_ref, customer_name: sub.customer_name, source: sub.source,
    lastBilledPeriodStart: sub.last_start, earliestCutover: sub.earliest, endDate: sub.end_date, reconciled: sub.reconciled, compared: !!sub.compared,
    // The previous biller bills this renewal itself, so the first one here is the renewal after it.
    afterTheirBill: sub.earliest && sub.earliest <= sub.day ? firstStart(sub, addDays(sub.earliest, 2)) : null,
  }))
}

/** What Nectar would have billed for the last period billed before the move, beside that invoice (while `compare`), and what Nectar bills first. */
async function evidenceFor(env: Bindings, business: Business, sub: Row, compare = true) {
  const calendar = await subscriptionCalendar(env, sub)
  const due = (from: string, to: string) => composeBillingWindows(dueBillingWindows(calendar.basis, from, to))
  // The period before the start here is the one to prove; a later bill inside it, for added seats, starts part-way.
  const started = compare && sub.last_start ? billingPeriodContaining(anchorOf(sub), termsOf(sub), addDays(sub.earliest, -1)).start : null
  const last = !started ? null : calendar.enabled ? due(addDays(started, -1), addDays(started, 2))[0] : { period: periodContaining(sub.anchor_day, sub.last_start) }
  const first = calendar.enabled ? due(sub.earliest, addDays(sub.earliest, 1))[0] : { period: periodContaining(sub.anchor_day, sub.earliest) }
  const window = (value: any) => calendar.enabled ? value : undefined
  const [compared, next] = await Promise.all([
    last ? draftFor(env, business, sub, last.period, window(last)) : null,
    first ? draftFor(env, business, sub, first.period, window(first)) : null,
  ])
  return { theirs: compared?.comparison.incumbent as Row | undefined, compared, next, due: calendar.enabled ? sub.earliest : first?.period.end }
}
type Evidence = Awaited<ReturnType<typeof evidenceFor>>

/** Why a subscription cannot start here by the plan. An empty list means Nectar's bill equals the previous biller's. */
function verdict(business: Business, sub: Row, { theirs, compared, next }: Evidence) {
  const held: string[] = [], biller = moveSourceName(sub.source), money = (value: number) => moneyText(value, sub.currency)
  const alone = 'the owner starts it on its own with subscription.adopt, cutover_start and acknowledge_unreconciled'
  // Chargebee customers arrive in their own currency; the other moves take only the company's.
  if (sub.source !== 'chargebee' && sub.currency !== business.currency) held.push(`It is billed in ${sub.currency} and the company’s currency is ${business.currency}. Undo that import, set the company’s currency to the one ${biller} bills in, and import again.`)
  // On the renewal day itself the previous biller may have billed already: Stripe holds a new bill as a draft first.
  if (sub.earliest <= sub.day) held.push(`${biller} ${sub.earliest < sub.day ? 'has billed' : 'bills it'} again since this capture, which ends at ${sub.last_end}. If nothing from this import has started here, undo it, capture and import again. Otherwise the owner starts it on its own with subscription.adopt, with cutover_start set to its next renewal that ${biller} has not billed, and acknowledge_unreconciled once they have compared the prices.`)
  const nectarTax = compared?.rating.taxCents ?? 0, theirTax = theirs?.incumbentTaxCents, before = theirs?.incumbentSubtotalCents, here = theirs?.nectarSubtotalCents
  if (!sub.last_start && onTrial(sub, sub.day)) { /* A trial may have no bill at all: there is no amount to compare. */ }
  else if (!sub.last_start) held.push(sub.start_date > sub.day ? `It starts on ${sub.start_date} and ${biller} has not billed it yet, so there is no bill to compare. Compare the first bill with what was agreed; then ${alone}.`
    : `No ${biller} invoice was captured for it, so its price cannot be proved.`)
  else if (sub.trial_end && sub.trial_end > sub.last_start) { /* A trial has billed nothing yet: there is no amount to compare. */ }
  else if (!theirs?.found) held.push(theirs?.overlapping?.length > 1 ? `${biller} billed its last period in ${theirs!.overlapping.length} invoices (${theirs!.overlapping.join(', ')}), as when seats are added during a period, so no single one can be compared. Compare the first bill with the subscription in ${biller}; then ${alone}.`
    : `No captured ${biller} invoice covers its last period.`)
  else if (sub.source === 'paddle' && theirTax && here === before + theirTax) held.push(`At Paddle the customer pays ${money(here)} with ${money(theirTax)} of tax inside it. Here that tax would be yours to pay and tax cannot be inside a price: leave it at Paddle, or agree a price without tax first.`)
  else if (before !== here) held.push(`Before tax ${biller} billed ${money(before)} and Nectar makes it ${money(here)}${differing(theirs)}. Look for a price, seat or discount change that the capture does not show. Once the first bill agrees with what was agreed, ${alone}.`)
  // Paddle charged its own tax as the seller, so a different tax here is the change itself and is said on the row.
  else if (sub.source !== 'paddle' && theirTax !== undefined && theirTax !== nectarTax) held.push(`${biller} charged ${money(theirTax)} tax and Nectar would charge ${money(nectarTax)}. Nectar has one declared rate: exempt the customer if none is due, or leave it in ${biller} if another rate is.`)
  else if (!theirs.reconciled) held.push(`Line by line, ${biller} and Nectar disagree${differing(theirs)}. Open its shadow draft.`)
  if (sub.provider_schedule_ref) held.push(`${biller} will change it later (${sub.provider_schedule_ref}), and that change did not move. Start it here on its own, then schedule the same change before that bill.`)
  if (business.tax_mode !== 'undeclared' && !taxReady(business)) held.push('The owner has not reviewed the declared tax policy, and no bill can be issued before that. It is one button under Business and tax.')
  for (const exception of next?.exceptions ?? []) if (BLOCKS_ISSUE.has(exception.code)) held.push(exception.message)
  return held
}
/** The lines that differ, when the comparison has them. */
function differing(theirs: Row) {
  const rows = (theirs.rows ?? []).filter((row: Row) => row.differences?.length)
  return rows.length ? `: ${rows.map((row: Row) => `${row.price} (${row.differences.join(', ')})`).join('; ')}` : ''
}

const about = (sub: Row): Row => ({ subscription: sub.id, revision: sub.revision, [sub.source]: theirReference(sub.source, sub.provider_ref), customer: sub.customer_name, customerId: sub.customer_id, currency: sub.currency, lastBilledTo: sub.last_end })
/** A trial that ends without a card is never billed, so it has no first invoice. */
const endsUnpaid = (sub: Row) => sub.trial_payment === 'none' && !sub.trial_outcome
function firstInvoice(sub: Row, { next, due }: Evidence) {
  const rating = endsUnpaid(sub) ? undefined : next?.rating
  return rating ? { due, subtotalCents: rating.subtotalCents, taxCents: rating.taxCents, totalCents: rating.totalCents } : null
}

/** What the owner should know about a row that is ready: how a trial ends, whose tax the customer paid, a missing address for the bill. */
function attentionFor(sub: Row, { theirs, next }: Evidence) {
  const notes: string[] = [], biller = moveSourceName(sub.source), money = (value: number) => moneyText(value, sub.currency)
  if (endsUnpaid(sub)) notes.push(`Its trial ends on ${sub.trial_end} without a payment method, so it ends unpaid, as in ${biller}. If a card is added in ${biller} before then, start a new subscription here for that customer.`)
  else if (!sub.billing_email) notes.push('No billing email: the invoice cannot be sent until one is added.')
  if (sub.source === 'paddle' && theirs?.incumbentTaxCents) notes.push(`Paddle, as the seller, added ${money(theirs.incumbentTaxCents)} of tax to its last bill and paid that tax itself. Here your company is the seller: the bill adds ${money(next?.rating.taxCents ?? 0)}, and any tax due is yours to work out and pay.`)
  return notes.length ? { attention: notes.join(' ') } : {}
}

interface Starts { subscriptions: number; totalCents: number }

/** Reads everything that arrived from one biller and decides, subscription by subscription, whether it can start here. Writes nothing. */
async function cutoverCheck(env: Bindings, asked?: string | null) {
  const business = await requireBusiness(env), source = await previousBiller(env, asked), biller = moveSourceName(source)
  await requireLanded(env, source)
  const subs = (await movedRows(env, IN_SHADOW)).filter(sub => sub.source === source), together = readsTogether(env)
  const ready: Row[] = [], held: Row[] = [], ending: Row[] = []
  for (let at = 0; at < subs.length; at += 100) await Promise.all(subs.slice(at, at + 100).map(async sub => {
    if (!sub.earliest) { ending.push({ ...about(sub), ends: sub.end_date }); return }
    const evidence = await evidenceFor(together, business, sub), reasons = verdict(business, sub, evidence)
    const row = { ...about(sub), cutover: sub.earliest, firstInvoice: firstInvoice(sub, evidence), ...attentionFor(sub, evidence) }
    if (reasons.length) held.push({ ...row, reasons })
    else ready.push(row)
  }))
  const order = (rows: Row[]) => rows.sort((a, b) => String(a.cutover ?? a.ends).localeCompare(String(b.cutover ?? b.ends)) || a.subscription.localeCompare(b.subscription))
  order(ready); order(held); order(ending)
  // Amounts in different currencies are never added together.
  const months = new Map<string, Starts & { month: string; currency: string }>()
  for (const row of ready) if (row.firstInvoice) {
    const month = row.firstInvoice.due.slice(0, 7), key = `${month} ${row.currency}`, total = months.get(key) ?? { month, currency: row.currency, subscriptions: 0, totalCents: 0 }
    total.subscriptions++; total.totalCents += row.firstInvoice.totalCents
    months.set(key, total)
  }
  const firstBills = [...months.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, row]) => row)
  const firstInvoices: Record<string, any> = {}
  for (const { month, currency, ...totals } of firstBills) if (source === 'chargebee') (firstInvoices[month] ??= {})[currency] = totals; else firstInvoices[month] = totals
  const count = (sql: string, ...params: unknown[]) => all(together, sql, ...params), mine = importedBySource(source)
  const [customers, subscriptions, documents, history, open, disputes] = await Promise.all([
    count(`SELECT COUNT(*) AS n FROM nc_customers WHERE origin = 'import' AND ${customerSourceSql('provider_ref')} = ?`, source),
    count("SELECT billing_mode AS mode, COUNT(*) AS n FROM nc_subscriptions WHERE origin = 'import' AND created_by = ? GROUP BY billing_mode", mine),
    count("SELECT document_kind AS kind, status, UPPER(COALESCE(currency, 'USD')) AS currency, COUNT(*) AS n, SUM(total_cents) AS totalCents, SUM(paid_cents) AS paidCents, SUM(remaining_cents) AS remainingCents FROM nc_incumbent_invoices WHERE provider = ? GROUP BY 1, 2, 3 ORDER BY 1, 2, 3", source),
    count("SELECT kind, status, UPPER(currency) AS currency, COUNT(*) AS n, SUM(amount_cents) AS amountCents FROM nc_incumbent_history WHERE provider = ? GROUP BY 1, 2, 3 ORDER BY 1, 2, 3", source),
    openAtPreviousBiller(together, source),
    count("SELECT h.provider_ref AS reference, c.name AS customer, UPPER(h.currency) AS currency, h.amount_cents AS amountCents, h.status, json_extract(h.payload_json, '$.evidence_details.due_by') AS due_by FROM nc_incumbent_history h JOIN nc_customers c ON c.id = h.customer_id WHERE h.provider = ? AND h.kind = 'dispute' AND h.status NOT IN ('won', 'lost', 'warning_closed', 'prevented') ORDER BY 6, 1", source),
  ])
  const stays = { openInvoices: open.map(({ reference, source: _source, ...row }): Row => ({ [source]: reference, ...row })),
    openDisputes: disputes.map(({ reference, due_by: due, ...row }): Row => ({ [source]: reference, ...row, replyBy: due ? localDate(due * 1000, business.timezone) : null })) }
  return {
    asOf: today(business.timezone, clockInstant(env)),
    source,
    // The company's own currency. Every row names the currency it is billed in.
    currency: business.currency,
    plan: await fingerprint(ready.map(row => [row.subscription, row.revision, row.cutover, row.firstInvoice?.totalCents ?? null])),
    summary: { ready: ready.length, held: held.length, [`endingIn${biller}`]: ending.length, firstInvoices } as { ready: number; held: number; firstInvoices: Record<string, any> } & Row,
    firstBills,
    arrived: { customers: customers[0].n, subscriptions, documents, history },
    stays, [`staysIn${biller}`]: stays,
    ready, held, ending,
  }
}

/** Subscriptions that started here and wait for their first bill from here. */
export async function startedRows(env: Bindings, business: Business, source: MoveSource) {
  const subs = (await movedRows(env, FIRST_BILL_AHEAD)).filter(sub => sub.source === source), together = readsTogether(env), rows: Row[] = []
  for (let at = 0; at < subs.length; at += 100) rows.push(...await Promise.all(subs.slice(at, at + 100).map(async (sub): Promise<Row> =>
    ({ ...about(sub), cutover: sub.earliest, firstInvoice: firstInvoice(sub, await evidenceFor(together, business, sub, false)) }))))
  return rows.sort((a, b) => a.cutover.localeCompare(b.cutover) || a.subscription.localeCompare(b.subscription))
}

/** Every subscription, the ended ones too: a list that leaves one out would call it billed by nobody. */
export const WHOLE_LIST: Record<MoveSource, string> = {
  stripe: 'the subscription list with status=all, merged into one file',
  chargebee: 'every page of the subscription list, merged into one file like the one you moved in with',
  paddle: 'every page of the subscription list, canceled ones too, merged into one file like the one you moved in with',
}

/** The check, with how each customer pays the first bill from here, before and after the switch. The plan leaves the
 * ways to pay out: the owner's decision is who bills, and a card or a Stripe answer that changes must not undo it. */
export async function moveCheck(env: Bindings, asked?: string | null) {
  const business = await requireBusiness(env), check = await cutoverCheck(env, asked), started = await startedRows(env, business, check.source), biller = moveSourceName(check.source)
  const { payBy, report } = await howCustomersPay(env, business, [...check.ready, ...started])
  const paid = (rows: Row[]) => rows.map((row): Row => ({ ...row, payBy: row.firstInvoice?.totalCents > 0 ? payBy(row.customerId) : null }))
  const waysFirst = report.withoutAWay ? `${report.withoutAWay} customer(s) have no way to pay the first bill yet: see howCustomersPay.noWay. ` : ''
  const credit = check.source === 'chargebee' ? ' Check credit from the import preview against earlier transfers and pending credits. Use balance.prepare only for a verified unused amount.' : ''
  return {
    ...check, ready: paid(check.ready), started: paid(started), howCustomersPay: report,
    next: check.ready.length ? `${waysFirst}Keep unresolved usage, credits and moves on hold in both services. Only use the plan if every ready account is cleared. The owner starts every ready subscription with subscription.adopt and this plan. The same day, in ${biller}, set each one to cancel at the end of its period, before its cutover date. Then send a fresh subscriptions list to shadow.handover: ${WHOLE_LIST[check.source]}.${credit}`
      : started.length ? `${waysFirst}Nectar cannot see whether ${biller} has stopped. Send a fresh subscriptions list to shadow.handover (${WHOLE_LIST[check.source]}): it names every subscription that both would bill or neither would.${check.held.length ? ' Then resolve what is held.' : ''}`
      : check.held.length ? 'Resolve what is held, then check again.' : 'Nothing waits to start here.',
  }
}

/** The same for a signed-in person. */
export async function shadowCheck(env: Bindings, actor: Actor, asked?: string | null) {
  requireMember(actor, 'read')
  return moveCheck(env, asked)
}

const adoption = (env: Bindings, sub: Row, cutover: string) => [
  guard(env, 'stale', "EXISTS(SELECT 1 FROM nc_subscriptions s JOIN nc_customers c ON c.id=s.customer_id WHERE s.id = ? AND s.billing_mode = 'shadow' AND s.revision = ? AND c.erased_at IS NULL)", sub.id, sub.revision),
  stmt(env, "UPDATE nc_subscriptions SET billing_mode = 'live', cutover_start = ?, revision = ?, updated_at = ? WHERE id = ?", cutover, newId(), now(), sub.id),
]

/** The owner adopts shadow subscriptions: Nectar bills from the cutover period on, never a period the previous biller already billed.
 * Either every subscription a check found ready, by its plan, or one by one. */
export async function adopt(env: Bindings, actor: Actor, input: Input) {
  requireOwner(actor)
  await requireFreshFactor(env, actor)
  const plan = input.text('plan', { max: 64, optional: true })
  if (plan) {
    const check = await cutoverCheck(env, input.text('source', { max: 20, optional: true })), biller = moveSourceName(check.source)
    insist(check.ready.length, 'nothing_ready_to_adopt', 409)
    insist(check.plan === plan, 'cutover_plan_changed', 409, { plan: check.plan, summary: check.summary })
    await commit(env, [landedGuard(env, check.source), ...check.ready.flatMap(row => adoption(env, { id: row.subscription, revision: row.revision }, row.cutover))],
      check.ready.map(row => ({ actor: actorLabel(actor), action: 'subscription.adopt', subject: row.subscription, detail: { cutover: row.cutover, [`lastBilledBy${biller}`]: row.lastBilledTo, reconciled: true, plan } })))
    return { adopted: check.ready.length, firstInvoices: check.summary.firstInvoices, [`stopIn${biller}`]: check.ready.map(row => ({ [check.source]: row[check.source], customer: row.customer, before: row.cutover })) }
  }
  const sub = (await movedRows(env, IN_SHADOW)).find(row => row.id === input.text('subscription', { max: 100 }))
  insist(sub, 'subscription_not_in_shadow', 404)
  await requireLanded(env, sub.source)
  insist(sub.earliest, 'subscription_ends_before_cutover', 409, { ends: sub.end_date })
  const cutover = input.text('cutover_start', { max: 10 })
  insist(isDate(cutover) && billingPeriodContaining(anchorOf(sub), termsOf(sub), cutover).start === cutover, 'cutover_must_start_a_period')
  insist(cutover >= sub.earliest, 'cutover_overlaps_previous_biller', 409, { earliest: sub.earliest })
  const accepted = input.flag('acknowledge_unreconciled')
  insist(sub.reconciled || accepted, 'shadow_not_reconciled', 409)
  // A renewal of today or earlier is the previous biller's own, unless the owner stopped it there in time and says so.
  insist(cutover > sub.day || accepted, 'cutover_billed_by_previous_biller', 409, { later: firstStart(sub, addDays(sub.day, 2)) })
  await commit(env, [landedGuard(env, sub.source), ...adoption(env, sub, cutover)], { actor: actorLabel(actor), action: 'subscription.adopt', subject: sub.id, detail: { cutover, [`lastBilledBy${moveSourceName(sub.source)}`]: sub.last_start, reconciled: sub.reconciled } })
  return { id: sub.id, cutover }
}
