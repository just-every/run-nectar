// The change-over from Chargebee: what Nectar would have billed for the period
// Chargebee billed last, one owner decision for every subscription that agrees,
// and a second look that no subscription is billed by both or by neither.
// Each customer keeps its own currency, so every total is kept per currency.
import type { Bindings } from '../../auth.server'
import { actorLabel, requireMember, requireOwner, type Actor } from '../actor'
import { billingPeriodContaining } from '../billing-calendar'
import { requireBusiness } from '../business'
import { clockInstant } from '../clock'
import { all, commit, fingerprint, insist, readsTogether, type Row } from '../core'
import { addDays, today } from '../dates'
import { money } from '../decimal'
import { requireFreshFactor } from '../mfa'
import { captureDate, lineEnd } from './chargebee-invoice'
import { adoption, anchorOf, billsHere, BLOCKS_ISSUE, evidenceFor, shadowRows, termsOf } from './cutover'
import { chargebeeCustomerSource, chargebeeReference } from './sources'

type Evidence = Awaited<ReturnType<typeof evidenceFor>>
const sourceId = (ref: unknown) => chargebeeCustomerSource(ref)?.ref ?? String(ref)

/** Why a subscription cannot start here by the plan. An empty list means Nectar's bill equals Chargebee's. */
function holds(sub: Row, evidence: Evidence): string[] {
  const held: string[] = [], theirs = evidence.stripe, amount = (value: number) => money(value, sub.currency)
  const alone = 'the owner starts it on its own with subscription.adopt, cutover_start and acknowledge_unreconciled'
  if (sub.earliest <= sub.day) held.push(`Chargebee ${sub.earliest < sub.day ? 'has billed' : 'bills it'} again since this capture, which ends at ${sub.last_end}. If nothing from this import has started here, undo it, capture and import again. Otherwise ${alone}, with cutover_start set to its next renewal that Chargebee has not billed.`)
  if (!sub.last_start) held.push(sub.start_date > sub.day ? `It starts on ${sub.start_date} and Chargebee has not billed it yet, so there is no bill to compare. Compare the first bill with what was agreed; then ${alone}.`
    : 'No Chargebee invoice was captured for it, so its price cannot be proved.')
  else if (sub.trial_end && sub.trial_end > sub.last_start) { /* A trial has billed nothing yet: there is no amount to compare. */ }
  else if (!theirs?.found) held.push(theirs?.overlapping?.length > 1 ? `Chargebee billed its last period in ${theirs!.overlapping.length} invoices (${theirs!.overlapping.join(', ')}), as when seats are added during a period, so no single one can be compared. Compare the first bill with the subscription in Chargebee; then ${alone}.`
    : 'No captured Chargebee invoice covers exactly its last period.')
  else if (!theirs.reconciled) held.push(theirs.incumbentTaxCents !== evidence.compared?.rating.taxCents ? `Chargebee charged ${amount(theirs.incumbentTaxCents)} tax and Nectar would charge ${amount(evidence.compared!.rating.taxCents)}. Declare the tax you charge, exempt the customer if none is due, or leave it in Chargebee.`
    : `Chargebee billed ${amount(theirs.incumbentTotalCents)} and Nectar makes it ${amount(evidence.compared!.rating.totalCents)}: ${theirs.rows.filter((row: Row) => !row.matches).map((row: Row) => `${row.price} (${row.differences.join(', ')})`).join('; ')}. Compare the first bill with what was agreed; then ${alone}.`)
  if (sub.provider_schedule_ref) held.push(`Chargebee will change it later (${sub.provider_schedule_ref}), and that change did not move. Start it here on its own, then schedule the same change before that bill.`)
  for (const exception of evidence.next?.exceptions ?? []) if (BLOCKS_ISSUE.has(exception.code)) held.push(exception.message)
  return held
}

/** Reads every Chargebee subscription that arrived and decides, one by one, whether it can start here. Writes nothing. */
export async function chargebeeCheck(env: Bindings, actor: Actor) {
  requireMember(actor, 'read')
  const business = await requireBusiness(env), subs = (await shadowRows(env, actor)).filter(sub => sub.source === 'chargebee'), together = readsTogether(env)
  const ready: Row[] = [], held: Row[] = [], ending: Row[] = []
  for (let at = 0; at < subs.length; at += 100) await Promise.all(subs.slice(at, at + 100).map(async sub => {
    const about = { subscription: sub.id, revision: sub.revision, chargebee: sourceId(sub.provider_ref), customer: sub.customer_name, currency: sub.currency, lastBilledTo: sub.last_end }
    if (!sub.earliest) { ending.push({ ...about, ends: sub.end_date }); return }
    // The period before the start here is the one to prove; a later bill inside it, for added seats, starts part-way.
    const last = sub.last_start && billingPeriodContaining(anchorOf(sub), termsOf(sub), addDays(sub.earliest, -1)).start
    const evidence = await evidenceFor(together, business, { ...sub, last_start: last }), reasons = holds(sub, evidence), rating = evidence.next?.rating
    const row = { ...about, cutover: sub.earliest, firstInvoice: rating ? { due: evidence.due, subtotalCents: rating.subtotalCents, taxCents: rating.taxCents, totalCents: rating.totalCents, currency: sub.currency } : null,
      ...(sub.billing_email ? {} : { attention: 'No billing email: the invoice cannot be sent until one is added.' }) }
    if (reasons.length) held.push({ ...row, reasons })
    else ready.push(row)
  }))
  for (const rows of [ready, held, ending]) rows.sort((a, b) => String(a.cutover ?? a.ends).localeCompare(String(b.cutover ?? b.ends)) || a.subscription.localeCompare(b.subscription))
  const firstInvoices: Record<string, Record<string, { subscriptions: number; totalCents: number }>> = {}
  for (const row of ready) if (row.firstInvoice) {
    const total = (firstInvoices[row.firstInvoice.due.slice(0, 7)] ??= {})[row.currency] ??= { subscriptions: 0, totalCents: 0 }
    total.subscriptions++; total.totalCents += row.firstInvoice.totalCents
  }
  const [customers, subscriptions, documents, open] = await Promise.all([
    all(together, "SELECT COUNT(*) AS n FROM nc_customers WHERE origin = 'import' AND provider_ref LIKE 'chargebee:%'"),
    all(together, "SELECT billing_mode AS mode, COUNT(*) AS n FROM nc_subscriptions WHERE created_by = 'import:chargebee' GROUP BY billing_mode"),
    all(together, "SELECT status, UPPER(currency) AS currency, COUNT(*) AS n, SUM(total_cents) AS totalCents, SUM(paid_cents) AS paidCents, SUM(remaining_cents) AS remainingCents FROM nc_incumbent_invoices WHERE provider = 'chargebee' AND document_kind = 'invoice' GROUP BY 1, 2 ORDER BY 1, 2"),
    all(together, "SELECT i.number, c.name AS customer, UPPER(i.currency) AS currency, i.remaining_cents AS remainingCents, i.issue_date AS issued, i.due_date AS due FROM nc_incumbent_invoices i JOIN nc_customers c ON c.id = i.customer_id WHERE i.provider = 'chargebee' AND i.document_kind = 'invoice' AND i.status = 'open' AND i.remaining_cents > 0 ORDER BY i.issue_date, i.id"),
  ])
  return {
    source: 'chargebee' as const, asOf: today(business.timezone, clockInstant(env)),
    plan: await fingerprint(ready.map(row => [row.subscription, row.revision, row.cutover, row.firstInvoice?.totalCents ?? null])),
    summary: { ready: ready.length, held: held.length, endingInChargebee: ending.length, firstInvoices },
    arrived: { customers: customers[0].n, subscriptions, documents },
    staysInChargebee: { openInvoices: open },
    ready, held, ending,
    next: ready.length ? 'The owner starts every ready subscription with subscription.adopt and this plan. The same day, in Chargebee, cancel each one at the end of its term, before its cutover date. Then send a fresh subscriptions list to shadow.handover. Credit named in the import preview does not move: grant it here with balance.prepare before that customer’s next bill.' : 'Resolve what is held, then check again.',
  }
}

/** The owner starts every subscription the check found ready, by its plan. */
export async function adoptChargebeePlan(env: Bindings, actor: Actor, plan: string) {
  requireOwner(actor)
  await requireFreshFactor(env, actor)
  const check = await chargebeeCheck(env, actor)
  insist(check.ready.length, 'nothing_ready_to_adopt', 409)
  insist(check.plan === plan, 'cutover_plan_changed', 409, { plan: check.plan, summary: check.summary })
  await commit(env, check.ready.flatMap(row => adoption(env, { id: row.subscription, revision: row.revision }, row.cutover)),
    check.ready.map(row => ({ actor: actorLabel(actor), action: 'subscription.adopt', subject: row.subscription, detail: { cutover: row.cutover, lastBilledByChargebee: row.lastBilledTo, reconciled: true, plan } })))
  return { adopted: check.ready.length, firstInvoices: check.summary.firstInvoices, stopInChargebee: check.ready.map(row => ({ chargebee: row.chargebee, customer: row.customer, before: row.cutover })) }
}

/** Reads a fresh Chargebee subscription list against what is live here: who both would bill, and who neither would. Writes nothing. */
export async function chargebeeHandover(env: Bindings, actor: Actor, list: Row, site: string) {
  requireMember(actor, 'records')
  const { timezone } = await requireBusiness(env), theirs = (list.list as Row[]).map(entry => entry?.subscription as Row)
  insist(theirs.every(row => typeof row?.id === 'string'), 'not_a_chargebee_list', 400, { file: 'subscriptions' })
  insist((list.next_offset == null || list.next_offset === '') && list.has_more !== true, 'capture_incomplete', 400, { file: 'subscriptions' })
  const imported = await all(env, "SELECT s.*, c.name AS customer_name FROM nc_subscriptions s JOIN nc_customers c ON c.id = s.customer_id WHERE s.created_by = 'import:chargebee'")
  const sites = [...new Set(imported.map(row => chargebeeCustomerSource(row.provider_ref)?.site))]
  insist(site || sites.length < 2, 'chargebee_site_required', 400, { sites })
  const here = new Map(imported.map(row => [row.provider_ref, row])), day = today(timezone, clockInstant(env))
  const both: Row[] = [], neither: Row[] = [], notMoved: string[] = []
  let billedHere = 0, stillInChargebee = 0
  for (const sub of theirs) {
    const ref = chargebeeReference(site || sites[0] || '', sub.id), ours = here.get(ref)
    here.delete(ref)
    const stops = sub.status === 'cancelled' ? captureDate(sub.cancelled_at, timezone) ?? day : sub.status === 'non_renewing' ? lineEnd(sub.current_term_end ?? sub.cancelled_at, timezone) : null
    if (!ours) { if (!stops) { notMoved.push(sub.id); stillInChargebee++ } continue }
    const live = billsHere(ours), about = { chargebee: sub.id, subscription: ours.id, customer: ours.customer_name, cutover: live ? ours.cutover_start : null, chargebeeStops: stops }
    if (live && (!stops || stops > addDays(ours.cutover_start, 1))) both.push({ ...about, do: 'Cancel it in Chargebee at the end of its current term, before the cutover date.' })
    else if (live && stops! < addDays(ours.cutover_start, -1)) neither.push({ ...about, do: `Nobody bills the service from ${stops} to ${ours.cutover_start}.` })
    else if (!live && stops && ours.billing_mode === 'live') neither.push({ ...about, do: 'It stops in Chargebee and was ended here before it started. If the customer is leaving, nothing is needed; if not, take back the cancellation in Chargebee.' })
    else if (!live && stops && (!ours.end_date || ours.end_date > stops)) neither.push({ ...about, do: 'It stops in Chargebee and has not started here. If the customer is leaving, nothing is needed; if not, start it here.' })
    else if (live) billedHere++
    else if (!stops) stillInChargebee++
  }
  for (const ours of here.values()) {
    if (billsHere(ours)) billedHere++
    else if (!ours.end_date || ours.end_date > day) neither.push({ chargebee: sourceId(ours.provider_ref), subscription: ours.id, customer: ours.customer_name, cutover: null, chargebeeStops: null, do: 'It is not in this list and does not bill here. Capture every page of subscriptions, then check again.' })
  }
  return { source: 'chargebee' as const, asOf: day, clear: !both.length && !neither.length, billedByBoth: both, billedByNeither: neither, billedHere, stillInChargebee, notMoved }
}
