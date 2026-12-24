// After the start here: a fresh subscriptions list from the previous biller, read against what bills here.
// Nobody may be billed by both, or by neither.
import type { Bindings } from '../../auth.server'
import { requireMember, type Actor } from '../actor'
import { requireBusiness } from '../business'
import { clockInstant } from '../clock'
import { all, type Row } from '../core'
import { addDays, today } from '../dates'
import type { Input } from '../input'
import { startedRows, WHOLE_LIST } from './cutover'
import { howCustomersPay } from './first-payment'
import { readHandoverList } from './handover-list'
import { importedBySource, moveSourceName, theirReference } from './sources'

/** Started here, and not ended on or before the day it would have started. */
const billsHere = (sub: Row) => sub.billing_mode === 'live' && !(sub.end_date && sub.end_date <= sub.cutover_start)
/** Sold, but not begun: nothing was agreed before the day it starts here, so there is no gap before it. */
const notBegun = (sub: Row) => sub.start_date >= sub.cutover_start

/** Who both would bill, and who neither would. Writes nothing. */
export async function handoverCheck(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'records')
  const business = await requireBusiness(env), day = today(business.timezone, clockInstant(env))
  const { source, site, list } = await readHandoverList(env, input, day, business.timezone), biller = moveSourceName(source)
  const mine = await all(env, "SELECT s.*, c.name AS customer_name FROM nc_subscriptions s JOIN nc_customers c ON c.id = s.customer_id WHERE s.origin = 'import' AND s.created_by = ?", importedBySource(source))
  // One Chargebee list covers one site; the subscriptions of another site need their own list.
  const here = new Map(mine.filter(row => !site || String(row.provider_ref).startsWith(`chargebee:${site}:`)).map(row => [row.provider_ref, row]))
  const both: Row[] = [], neither: Row[] = [], notMoved: string[] = []
  let inNectar = 0, there = 0
  for (const { id, ref, stops, ended, unpaid } of list) {
    const ours = here.get(ref)
    here.delete(ref)
    if (!ours) { if (!stops) { notMoved.push(id); there++ } continue }
    const live = billsHere(ours), row = { [source]: id, subscription: ours.id, customer: ours.customer_name, cutover: live ? ours.cutover_start : null, [`${source}Stops`]: stops }
    if (live && (!stops || stops > addDays(ours.cutover_start, 1))) both.push({ ...row, do: source === 'stripe'
      ? `Nectar starts on ${ours.cutover_start}. Stripe shows no stop by then. Keep automatic billing and charges paused on both sides. Check schedules and resume dates, then compare both histories for payments, refunds, credits and disputes. Confirm which side will bill each period before resuming.`
      : ours.cutover_start > day ? `Set it to cancel at the end of its current period in ${biller} before the cutover date.`
      : `It started here on ${ours.cutover_start} and still runs in ${biller}. First compare what each side billed and was paid since then. Then end it on one side only, and give back once what was paid twice.` })
    else if (live && notBegun(ours)) inNectar++
    else if (live && stops! < addDays(ours.cutover_start, -1)) neither.push({ ...row, do: ended
      ? `${biller} ended it on ${stops}${unpaid ? ', because its payments failed' : ''}. If the customer no longer has the service, end it here before ${ours.cutover_start}, or Nectar bills it from that day. If they keep it, nobody bills the days between.`
      : `Nobody bills the service from ${stops} to ${ours.cutover_start}.` })
    else if (!live && stops && ours.billing_mode === 'live') neither.push({ ...row, do: `It stops in ${biller} and was ended here before it started. If the customer is leaving, nothing is needed; if not, take back the cancellation in ${biller}.` })
    else if (!live && stops && (!ours.end_date || ours.end_date > stops)) neither.push({ ...row, do: `It stops in ${biller} and has not started here. If the customer is leaving, nothing is needed; if not, start it here.` })
    else if (live) inNectar++
    else if (!stops) there++
  }
  // A list can leave canceled subscriptions out. One that has started here is then Nectar's; before its cutover, the
  // previous biller should still serve it, so nobody may be billing it, or the list is not whole.
  for (const ours of here.values()) {
    const live = billsHere(ours), row = { [source]: theirReference(source, ours.provider_ref), subscription: ours.id, customer: ours.customer_name, cutover: live ? ours.cutover_start : null, [`${source}Stops`]: null }
    const again = `Take ${WHOLE_LIST[source]}, then check again.`
    if (live && (ours.cutover_start <= addDays(day, 1) || notBegun(ours))) inNectar++
    else if (live) neither.push({ ...row, do: `It is not in this list, but ${biller} should bill it until ${ours.cutover_start}. ${again}` })
    else if (!ours.end_date || ours.end_date > day) neither.push({ ...row, do: `It is not in this list and does not bill here. ${again}` })
  }
  const { report } = await howCustomersPay(env, business, await startedRows(env, business, source))
  return { source, asOf: day, clear: !both.length && !neither.length, billedByBoth: both, billedByNeither: neither, billedHere: inNectar, stillThere: there, [`stillIn${biller}`]: there, notMoved, howCustomersPay: report }
}
