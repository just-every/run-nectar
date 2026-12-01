import type { Bindings } from '../auth.server'
import { actorLabel, requireMember, type Actor } from './actor'
import { requireBusiness } from './business'
import { activeFinanceGuard, cadenceSourceGuard, cadenceSourceSequence } from './cadence-policy'
import { clockInstant } from './clock'
import { commit, insist, newId, one, stmt } from './core'
import { today } from './dates'
import type { Input } from './input'
import { issuedInvoice } from './receivables'

interface ApRejection {
  id: string
  reference: string
  recorded_at: number
  contact_id: string
  email: string
}

export function apRejection(env: Bindings, customer: string, invoice: string) {
  return one<ApRejection>(env, `SELECT r.id,r.reference,r.recorded_at,r.contact_id,p.email
    FROM nc_ap_rejections r JOIN nc_invoices i ON i.id=r.invoice_id
    JOIN nc_contacts p ON p.id=r.contact_id AND p.customer_id=i.customer_id
    WHERE i.customer_id=? AND i.id=?`, customer, invoice)
}

export async function recordApRejection(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'receivables')
  insist(actor.role === 'owner' || actor.role === 'finance', 'forbidden', 403)
  input.only(['invoice', 'contact', 'reference', 'returnTo'])
  const seq = await cadenceSourceSequence(env)
  const invoice = await issuedInvoice(env, input.text('invoice', { max: 100 }))
  const customer = await one(env, "SELECT id FROM nc_customers WHERE id=? AND status='active' AND erased_at IS NULL AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=nc_customers.id)", invoice.customer_id)
  insist(customer, 'customer_not_found', 404)
  const instant = clockInstant(env)
  const business = await requireBusiness(env)
  insist(invoice.due_date < today(business.timezone, instant) && invoice.balance_cents > 0, 'nothing_overdue', 409)
  const contact = await one(env, 'SELECT id FROM nc_contacts WHERE id=? AND customer_id=?', input.text('contact', { max: 100 }), customer.id)
  insist(contact, 'contact_not_found', 404)
  const reference = input.text('reference', { max: 200 })
  const id = newId()
  await commit(env, [activeFinanceGuard(env, actor), cadenceSourceGuard(env, seq),
    stmt(env, `INSERT INTO nc_ap_rejections (invoice_id,id,contact_id,reference,recorded_at) VALUES (?,?,?,?,?)
      ON CONFLICT(invoice_id) DO UPDATE SET id=excluded.id,contact_id=excluded.contact_id,reference=excluded.reference,recorded_at=excluded.recorded_at`,
    invoice.id, id, contact.id, reference, instant)],
  { actor: actorLabel(actor), action: 'collection.ap.rejection.record', subject: invoice.id, detail: { rejection: id, contact: contact.id, reference } })
  return { id: invoice.id, rejection: id }
}
