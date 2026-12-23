// A person who said they never asked for this company's mail gets none of it, bills included. The bill stays open, so the
// company hears it as a follow-up, in the list that also holds bounced mail.
import type { Bindings } from '../auth.server'
import { clockInstant } from './clock'
import { newId, one, stmt } from './core'
import { today } from './dates'
import { DID_NOT_ASK } from './invoice-delivery-status'

/** The follow-up for one invoice, when `code` is that answer. It belongs in the transaction that records the outcome. */
export async function didNotAskTask(env: Bindings, invoice: string, code: string | undefined, by: string) {
  if (code !== DID_NOT_ASK) return []
  const { timezone } = (await one<{ timezone: string }>(env, 'SELECT timezone FROM nc_business WHERE singleton=1'))!, at = clockInstant(env)
  return [stmt(env, `INSERT INTO nc_tasks(id,customer_id,invoice_id,title,due_date,status,created_by,created_at)
    SELECT ?1,i.customer_id,i.id,'Find who should receive '||i.number||': this person said they did not ask for your mail',?2,'open',?3,?4
    FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id WHERE i.id=?5 AND c.erased_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM nc_tasks WHERE invoice_id=i.id AND status='open' AND title LIKE 'Find who should receive %')`, newId(), today(timezone, at), by, at, invoice)]
}
