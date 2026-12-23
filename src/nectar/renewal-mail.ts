// One email about a term, with a fresh link that ends it in one confirmation.
// The link in the newest email is the one that works.
import type { Bindings } from '../auth.server'
import { operatorMail } from '../mail.server.mjs'
import { commit, guard, NectarError, newId, now, one, stmt, type Row } from './core'
import { newCancellationLink } from './renewal-terms'
import { esc } from './ui/html'

/** Notices of a term's own cycles count from 0. These two belong to its signup, and each is sent once. */
export const SIGNUP_CYCLE = -1, TRIAL_CYCLE = -2

export interface TermMail {
  cycle: number; dueDate: string; forDate: string; day: string; snapshot: unknown
  customer: Row; subject: string; text: (link: string) => string
}

/** Reserved before it is sent and never sent again: a lost answer may mean it arrived. */
export async function sendTermMail(env: Bindings, term: Row, message: TermMail) {
  const id = newId(), link = await newCancellationLink(env, term), { cycle, dueDate, forDate, customer } = message
  try {
    await commit(env, [guard(env, 'stale', "EXISTS(SELECT 1 FROM nc_renewal_terms WHERE id=? AND revision=? AND status='active' AND cancelled_at IS NULL) AND NOT EXISTS(SELECT 1 FROM nc_renewal_notices WHERE term_id=? AND cycle=?)", term.id, term.revision, term.id, cycle),
      stmt(env, "INSERT INTO nc_renewal_notices(id,term_id,cycle,due_date,renewal_date,recipient,snapshot_json,status,created_at) VALUES(?,?,?,?,?,?,?,'unconfirmed',?)", id, term.id, cycle, dueDate, forDate, customer.billing_email, JSON.stringify(message.snapshot), now()),
      stmt(env, 'UPDATE nc_renewal_terms SET token_hash=? WHERE id=?', link.hash, term.id)],
    { actor: 'system:renewals', action: 'renewal.notice.reserve', subject: id, detail: { term: term.id, cycle, scheduledDate: dueDate, actualDate: message.day } })
  } catch (error) { if (error instanceof NectarError && error.status === 409) return; throw error }
  let status = 'not_configured', provider: string | null = null
  const mail = operatorMail(env)
  const eligible = await one(env, "SELECT 1 FROM nc_renewal_terms WHERE id=? AND revision=? AND token_hash=? AND status='active' AND cancelled_at IS NULL", term.id, term.revision, link.hash)
  if (!eligible) status = 'suppressed'
  if (eligible && mail && env.MAIL_FROM && customer.billing_email) {
    const text = message.text(link.url)
    status = 'unconfirmed'
    try {
      const result = await mail.send({ deliveryId: `renewal-${id}`, from: env.MAIL_FROM, to: [customer.billing_email], subject: message.subject, text, html: `<p>${esc(text).replaceAll('\n', '<br>')}</p>`, headers: { 'Auto-Submitted': 'auto-generated' } })
      status = result.status === 'development' ? 'not_configured' : result.status
      provider = result.providerMessageId ?? null
    } catch { status = 'unconfirmed' }
  }
  await commit(env, [stmt(env, 'UPDATE nc_renewal_notices SET status=?,provider_ref=? WHERE id=?', status, provider, id)], { actor: 'system:renewals', action: 'renewal.notice.outcome', subject: id, detail: { status, provider } })
}
