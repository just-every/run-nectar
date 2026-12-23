// The move from the previous biller to Nectar: when each moved-in subscription
// can start here, proof that Nectar would have billed what Stripe last billed,
// one owner decision for every subscription that is ready, and a second look
// that no subscription is billed by both or by neither.
import type { Bindings } from '../../auth.server'
import { actorLabel, requireMember, requireOwner, type Actor } from '../actor'
import { billingPeriodContaining, dueBillingWindows, MONTHLY_ARREARS, type BillingTerms } from '../billing-calendar'
import { composeBillingWindows } from '../billing-composition'
import { subscriptionCalendar } from '../billing-plan'
import { draftFor } from '../billruns'
import { requireBusiness, type Business } from '../business'
import { clockInstant } from '../clock'
import { all, commit, fingerprint, guard, insist, NectarError, newId, now, parseJson, readsTogether, stmt, type Row } from '../core'
import { addDays, isDate, localDate, periodContaining, today } from '../dates'
import { money as moneyText } from '../decimal'
import type { Input } from '../input'
import { requireFreshFactor } from '../mfa'
import { howCustomersPay } from './first-payment'

const BLOCKS_ISSUE = new Set(['tax_undeclared', 'exemption_certificate', 'negative_total', 'po_required'])

function termsOf(sub: Row): BillingTerms {
  return sub.interval_unit ? { unit: sub.interval_unit, count: sub.interval_count, timing: sub.billing_timing } : MONTHLY_ARREARS
}
const anchorOf = (sub: Row) => sub.billing_anchor_date ?? periodContaining(sub.anchor_day, sub.start_date).start

/** Stripe renews at an instant and Nectar on a date, so a renewal near midnight can fall a day apart across a clock change. */
function firstStart(sub: Row, day: string) {
  const terms = termsOf(sub), floor = terms.unit === 'day' ? day : addDays(day, -1)
  const period = billingPeriodContaining(anchorOf(sub), terms, floor)
  return period.start === floor ? floor : period.end
}

const IN_SHADOW = "s.billing_mode = 'shadow'"
/** Started here from Stripe, with no bill issued here yet. */
const FIRST_BILL_AHEAD = `s.billing_mode = 'live' AND s.created_by = 'import:stripe' AND s.cutover_start IS NOT NULL AND (s.end_date IS NULL OR s.end_date > s.cutover_start)
  AND NOT EXISTS(SELECT 1 FROM nc_invoices i WHERE i.subscription_id = s.id AND i.issued_at IS NOT NULL)`

/** The last period billed is read from the prices a subscription still has; an old add-on's longer term does not move its renewal. */
async function movedRows(env: Bindings, which: typeof IN_SHADOW | typeof FIRST_BILL_AHEAD) {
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
    WHERE ${which} ORDER BY c.name, s.id`)
  return subs.map((sub): Row => {
    if (which === FIRST_BILL_AHEAD) return { ...sub, day, earliest: sub.cutover_start }
    // Without a captured invoice, whatever period Stripe is in today is Stripe's.
    const earliest = firstStart(sub, sub.last_end ?? addDays(day, 2))
    return { ...sub, day, source: sub.created_by === 'import:chargebee' ? 'chargebee' : 'stripe', reconciled: !!sub.agreed, earliest: sub.end_date && sub.end_date <= addDays(earliest, 1) ? null : earliest }
  })
}

/** Moved-in subscriptions still in shadow, with the last billed period and first available cutover. */
export async function shadowSubscriptions(env: Bindings, actor: Actor) {
  requireMember(actor, 'read')
  return (await movedRows(env, IN_SHADOW)).map((sub): Row => ({
    id: sub.id, anchor_day: sub.anchor_day, start_date: sub.start_date, provider_ref: sub.provider_ref, customer_name: sub.customer_name, source: sub.source,
    lastBilledPeriodStart: sub.last_start, earliestCutover: sub.earliest, endDate: sub.end_date, reconciled: sub.reconciled,
    // Stripe bills this renewal itself, so the first one here is the renewal after it.
    afterStripeBill: sub.earliest && sub.earliest <= sub.day ? firstStart(sub, addDays(sub.earliest, 2)) : null,
  }))
}

/** What Nectar would have billed for the period Stripe billed last, beside Stripe's own invoice (while `compare`), and what Nectar bills first. */
async function evidenceFor(env: Bindings, business: Business, sub: Row, compare = true) {
  const calendar = await subscriptionCalendar(env, sub)
  const due = (from: string, to: string) => composeBillingWindows(dueBillingWindows(calendar.basis, from, to))
  const last = !compare || !sub.last_start ? null : calendar.enabled ? due(addDays(sub.last_start, -1), addDays(sub.last_start, 2))[0] : { period: periodContaining(sub.anchor_day, sub.last_start) }
  const first = calendar.enabled ? due(sub.earliest, addDays(sub.earliest, 1))[0] : { period: periodContaining(sub.anchor_day, sub.earliest) }
  const window = (value: any) => calendar.enabled ? value : undefined
  const [compared, next] = await Promise.all([
    last ? draftFor(env, business, sub, last.period, window(last)) : null,
    first ? draftFor(env, business, sub, first.period, window(first)) : null,
  ])
  return { stripe: compared?.comparison.incumbent as Row | undefined, next, due: calendar.enabled ? sub.earliest : first?.period.end }
}

function verdict(business: Business, sub: Row, evidence: Awaited<ReturnType<typeof evidenceFor>>) {
  const held: string[] = [], stripe = evidence.stripe, money = (value: number) => moneyText(value, sub.currency)
  if (sub.currency !== business.currency) held.push(`It is billed in ${sub.currency} and the company’s currency is ${business.currency}. Undo that import, set the company’s currency to the one Stripe bills in, and import again.`)
  // On the renewal day itself Stripe may have billed already: it holds a new bill as a draft first.
  if (sub.earliest <= sub.day) held.push(`Stripe ${sub.earliest < sub.day ? 'has billed' : 'bills it'} again since this capture, which ends at ${sub.last_end}. If nothing from this import has started here, undo it, capture and import again. Otherwise the owner starts it on its own with subscription.adopt, with cutover_start set to its next renewal that Stripe has not billed, and acknowledge_unreconciled once they have compared the prices.`)
  if (!sub.last_start) held.push('No Stripe invoice was captured for it, so its price cannot be proved.')
  else if (sub.trial_end && sub.trial_end > sub.last_start) { /* A trial has billed nothing yet: there is no amount to compare. */ }
  else if (!stripe?.found) held.push('No captured Stripe invoice covers its last period.')
  else if (!stripe.reconciled) held.push(stripe.incumbentSubtotalCents === stripe.nectarSubtotalCents ? 'Line by line, Stripe and Nectar disagree. Open its shadow draft.'
    : `Before tax Stripe billed ${money(stripe.incumbentSubtotalCents)} and Nectar makes it ${money(stripe.nectarSubtotalCents)}. Look for a price, seat or discount change that the capture does not show.`)
  else if (stripe.incumbentTaxCents !== undefined && stripe.incumbentTaxCents !== stripe.nectarTaxCents) held.push(`Stripe charged ${money(stripe.incumbentTaxCents)} tax and Nectar would charge ${money(stripe.nectarTaxCents)}. Nectar has one declared rate: exempt the customer if none is due, or leave it in Stripe if another rate is.`)
  if (sub.provider_schedule_ref) held.push(`Stripe will change it later by schedule ${sub.provider_schedule_ref}, which did not move. Record that change here first, then adopt it on its own.`)
  for (const exception of evidence.next?.exceptions ?? []) if (BLOCKS_ISSUE.has(exception.code)) held.push(exception.message)
  return held
}

const about = (sub: Row): Row => ({ subscription: sub.id, revision: sub.revision, stripe: sub.provider_ref, customer: sub.customer_name, customerId: sub.customer_id, lastBilledTo: sub.last_end })
/** A trial that ends without a card is never billed, so it has no first invoice. */
const endsUnpaid = (sub: Row) => sub.trial_payment === 'none' && !sub.trial_outcome
function firstInvoice(sub: Row, { next, due }: Awaited<ReturnType<typeof evidenceFor>>) {
  const rating = endsUnpaid(sub) ? undefined : next?.rating
  return rating ? { due, subtotalCents: rating.subtotalCents, taxCents: rating.taxCents, totalCents: rating.totalCents } : null
}

/** Reads everything that arrived and decides, subscription by subscription, whether it can start here. Writes nothing. */
async function cutoverCheck(env: Bindings) {
  const business = await requireBusiness(env), subs = (await movedRows(env, IN_SHADOW)).filter(sub => sub.source === 'stripe'), together = readsTogether(env)
  const ready: Row[] = [], held: Row[] = [], ending: Row[] = []
  for (let at = 0; at < subs.length; at += 100) await Promise.all(subs.slice(at, at + 100).map(async sub => {
    if (!sub.earliest) { ending.push({ ...about(sub), ends: sub.end_date }); return }
    const evidence = await evidenceFor(together, business, sub), reasons = verdict(business, sub, evidence)
    const row = { ...about(sub), cutover: sub.earliest, firstInvoice: firstInvoice(sub, evidence),
      ...(endsUnpaid(sub) ? { attention: `Its trial ends on ${sub.trial_end} without a payment method, so it ends unpaid, as in Stripe. If a card is added in Stripe before then, start a new subscription here for that customer.` } : sub.billing_email ? {} : { attention: 'No billing email: the invoice cannot be sent until one is added.' }) }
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
  const count = (sql: string) => all(together, sql)
  const [customers, subscriptions, documents, history, open, disputes] = await Promise.all([
    count("SELECT COUNT(*) AS n FROM nc_customers WHERE origin = 'import'"),
    count("SELECT billing_mode AS mode, COUNT(*) AS n FROM nc_subscriptions WHERE origin = 'import' GROUP BY billing_mode"),
    count("SELECT document_kind AS kind, status, UPPER(COALESCE(currency, 'USD')) AS currency, COUNT(*) AS n, SUM(total_cents) AS totalCents, SUM(paid_cents) AS paidCents, SUM(remaining_cents) AS remainingCents FROM nc_incumbent_invoices WHERE provider = 'stripe' GROUP BY 1, 2, 3 ORDER BY 1, 2, 3"),
    count("SELECT kind, status, UPPER(currency) AS currency, COUNT(*) AS n, SUM(amount_cents) AS amountCents FROM nc_incumbent_history WHERE provider = 'stripe' GROUP BY 1, 2, 3 ORDER BY 1, 2, 3"),
    count("SELECT i.number, i.provider_ref AS stripe, c.name AS customer, UPPER(COALESCE(i.currency, 'USD')) AS currency, i.remaining_cents AS remainingCents, i.issue_date AS issued, i.due_date AS due FROM nc_incumbent_invoices i JOIN nc_customers c ON c.id = i.customer_id WHERE i.provider = 'stripe' AND i.document_kind = 'invoice' AND i.status = 'open' AND i.remaining_cents > 0 ORDER BY i.issue_date, i.id"),
    count("SELECT h.provider_ref AS stripe, c.name AS customer, UPPER(h.currency) AS currency, h.amount_cents AS amountCents, h.status, json_extract(h.payload_json, '$.evidence_details.due_by') AS due_by FROM nc_incumbent_history h JOIN nc_customers c ON c.id = h.customer_id WHERE h.kind = 'dispute' AND h.status NOT IN ('won', 'lost', 'warning_closed', 'prevented') ORDER BY 6, 1"),
  ])
  return {
    asOf: today(business.timezone, clockInstant(env)),
    // Every amount in the summary and the ready list is in this currency.
    currency: business.currency,
    plan: await fingerprint(ready.map(row => [row.subscription, row.revision, row.cutover, row.firstInvoice?.totalCents ?? null])),
    summary: { ready: ready.length, held: held.length, endingInStripe: ending.length, firstInvoices: starts },
    arrived: { customers: customers[0].n, subscriptions, documents, history },
    staysInStripe: { openInvoices: open, openDisputes: disputes.map(({ due_by: due, ...row }) => ({ ...row, replyBy: due ? localDate(due * 1000, business.timezone) : null })) },
    ready, held, ending,
  }
}

/** Subscriptions that started here and wait for their first bill from here. */
async function startedRows(env: Bindings, business: Business) {
  const subs = await movedRows(env, FIRST_BILL_AHEAD), together = readsTogether(env), rows: Row[] = []
  for (let at = 0; at < subs.length; at += 100) rows.push(...await Promise.all(subs.slice(at, at + 100).map(async (sub): Promise<Row> =>
    ({ ...about(sub), cutover: sub.earliest, firstInvoice: firstInvoice(sub, await evidenceFor(together, business, sub, false)) }))))
  return rows.sort((a, b) => a.cutover.localeCompare(b.cutover) || a.subscription.localeCompare(b.subscription))
}

/** The check, with how each customer pays the first bill from here, before and after the switch. The plan leaves the
 * ways to pay out: the owner's decision is who bills, and a card or a Stripe answer that changes must not undo it. */
export async function moveCheck(env: Bindings) {
  const business = await requireBusiness(env), [check, started] = await Promise.all([cutoverCheck(env), startedRows(env, business)])
  const { payBy, report } = await howCustomersPay(env, business, [...check.ready, ...started])
  const paid = (rows: Row[]) => rows.map((row): Row => ({ ...row, payBy: row.firstInvoice?.totalCents > 0 ? payBy(row.customerId) : null }))
  const waysFirst = report.withoutAWay ? `${report.withoutAWay} customer(s) have no way to pay the first bill yet: see howCustomersPay.noWay. ` : ''
  return {
    ...check, ready: paid(check.ready), started: paid(started), howCustomersPay: report,
    next: check.ready.length ? `${waysFirst}The owner starts every ready subscription with subscription.adopt and this plan. In Stripe, set each one to cancel at the end of its period before its cutover date. Then send a fresh subscriptions list to shadow.handover.`
      : started.length ? `${waysFirst}Nectar cannot see whether Stripe has stopped. Send a fresh subscriptions list (status=all) to shadow.handover: it names every subscription that both would bill or neither would.${check.held.length ? ' Then resolve what is held.' : ''}`
      : check.held.length ? 'Resolve what is held, then check again.' : 'Nothing waits to start here.',
  }
}

/** The same for a signed-in person. */
export async function shadowCheck(env: Bindings, actor: Actor) {
  requireMember(actor, 'read')
  return moveCheck(env)
}

const adoption = (env: Bindings, sub: Row, cutover: string) => [
  guard(env, 'stale', "EXISTS(SELECT 1 FROM nc_subscriptions WHERE id = ? AND billing_mode = 'shadow' AND revision = ?)", sub.id, sub.revision),
  stmt(env, "UPDATE nc_subscriptions SET billing_mode = 'live', cutover_start = ?, revision = ?, updated_at = ? WHERE id = ?", cutover, newId(), now(), sub.id),
]

/** The owner adopts shadow subscriptions: Nectar bills from the cutover period on, never a period Stripe already billed.
 * Either every subscription a check found ready, by its plan, or one by one. */
export async function adopt(env: Bindings, actor: Actor, input: Input) {
  requireOwner(actor)
  await requireFreshFactor(env, actor)
  const plan = input.text('plan', { max: 64, optional: true })
  if (plan) {
    const check = await cutoverCheck(env)
    insist(check.ready.length, 'nothing_ready_to_adopt', 409)
    insist(check.plan === plan, 'cutover_plan_changed', 409, { plan: check.plan, summary: check.summary })
    await commit(env, check.ready.flatMap(row => adoption(env, { id: row.subscription, revision: row.revision }, row.cutover)),
      check.ready.map(row => ({ actor: actorLabel(actor), action: 'subscription.adopt', subject: row.subscription, detail: { cutover: row.cutover, lastBilledByStripe: row.lastBilledTo, reconciled: true, plan } })))
    return { adopted: check.ready.length, firstInvoices: check.summary.firstInvoices, stopInStripe: check.ready.map(row => ({ stripe: row.stripe, before: row.cutover })) }
  }
  const sub = (await movedRows(env, IN_SHADOW)).find(row => row.id === input.text('subscription', { max: 100 }))
  insist(sub, 'subscription_not_in_shadow', 404)
  insist(sub.source === 'stripe', 'chargebee_shadow_only', 409)
  insist(sub.earliest, 'subscription_ends_before_cutover', 409, { ends: sub.end_date })
  const cutover = input.text('cutover_start', { max: 10 })
  insist(isDate(cutover) && billingPeriodContaining(anchorOf(sub), termsOf(sub), cutover).start === cutover, 'cutover_must_start_a_period')
  insist(cutover >= sub.earliest, 'cutover_overlaps_previous_biller', 409, { earliest: sub.earliest })
  insist(sub.reconciled || input.flag('acknowledge_unreconciled'), 'shadow_not_reconciled', 409)
  await commit(env, adoption(env, sub, cutover), { actor: actorLabel(actor), action: 'subscription.adopt', subject: sub.id, detail: { cutover, lastBilledByStripe: sub.last_start, reconciled: sub.reconciled } })
  return { id: sub.id, cutover }
}

/** Started here, and not ended on or before the day it would have started. */
const billsHere = (sub: Row) => sub.billing_mode === 'live' && !(sub.end_date && sub.end_date <= sub.cutover_start)

/** Reads a fresh Stripe subscription list against what is live here: who both would bill, and who neither would. Writes nothing. */
export async function handoverCheck(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'records')
  const business = await requireBusiness(env), { timezone } = business, file = (await input.file('subscriptions', { maxBytes: 6_000_000 }))!
  let list: any
  try { list = JSON.parse(new TextDecoder().decode(file.bytes)) } catch { throw new NectarError('invalid_json_file', 400, { file: 'subscriptions' }) }
  insist(list?.object === 'list' && Array.isArray(list.data), 'not_a_stripe_list', 400, { file: 'subscriptions' })
  insist(list.has_more === false, 'capture_incomplete', 400, { file: 'subscriptions' })
  const here = new Map((await all(env, "SELECT s.*, c.name AS customer_name FROM nc_subscriptions s JOIN nc_customers c ON c.id = s.customer_id WHERE s.origin = 'import' AND s.created_by = 'import:stripe'")).map(row => [row.provider_ref, row]))
  const day = today(timezone, clockInstant(env)), both: Row[] = [], neither: Row[] = [], onlyInStripe: string[] = []
  let inNectar = 0, inStripe = 0
  for (const theirs of list.data as Row[]) {
    const ours = here.get(theirs.id)
    here.delete(theirs.id)
    const renews = theirs.current_period_end ?? Math.max(0, ...(theirs.items?.data ?? []).map((item: Row) => item.current_period_end ?? 0))
    const stop = theirs.ended_at ?? theirs.cancel_at ?? (theirs.cancel_at_period_end ? renews : null), stops = theirs.status === 'incomplete_expired' ? day : stop ? localDate(stop * 1000, timezone) : null
    if (!ours) { if (!stops) onlyInStripe.push(theirs.id); inStripe += stops ? 0 : 1; continue }
    const live = billsHere(ours), about = { stripe: theirs.id, subscription: ours.id, customer: ours.customer_name }
    if (live && (!stops || stops > addDays(ours.cutover_start, 1))) both.push({ ...about, cutover: ours.cutover_start, stripeStops: stops, do: 'Set it to cancel at the end of its current period in Stripe before the cutover date.' })
    else if (live && stops! < addDays(ours.cutover_start, -1)) neither.push({ ...about, cutover: ours.cutover_start, stripeStops: stops, do: theirs.status === 'canceled'
      ? `Stripe ended it on ${stops}${theirs.cancellation_details?.reason === 'payment_failed' ? ', because its payments failed' : ''}. If the customer no longer has the service, end it here before ${ours.cutover_start}, or Nectar bills it from that day. If they keep it, nobody bills the days between.`
      : `Nobody bills the service from ${stops} to ${ours.cutover_start}.` })
    else if (!live && stops && ours.billing_mode === 'live') neither.push({ ...about, cutover: null, stripeStops: stops, do: 'It stops in Stripe and was ended here before it started. If the customer is leaving, nothing is needed; if not, take back the cancellation in Stripe.' })
    else if (!live && stops && (!ours.end_date || ours.end_date > stops)) neither.push({ ...about, cutover: null, stripeStops: stops, do: 'It stops in Stripe and has not started here. If the customer is leaving, nothing is needed; if not, start it here.' })
    else if (live) inNectar++
    else if (!stops) inStripe++
  }
  // A list can leave canceled subscriptions out. One that has started here is then Nectar's; before its cutover, Stripe
  // should still serve it, so nobody may be billing it, or the list is not whole.
  for (const ours of here.values()) {
    const about = { stripe: ours.provider_ref, subscription: ours.id, customer: ours.customer_name, stripeStops: null }
    if (billsHere(ours) && ours.cutover_start <= addDays(day, 1)) inNectar++
    else if (billsHere(ours)) neither.push({ ...about, cutover: ours.cutover_start, do: `It is not in this list, but Stripe should bill it until ${ours.cutover_start}. Capture every subscription with status=all, then check again.` })
    else if (!ours.end_date || ours.end_date > day) neither.push({ ...about, cutover: null, do: 'It is not in this list and does not bill here. Capture every subscription with status=all, then check again.' })
  }
  const { report } = await howCustomersPay(env, business, await startedRows(env, business))
  return { asOf: day, clear: !both.length && !neither.length, billedByBoth: both, billedByNeither: neither, billedHere: inNectar, stillInStripe: inStripe, notMoved: onlyInStripe, howCustomersPay: report }
}
