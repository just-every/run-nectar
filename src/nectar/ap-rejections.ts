import type { Bindings } from '../auth.server'
import { actorLabel, requireMember, type Actor } from './actor'
import { requireBusiness } from './business'
import { activeFinanceGuard, cadenceSourceGuard, cadenceSourceSequence } from './cadence-policy'
import { clockInstant } from './clock'
import { commit, insist, newId, one, stmt } from './core'
import { assertSameCurrency } from './currency'
import { today } from './dates'
import type { Input } from './input'
import { issuedInvoice } from './receivables'

interface ApRejection {
  id: string
  reference: string
  recorded_at: number
  contact_id: string
  email: string
  revision: number
}

export function apRejection(env: Bindings, customer: string, invoice: string, rejection: string | null = null) {
  return one<ApRejection>(env, `SELECT r.id,r.reference,r.recorded_at,r.contact_id,r.revision,p.email
    FROM nc_ap_rejections r JOIN nc_invoices i ON i.id=r.invoice_id
    JOIN nc_contacts p ON p.id=r.contact_id AND p.customer_id=i.customer_id
    WHERE i.customer_id=? AND i.id=? AND (? IS NULL OR r.id=?)
    ORDER BY r.revision DESC LIMIT 1`, customer, invoice, rejection, rejection)
}

export async function recordApRejection(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'receivables')
  insist(actor.role === 'owner' || actor.role === 'finance', 'forbidden', 403)
  input.only(['invoice', 'contact', 'reference', 'returnTo'])
  const seq = await cadenceSourceSequence(env)
  const invoice = await issuedInvoice(env, input.text('invoice', { max: 100 }))
  const customer = await one(env, "SELECT id,currency FROM nc_customers WHERE id=? AND status='active' AND erased_at IS NULL AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=nc_customers.id)", invoice.customer_id)
  insist(customer, 'customer_not_found', 404)
  assertSameCurrency(customer.currency, invoice.currency)
  const instant = clockInstant(env)
  const business = await requireBusiness(env)
  insist(invoice.due_date < today(business.timezone, instant) && invoice.balance_cents > 0, 'nothing_overdue', 409)
  const contact = await one(env, 'SELECT id FROM nc_contacts WHERE id=? AND customer_id=?', input.text('contact', { max: 100 }), customer.id)
  insist(contact, 'contact_not_found', 404)
  const reference = input.text('reference', { max: 200 })
  const prior = await apRejection(env, customer.id, invoice.id)
  if (prior && prior.contact_id === contact.id && prior.reference === reference) {
    insist(await cadenceSourceSequence(env) === seq, 'cadence_source_changed', 409)
    return { id: invoice.id, rejection: prior.id }
  }
  const id = newId()
  await commit(env, [activeFinanceGuard(env, actor), cadenceSourceGuard(env, seq),
    stmt(env, 'INSERT INTO nc_ap_rejections (id,invoice_id,revision,contact_id,reference,recorded_at) VALUES (?,?,?,?,?,?)',
      id, invoice.id, (prior?.revision ?? 0) + 1, contact.id, reference, instant)],
  { actor: actorLabel(actor), action: 'collection.ap.rejection.record', subject: invoice.id, detail: { rejection: id, contact: contact.id, reference } })
  return { id: invoice.id, rejection: id }
}
