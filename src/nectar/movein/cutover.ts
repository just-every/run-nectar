// The move from the previous biller to Nectar: when each moved-in subscription
// can start here, proof that Nectar would have billed what the previous biller last billed,
// one owner decision for every subscription that is ready, and a second look
// that no subscription is billed by both or by neither.
import type { Bindings } from '../../auth.server'
import { actorLabel, requireMember, requireOwner, type Actor } from '../actor'
import { billingPeriodContaining, dueBillingWindows, MONTHLY_ARREARS, type BillingTerms } from '../billing-calendar'
import { composeBillingWindows } from '../billing-composition'
import { subscriptionCalendar } from '../billing-plan'
import { draftFor } from '../billruns'
import { requireBusiness, taxReady, type Business } from '../business'
import { clockInstant } from '../clock'
import { all, commit, fingerprint, guard, insist, newId, now, readsTogether, stmt, type Row } from '../core'
import { addDays, isDate, localDate, periodContaining, today } from '../dates'
import { money as moneyText } from '../decimal'
import type { Input } from '../input'
import { requireFreshFactor } from '../mfa'
import { readHandoverList } from './handover-list'
import { importedBySource, isCutoverSource, moveSourceName, sourceOfRecord, type CutoverSource } from './sources'

const BLOCKS_ISSUE = new Set(['tax_undeclared', 'exemption_certificate', 'negative_total', 'po_required'])

function termsOf(sub: Row): BillingTerms {
  return sub.interval_unit ? { unit: sub.interval_unit, count: sub.interval_count, timing: sub.billing_timing } : MONTHLY_ARREARS
}
const anchorOf = (sub: Row) => sub.billing_anchor_date ?? periodContaining(sub.anchor_day, sub.start_date).start

/** Not billed by anyone yet: the first bill is due when the trial ends. */
const onTrial = (sub: Row, day: string) => !!sub.trial_end && sub.trial_end > day

/** Stripe renews at an instant and Nectar on a date, so a renewal near midnight can fall a day apart across a clock change. */
function firstStart(sub: Row, day: string) {
  const terms = termsOf(sub), floor = terms.unit === 'day' ? day : addDays(day, -1)
  const period = billingPeriodContaining(anchorOf(sub), terms, floor)
  return period.start === floor ? floor : period.end
}

/** Who billed before: the one asked for, or the only one a move came from. */
async function previousBiller(env: Bindings, asked?: string | null): Promise<CutoverSource> {
  if (isCutoverSource(asked)) return asked
  insist(!asked, 'unknown_import_source')
  const moved = (await all(env, "SELECT DISTINCT created_by FROM nc_subscriptions WHERE origin = 'import'")).map(row => sourceOfRecord(row.created_by)).filter(isCutoverSource)
  insist(moved.length < 2, 'move_source_required', 400, { sources: moved })
  return moved[0] ?? 'stripe'
}

/** The last period billed is read from the prices a subscription still has; an old add-on's longer term does not move its renewal. */
async function shadowRows(env: Bindings, actor: Actor) {
  requireMember(actor, 'read')
  const day = today((await requireBusiness(env)).timezone, clockInstant(env))
  const subs = await all(env, `SELECT s.*, c.name AS customer_name, c.billing_email, c.currency,
      billed.last_start, billed.last_end, b.interval_unit, b.interval_count, b.billing_timing,
      EXISTS(SELECT 1 FROM nc_invoices i WHERE i.subscription_id = s.id AND i.status = 'shadow' AND json_extract(i.comparison_json, '$.incumbent.reconciled') = 1) AS agreed
    FROM nc_subscriptions s JOIN nc_customers c ON c.id = s.customer_id
    LEFT JOIN (SELECT subscription_id, COALESCE(MAX(CASE WHEN held THEN starts END), MAX(starts)) AS last_start, COALESCE(MAX(CASE WHEN held THEN ends END), MAX(ends)) AS last_end
      FROM (SELECT i.subscription_id, json_extract(l.value, '$.period_start') AS starts, json_extract(l.value, '$.period_end') AS ends,
        EXISTS(SELECT 1 FROM nc_items n JOIN nc_prices p ON p.id = n.price_id WHERE n.subscription_id = i.subscription_id AND p.provider_ref = json_extract(l.value, '$.price_ref')) AS held
        FROM nc_incumbent_invoices i, json_each(i.lines_json) l WHERE i.document_kind = 'invoice' AND i.subscription_id IS NOT NULL)
      GROUP BY subscription_id) billed ON billed.subscription_id = s.id
    LEFT JOIN nc_price_intervals b ON b.price_id = (SELECT i.price_id FROM nc_items i LEFT JOIN nc_price_intervals p ON p.price_id = i.price_id WHERE i.subscription_id = s.id ORDER BY p.price_id IS NULL, i.id LIMIT 1)
    WHERE s.billing_mode = 'shadow' ORDER BY c.name, s.id`)
  return subs.map((sub): Row => {
    // Without a captured invoice, whatever period the previous biller is in today is theirs.
    const earliest = firstStart(sub, sub.last_end ?? (onTrial(sub, day) ? sub.trial_end : addDays(day, 2)))
    return { ...sub, day, source: sourceOfRecord(sub.created_by), reconciled: !!sub.agreed, earliest: sub.end_date && sub.end_date <= addDays(earliest, 1) ? null : earliest }
  })
}

/** Moved-in subscriptions still in shadow, with the last billed period and first available cutover. */
export async function shadowSubscriptions(env: Bindings, actor: Actor) {
  return (await shadowRows(env, actor)).map((sub): Row => ({
    id: sub.id, anchor_day: sub.anchor_day, start_date: sub.start_date, provider_ref: sub.provider_ref, customer_name: sub.customer_name, source: sub.source,
    lastBilledPeriodStart: sub.last_start, earliestCutover: sub.earliest, endDate: sub.end_date, reconciled: sub.reconciled,
  }))
}

/** What Nectar would have billed for the last period billed before the move, beside that invoice, and what Nectar bills first. */
async function evidenceFor(env: Bindings, business: Business, sub: Row) {
  const calendar = await subscriptionCalendar(env, sub)
  const due = (from: string, to: string) => composeBillingWindows(dueBillingWindows(calendar.basis, from, to))
  const last = !sub.last_start ? null : calendar.enabled ? due(addDays(sub.last_start, -1), addDays(sub.last_start, 2))[0] : { period: periodContaining(sub.anchor_day, sub.last_start) }
  const first = calendar.enabled ? due(sub.earliest, addDays(sub.earliest, 1))[0] : { period: periodContaining(sub.anchor_day, sub.earliest) }
  const window = (value: any) => calendar.enabled ? value : undefined
  const [compared, next] = await Promise.all([
    last ? draftFor(env, business, sub, last.period, window(last)) : null,
    first ? draftFor(env, business, sub, first.period, window(first)) : null,
  ])
  return { theirs: compared?.comparison.incumbent as Row | undefined, next, due: calendar.enabled ? sub.earliest : first?.period.end }
}

function verdict(business: Business, sub: Row, evidence: Awaited<ReturnType<typeof evidenceFor>>) {
  const held: string[] = [], { theirs } = evidence, biller = moveSourceName(sub.source), money = (value: number) => moneyText(value, sub.currency)
  if (sub.currency !== business.currency) held.push(`It is billed in ${sub.currency} and the company’s currency is ${business.currency}. Undo that import, set the company’s currency to the one ${biller} bills in, and import again.`)
  // On the renewal day itself the previous biller may have billed already: Stripe holds a new bill as a draft first.
  if (sub.earliest <= sub.day) held.push(`${biller} ${sub.earliest < sub.day ? 'has billed' : 'bills it'} again since this capture, which ends at ${sub.last_end}. If nothing from this import has started here, undo it, capture and import again. Otherwise the owner starts it on its own with subscription.adopt, with cutover_start set to its next renewal that ${biller} has not billed, and acknowledge_unreconciled once they have compared the prices.`)
  if (!sub.last_start && onTrial(sub, sub.day)) { /* A trial may have no bill at all: there is no amount to compare. */ }
  else if (!sub.last_start) held.push(`No ${biller} invoice was captured for it, so its price cannot be proved.`)
  else if (sub.trial_end && sub.trial_end > sub.last_start) { /* A trial has billed nothing yet: there is no amount to compare. */ }
  else if (!theirs?.found) held.push(`No captured ${biller} invoice covers its last period.`)
  else if (sub.source === 'paddle' && theirs.incumbentTaxCents && theirs.nectarSubtotalCents === theirs.incumbentSubtotalCents + theirs.incumbentTaxCents) held.push(`At Paddle the customer pays ${money(theirs.nectarSubtotalCents)} with ${money(theirs.incumbentTaxCents)} of tax inside it. Here that tax would be yours to pay and tax cannot be inside a price: leave it at Paddle, or agree a price without tax first.`)
  else if (!theirs.reconciled) held.push(theirs.incumbentSubtotalCents === theirs.nectarSubtotalCents ? `Line by line, ${biller} and Nectar disagree. Open its shadow draft.`
    : `Before tax ${biller} billed ${money(theirs.incumbentSubtotalCents)} and Nectar makes it ${money(theirs.nectarSubtotalCents)}. Look for a price, seat or discount change that the capture does not show.`)
  // Paddle charged its own tax as the seller, so a different tax here is the change itself and is said on the row.
  else if (sub.source === 'stripe' && theirs.incumbentTaxCents !== undefined && theirs.incumbentTaxCents !== theirs.nectarTaxCents) held.push(`Stripe charged ${money(theirs.incumbentTaxCents)} tax and Nectar would charge ${money(theirs.nectarTaxCents)}. Nectar has one declared rate: exempt the customer if none is due, or leave it in Stripe if another rate is.`)
  if (sub.provider_schedule_ref) held.push(`${biller} will change it later by schedule ${sub.provider_schedule_ref}, which did not move. Record that change here first, then adopt it on its own.`)
  if (business.tax_mode !== 'undeclared' && !taxReady(business)) held.push('The owner has not reviewed the declared tax policy, and no bill can be issued before that. It is one button under Business and tax.')
  for (const exception of evidence.next?.exceptions ?? []) if (BLOCKS_ISSUE.has(exception.code)) held.push(exception.message)
  return held
}

/** What the owner should know about a row that is ready: how a trial ends, whose tax the customer paid, a missing address for the bill. */
function attentionFor(sub: Row, evidence: Awaited<ReturnType<typeof evidenceFor>>, unpaid: boolean) {
  const notes: string[] = [], { theirs } = evidence, biller = moveSourceName(sub.source), money = (value: number) => moneyText(value, sub.currency)
  if (unpaid) notes.push(`Its trial ends on ${sub.trial_end} without a payment method, so it ends unpaid, as in ${biller}. If a card is added in ${biller} before then, start a new subscription here for that customer.`)
  else if (!sub.billing_email) notes.push('No billing email: the invoice cannot be sent until one is added.')
  if (sub.source === 'paddle' && theirs?.incumbentTaxCents) notes.push(`Paddle, as the seller, added ${money(theirs.incumbentTaxCents)} of tax to its last bill and paid that tax itself. Here your company is the seller: the bill adds ${money(evidence.next?.rating.taxCents ?? 0)}, and any tax due is yours to work out and pay.`)
  return notes.length ? { attention: notes.join(' ') } : {}
}

/** Reads everything that arrived and decides, subscription by subscription, whether it can start here. Writes nothing. */
export async function cutoverCheck(env: Bindings, actor: Actor, asked?: string | null) {
  requireMember(actor, 'read')
  const business = await requireBusiness(env), source = await previousBiller(env, asked), biller = moveSourceName(source), subs = (await shadowRows(env, actor)).filter(sub => sub.source === source), together = readsTogether(env)
  const ready: Row[] = [], held: Row[] = [], ending: Row[] = []
  const about = (sub: Row): Row => ({ subscription: sub.id, revision: sub.revision, [source]: sub.provider_ref, customer: sub.customer_name, lastBilledTo: sub.last_end })
  for (let at = 0; at < subs.length; at += 100) await Promise.all(subs.slice(at, at + 100).map(async sub => {
    if (!sub.earliest) { ending.push({ ...about(sub), ends: sub.end_date }); return }
    const evidence = await evidenceFor(together, business, sub), reasons = verdict(business, sub, evidence), unpaid = sub.trial_payment === 'none' && !sub.trial_outcome, rating = unpaid ? undefined : evidence.next?.rating
    const row = { ...about(sub), cutover: sub.earliest, firstInvoice: rating ? { due: evidence.due, subtotalCents: rating.subtotalCents, taxCents: rating.taxCents, totalCents: rating.totalCents } : null,
      ...attentionFor(sub, evidence, unpaid) }
    if (reasons.length) held.push({ ...row, reasons })
    else ready.push(row)
  }))
  const order = (rows: Row[]) => rows.sort((a, b) => String(a.cutover ?? a.ends).localeCompare(String(b.cutover ?? b.ends)) || a.subscription.localeCompare(b.subscription))
  order(ready); order(held); order(ending)
  const starts: Record<string, { subscriptions: number; totalCents: number }> = {}
  for (const row of ready) if (row.firstInvoice) {
    const month = starts[row.firstInvoice.due.slice(0, 7)] ??= { subscriptions: 0, totalCents: 0 }
    month.subscriptions++; month.totalCents += row.firstInvoice.totalCents
  }
  const count = (sql: string, ...params: unknown[]) => all(together, sql, ...params)
  const [customers, subscriptions, documents, history, open, disputes] = await Promise.all([
    count("SELECT COUNT(*) AS n FROM nc_customers WHERE origin = 'import'"),
    count("SELECT billing_mode AS mode, COUNT(*) AS n FROM nc_subscriptions WHERE origin = 'import' GROUP BY billing_mode"),
    count("SELECT document_kind AS kind, status, UPPER(COALESCE(currency, 'USD')) AS currency, COUNT(*) AS n, SUM(total_cents) AS totalCents, SUM(paid_cents) AS paidCents, SUM(remaining_cents) AS remainingCents FROM nc_incumbent_invoices WHERE provider = ? GROUP BY 1, 2, 3 ORDER BY 1, 2, 3", source),
    count("SELECT kind, status, UPPER(currency) AS currency, COUNT(*) AS n, SUM(amount_cents) AS amountCents FROM nc_incumbent_history WHERE provider = ? GROUP BY 1, 2, 3 ORDER BY 1, 2, 3", source),
    count("SELECT i.number, i.provider_ref AS reference, c.name AS customer, UPPER(COALESCE(i.currency, 'USD')) AS currency, i.remaining_cents AS remainingCents, i.issue_date AS issued, i.due_date AS due FROM nc_incumbent_invoices i JOIN nc_customers c ON c.id = i.customer_id WHERE i.provider = ? AND i.document_kind = 'invoice' AND i.status = 'open' AND i.remaining_cents > 0 ORDER BY i.issue_date, i.id", source),
    count("SELECT h.provider_ref AS stripe, c.name AS customer, UPPER(h.currency) AS currency, h.amount_cents AS amountCents, h.status, json_extract(h.payload_json, '$.evidence_details.due_by') AS due_by FROM nc_incumbent_history h JOIN nc_customers c ON c.id = h.customer_id WHERE h.kind = 'dispute' AND h.status NOT IN ('won', 'lost', 'warning_closed', 'prevented') ORDER BY 6, 1"),
  ])
  return {
    asOf: today(business.timezone, clockInstant(env)),
    source,
    // Every amount in the summary and the ready list is in this currency.
    currency: business.currency,
    plan: await fingerprint(ready.map(row => [row.subscription, row.revision, row.cutover, row.firstInvoice?.totalCents ?? null])),
    summary: { ready: ready.length, held: held.length, [`endingIn${biller}`]: ending.length, firstInvoices: starts } as { ready: number; held: number; firstInvoices: typeof starts } & Row,
    arrived: { customers: customers[0].n, subscriptions, documents, history },
    [`staysIn${biller}`]: { openInvoices: open.map(({ reference, ...row }) => ({ [source]: reference, ...row })), openDisputes: disputes.map(({ due_by: due, ...row }) => ({ ...row, replyBy: due ? localDate(due * 1000, business.timezone) : null })) },
    ready, held, ending,
    next: ready.length ? `The owner starts every ready subscription with subscription.adopt and this plan. In ${biller}, set each one to cancel at the end of its period before its cutover date. Then send a fresh subscriptions list to shadow.handover.` : 'Resolve what is held, then check again.',
  }
}

const adoption = (env: Bindings, sub: Row, cutover: string) => [
  guard(env, 'stale', "EXISTS(SELECT 1 FROM nc_subscriptions WHERE id = ? AND billing_mode = 'shadow' AND revision = ?)", sub.id, sub.revision),
  stmt(env, "UPDATE nc_subscriptions SET billing_mode = 'live', cutover_start = ?, revision = ?, updated_at = ? WHERE id = ?", cutover, newId(), now(), sub.id),
]

/** The owner adopts shadow subscriptions: Nectar bills from the cutover period on, never a period the previous biller already billed.
 * Either every subscription a check found ready, by its plan, or one by one. */
export async function adopt(env: Bindings, actor: Actor, input: Input) {
  requireOwner(actor)
  await requireFreshFactor(env, actor)
  const plan = input.text('plan', { max: 64, optional: true })
  if (plan) {
    const check = await cutoverCheck(env, actor, input.text('source', { max: 20, optional: true })), biller = moveSourceName(check.source)
    insist(check.ready.length, 'nothing_ready_to_adopt', 409)
    insist(check.plan === plan, 'cutover_plan_changed', 409, { plan: check.plan, summary: check.summary })
    await commit(env, check.ready.flatMap(row => adoption(env, { id: row.subscription, revision: row.revision }, row.cutover)),
      check.ready.map(row => ({ actor: actorLabel(actor), action: 'subscription.adopt', subject: row.subscription, detail: { cutover: row.cutover, [`lastBilledBy${biller}`]: row.lastBilledTo, reconciled: true, plan } })))
    return { adopted: check.ready.length, firstInvoices: check.summary.firstInvoices, [`stopIn${biller}`]: check.ready.map(row => ({ [check.source]: row[check.source], before: row.cutover })) }
  }
  const sub = (await shadowRows(env, actor)).find(row => row.id === input.text('subscription', { max: 100 }))
  insist(sub, 'subscription_not_in_shadow', 404)
  insist(isCutoverSource(sub.source), 'chargebee_shadow_only', 409)
  insist(sub.earliest, 'subscription_ends_before_cutover', 409, { ends: sub.end_date })
  const cutover = input.text('cutover_start', { max: 10 })
  insist(isDate(cutover) && billingPeriodContaining(anchorOf(sub), termsOf(sub), cutover).start === cutover, 'cutover_must_start_a_period')
  insist(cutover >= sub.earliest, 'cutover_overlaps_previous_biller', 409, { earliest: sub.earliest })
  insist(sub.reconciled || input.flag('acknowledge_unreconciled'), 'shadow_not_reconciled', 409)
  await commit(env, adoption(env, sub, cutover), { actor: actorLabel(actor), action: 'subscription.adopt', subject: sub.id, detail: { cutover, [`lastBilledBy${moveSourceName(sub.source)}`]: sub.last_start, reconciled: sub.reconciled } })
  return { id: sub.id, cutover }
}

/** Started here, and not ended on or before the day it would have started. */
const billsHere = (sub: Row) => sub.billing_mode === 'live' && !(sub.end_date && sub.end_date <= sub.cutover_start)

/** Reads a fresh subscriptions list from the previous biller against what is live here: who both would bill, and who neither would. Writes nothing. */
export async function handoverCheck(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'records')
  const { timezone } = await requireBusiness(env), source = await previousBiller(env, input.text('source', { max: 20, optional: true })), biller = moveSourceName(source)
  const day = today(timezone, clockInstant(env)), list = await readHandoverList(input, source, day, timezone)
  const here = new Map((await all(env, "SELECT s.*, c.name AS customer_name FROM nc_subscriptions s JOIN nc_customers c ON c.id = s.customer_id WHERE s.origin = 'import' AND s.created_by = ?", importedBySource(source))).map(row => [row.provider_ref, row]))
  const both: Row[] = [], neither: Row[] = [], onlyThere: string[] = []
  let inNectar = 0, there = 0
  for (const { id, stops } of list) {
    const ours = here.get(id)
    here.delete(id)
    if (!ours) { if (!stops) onlyThere.push(id); there += stops ? 0 : 1; continue }
    const live = billsHere(ours), about = { [source]: id, subscription: ours.id, customer: ours.customer_name }, stop = { [`${source}Stops`]: stops }
    if (live && (!stops || stops > addDays(ours.cutover_start, 1))) both.push({ ...about, cutover: ours.cutover_start, ...stop, do: `Set it to cancel at the end of its current period in ${biller} before the cutover date.` })
    else if (live && stops! < addDays(ours.cutover_start, -1)) neither.push({ ...about, cutover: ours.cutover_start, ...stop, do: `Nobody bills the service from ${stops} to ${ours.cutover_start}.` })
    else if (!live && stops && ours.billing_mode === 'live') neither.push({ ...about, cutover: null, ...stop, do: `It stops in ${biller} and was ended here before it started. If the customer is leaving, nothing is needed; if not, take back the cancellation in ${biller}.` })
    else if (!live && stops && (!ours.end_date || ours.end_date > stops)) neither.push({ ...about, cutover: null, ...stop, do: `It stops in ${biller} and has not started here. If the customer is leaving, nothing is needed; if not, start it here.` })
    else if (live) inNectar++
    else if (!stops) there++
  }
  // A list can leave canceled subscriptions out. A live one here is then Nectar's; one that has not started may be billed by nobody.
  for (const ours of here.values()) {
    if (billsHere(ours)) inNectar++
    else if (!ours.end_date || ours.end_date > day) neither.push({ [source]: ours.provider_ref, subscription: ours.id, customer: ours.customer_name, cutover: null, [`${source}Stops`]: null, do: 'It is not in this list and does not bill here. Capture every subscription, canceled ones too, then check again.' })
  }
  return { asOf: day, clear: !both.length && !neither.length, billedByBoth: both, billedByNeither: neither, billedHere: inNectar, [`stillIn${biller}`]: there, notMoved: onlyThere }
}
