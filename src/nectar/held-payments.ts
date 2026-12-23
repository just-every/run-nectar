// Money a customer sent that no bill has taken yet, such as a bill paid twice.
import type { Bindings } from '../auth.server'
import { requireRead, type Actor } from './actor'
import { all } from './core'
import { UNALLOCATED_SQL } from './receivables'

export interface HeldPayment { id: string; customer_id: string; customer_name: string; received_on: string; reference: string; currency: string; unallocated_cents: number }

export async function heldPayments(env: Bindings, actor: Actor) {
  requireRead(actor, 'payments')
  return await all<HeldPayment>(env, `SELECT p.id, p.customer_id, c.name AS customer_name, p.received_on, p.reference, p.currency, ${UNALLOCATED_SQL} AS unallocated_cents
    FROM nc_payments p JOIN nc_customers c ON c.id = p.customer_id WHERE ${UNALLOCATED_SQL} > 0 ORDER BY p.received_on, p.id`)
}
