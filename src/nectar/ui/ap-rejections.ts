import type { Bindings } from '../../auth.server'
import { can, type Actor } from '../actor'
import { apRejection } from '../ap-rejections'
import { accountContactHold, collectionHold } from '../cadence-holds'
import { requireBusiness } from '../business'
import { clockInstant } from '../clock'
import { all, one, type Row } from '../core'
import { today } from '../dates'
import { field, form, h, hidden, select } from './html'

export async function apRejectionSection(env: Bindings, actor: Actor, invoice: Row, citedId: string | null) {
  if (invoice.status !== 'issued' || invoice.retainedFinancial || (!can(actor, 'read') && !can(actor, 'receivables'))) return ''
  const finance = actor.role === 'owner' || actor.role === 'finance'
  const rejection = await apRejection(env, invoice.customer_id, invoice.id)
  const cited = citedId !== null && citedId !== rejection?.id ? await apRejection(env, invoice.customer_id, invoice.id, citedId) : null
  if (!finance && !rejection) return ''
  const business = await requireBusiness(env)
  const overdue = invoice.balanceCents > 0 && invoice.due_date < today(business.timezone, clockInstant(env))
  if (!overdue && !rejection) return ''
  const canRecord = finance && overdue && !!await one(env, "SELECT id FROM nc_customers WHERE id=? AND status='active' AND currency=? AND erased_at IS NULL AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=nc_customers.id)", invoice.customer_id, invoice.currency)
  const contacts = canRecord ? await all(env, 'SELECT id,name,email FROM nc_contacts WHERE customer_id=? ORDER BY name,id', invoice.customer_id) : []
  const canDraft = rejection && canRecord && can(actor, 'read') && can(actor, 'propose')
    && !(await accountContactHold(env, invoice.customer_id)).held && !['promise', 'money_held'].includes((await collectionHold(env, invoice.id)).hold ?? '')
  const target = `/app/invoices/${invoice.id}`
  return h`<section class="card" id="ap-rejection"><h2>Accounts payable rejection</h2>
    ${cited ? h`<p>Earlier missing purchase order rejection · Reference ${cited.reference} · Contact ${cited.email}</p>` : ''}
    ${rejection ? h`<p>Missing purchase order · Reference ${rejection.reference} · Contact ${rejection.email}</p>` : ''}
    ${canRecord ? contacts.length ? form('collection.ap.rejection.record', target, h`${hidden('invoice', invoice.id)}
      ${select('Accounts payable contact', 'contact', contacts.map(contact => ({ value: contact.id, label: `${contact.name} · ${contact.email}` })), rejection?.contact_id)}
      ${field('Rejection reference', 'reference', { value: rejection?.reference, hint: 'Enter the reference from the AP message or portal.' })}`, rejection ? 'Update missing-PO rejection' : 'Record missing-PO rejection', { layout: 'columns' })
      : h`<p><a href="/app/customers/${invoice.customer_id}">Add a customer contact</a> to record the missing-PO rejection.</p>` : ''}
    ${canDraft ? form('proposal.create', '/app/proposals/{id}', h`${hidden('kind', 'collection')}
      ${hidden('title', `Request purchase order for invoice ${invoice.number}`)}
      ${hidden('payload', JSON.stringify({ customer: invoice.customer_id, invoice: invoice.id }))}`, 'Prepare purchase order request')
      : rejection && finance ? h`<p>A purchase order request is currently unavailable.</p>` : ''}
  </section>`
}
