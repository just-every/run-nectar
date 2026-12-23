// What the previous biller must still stop: every subscription started here whose first period has not begun.
// Nectar cannot see the previous biller, so each stays listed until its date, stopped there or not.
import type { Bindings } from '../../auth.server'
import { requireMember, type Actor } from '../actor'
import { requireBusiness } from '../business'
import { clockInstant } from '../clock'
import { all } from '../core'
import { today } from '../dates'
import { moveSourceName, sourceOfRecord } from './sources'

export async function stopList(env: Bindings, actor: Actor) {
  requireMember(actor, 'read')
  const day = today((await requireBusiness(env)).timezone, clockInstant(env))
  return (await all(env, `SELECT s.provider_ref, s.cutover_start, s.created_by, c.name FROM nc_subscriptions s JOIN nc_customers c ON c.id = s.customer_id
    WHERE s.origin = 'import' AND s.billing_mode = 'live' AND s.cutover_start >= ? AND (s.end_date IS NULL OR s.end_date > s.cutover_start) ORDER BY s.cutover_start, c.name`, day))
    .map(row => ({ customer: row.name as string, biller: moveSourceName(sourceOfRecord(row.created_by)), reference: row.provider_ref as string, before: row.cutover_start as string }))
}
