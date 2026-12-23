// A customer who joined through a payment link gets an external id from Nectar.
// Once, a person can put the company's own id in its place, so that every tool
// and every later bill names one customer.
import type { Bindings } from '../auth.server'
import { actorLabel, requireCapability, type Actor } from './actor'
import { commit, guard, insist, newId, now, one, stmt, type Row } from './core'
import { EXTERNAL_ID, requireCustomer } from './customers'
import type { Input } from './input'

/** The id Nectar gives on a payment link: PL- and the signup's own id. */
const GIVEN = /^PL-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
export const hasGivenReference = (customer: Row) => GIVEN.test(customer.external_id)

export async function setCustomerReference(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'records')
  const customer = await requireCustomer(env, input.text('customer', { max: 100 })), reference = input.text('external_id', { max: 80 })
  insist(EXTERNAL_ID.test(reference), 'invalid_external_id')
  if (reference === customer.external_id) return { id: customer.id, external_id: reference }
  insist(hasGivenReference(customer), 'external_id_fixed', 409)
  insist(!await one(env, 'SELECT 1 FROM nc_customers WHERE external_id = ?', reference), 'external_id_in_use', 409)
  await commit(env, [
    guard(env, 'stale', 'EXISTS(SELECT 1 FROM nc_customers WHERE id = ? AND revision = ?)', customer.id, customer.revision),
    stmt(env, 'UPDATE nc_customers SET external_id = ?, revision = ?, updated_at = ? WHERE id = ?', reference, newId(), now(), customer.id),
  ], { actor: actorLabel(actor), action: 'customer.reference', subject: customer.id, detail: { from: customer.external_id, to: reference } })
  return { id: customer.id, external_id: reference }
}
