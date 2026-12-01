// Existing card/form vocabulary; notes travel with their customer and record.
import type { Bindings } from '../../auth.server'
import { can, canRead, type Actor } from '../actor'
import { formatInstant } from '../dates'
import { customerNotes } from '../note-records'
import { requireBusiness } from '../business'
import { payments } from '../receivables'
import { noteMembers } from '../notes'
import { area, check, form, h, hidden } from './html'

export async function notesSection(env: Bindings, actor: Actor, customer: string, kind: 'customer' | 'invoice' | 'dispute', record: string, returnTo: string) {
  const rows = (await customerNotes(env, customer, actor)).filter(n => kind === 'customer' || (n.kind === kind && n.record_id === record))
  const writable = actor.kind === 'member' && (can(actor, 'records') || can(actor, 'notes'))
  // Each editor offers only colleagues who can read that record (GOV-001).
  const business = await requireBusiness(env)
  const paymentRows = kind === 'customer' && writable && canRead(actor, 'invoices') && canRead(actor, 'payments') ? await payments(env, actor, customer) : []
  const recipients = writable ? await noteMembers(env, actor, kind) : []
  const paymentRecipients = paymentRows.length ? await noteMembers(env, actor, 'payment') : []
  const editor = (targetKind: string, target: string, mentionable: typeof recipients) => form('note.add', returnTo, h`${hidden('kind',targetKind)}${hidden('record',target)}${area('Note','body','',true,3)}
    ${mentionable.length ? h`<fieldset><legend>@-mention colleagues (email notification)</legend>${mentionable.map(m => check(`${m.name} (${m.email})`,'mention',{ value:m.id }))}</fieldset>` : ''}`, 'Add note', { secondary:true })
  const heading = kind === 'dispute' ? `dispute-notes-${record}` : 'notes'
  return h`<section class="card" aria-labelledby="${heading}"><h2 id="${heading}">${kind === 'dispute' ? 'Internal dispute notes' : 'Notes'}</h2><p class="hint">Notes are dated and kept unchanged. Add a follow-up to correct or update one.</p>
    ${rows.length ? rows.map(n => h`<article class="change"><h3>${n.record_label}</h3><p class="hint">${n.author} · ${formatInstant(n.created_at,business.timezone)}</p><pre class="message">${n.body}</pre>
      ${n.mentions.length ? h`<ul>${n.mentions.map((m: any) => h`<li>@${m.email}: ${m.status === 'accepted' ? 'Email accepted by provider' : m.status === 'suppressed' ? 'Email suppressed in local development' : `Email ${m.status}`}</li>`)}</ul>` : ''}</article>`) : h`<p class="empty">No notes yet.</p>`}
    ${writable ? editor(kind,record,recipients) : ''}
    ${paymentRows.map(p => h`<details><summary>Add a note to payment ${p.reference}</summary>${editor('payment',p.id,paymentRecipients)}</details>`)}</section>`
}
