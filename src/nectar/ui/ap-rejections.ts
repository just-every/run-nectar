import type { Bindings } from '../../auth.server'
import { can, type Actor } from '../actor'
import { apRejection } from '../ap-rejections'
import { accountContactHold, collectionHold } from '../cadence-holds'
import { requireBusiness } from '../business'
import { clockInstant } from '../clock'
import { all, type Row } from '../core'
import { today } from '../dates'
import { field, form, h, hidden, select } from './html'

export async function apRejectionSection(env: Bindings, actor: Actor, invoice: Row) {
  if (invoice.status !== 'issued' || invoice.retainedFinancial || (!can(actor, 'read') && !can(actor, 'receivables'))) return ''
  const finance = actor.role === 'owner' || actor.role === 'finance'
  const rejection = await apRejection(env, invoice.customer_id, invoice.id)
  if (!finance && !rejection) return ''
  const business = await requireBusiness(env)
  const overdue = invoice.balanceCents > 0 && invoice.due_date < today(business.timezone, clockInstant(env))
  if (!overdue && !rejection) return ''
  const contacts = finance && overdue ? await all(env, 'SELECT id,name,email FROM nc_contacts WHERE customer_id=? ORDER BY name,id', invoice.customer_id) : []
  const canDraft = rejection && overdue && can(actor, 'read') && can(actor, 'propose')
    && !(await accountContactHold(env, invoice.customer_id)).held && !(await collectionHold(env, invoice.id)).paused
  const target = `/app/invoices/${invoice.id}`
  return h`<section class="card" id="ap-rejection"><h2>Accounts payable rejection</h2>
    ${rejection ? h`<p>Missing purchase order · Reference ${rejection.reference} · Contact ${rejection.email}</p>` : ''}
    ${finance && overdue ? contacts.length ? form('collection.ap.rejection.record', target, h`${hidden('invoice', invoice.id)}
      ${select('Accounts payable contact', 'contact', contacts.map(contact => ({ value: contact.id, label: `${contact.name} · ${contact.email}` })), rejection?.contact_id)}
      ${field('Rejection reference', 'reference', { value: rejection?.reference, hint: 'Enter the reference from the AP message or portal.' })}`, rejection ? 'Update missing-PO rejection' : 'Record missing-PO rejection', { layout: 'columns' })
      : h`<p><a href="/app/customers/${invoice.customer_id}">Add a customer contact</a> to record the missing-PO rejection.</p>` : ''}
    ${canDraft ? form('proposal.create', '/app/proposals/{id}', h`${hidden('kind', 'collection')}
      ${hidden('title', `Request purchase order for invoice ${invoice.number}`)}
      ${hidden('payload', JSON.stringify({ customer: invoice.customer_id, invoice: invoice.id }))}`, 'Prepare purchase order request')
      : rejection && finance ? h`<p>A purchase order request is currently unavailable.</p>` : ''}
  </section>`
}
