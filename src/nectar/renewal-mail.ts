// One email about a term, with a fresh link that ends it in one confirmation.
// Every mailed link keeps working while the term runs: a customer may press the
// one in an older email. Only a link the owner issues by hand ends them.
import type { Bindings } from '../auth.server'
import { clockInstant } from './clock'
import { commit, guard, NectarError, newId, now, one, stmt, type Row } from './core'
import { mailOnHold } from './invoice-delivery'
import { customerMail, mailRetryAt, type CustomerMail } from './mail-kinds'
import { newCancellationLink } from './renewal-terms'
import { esc } from './ui/html'

/** Notices of a term's own cycles count from 0. These two belong to its signup, and each is sent once. */
export const SIGNUP_CYCLE = -1, TRIAL_CYCLE = -2

export interface TermMail {
  kind: CustomerMail; cycle: number; dueDate: string; forDate: string; day: string; snapshot: Record<string, unknown>
  customer: Row; subject: string; text: (link: string) => string
}

/** Whether this mail still has to go: never reserved, or put off by the relay until a time that has come. */
export async function termMailDue(env: Bindings, term: string, cycle: number) {
  const earlier = await one(env, 'SELECT status,retry_at FROM nc_renewal_notices WHERE term_id=? AND cycle=?', term, cycle)
  return !earlier || earlier.status === 'waiting' && earlier.retry_at <= clockInstant(env) && !await mailOnHold(env)
}

/** Reserved before it is sent, and sent again only when the relay said it did not go: a lost answer may mean it arrived. */
export async function sendTermMail(env: Bindings, term: Row, message: TermMail) {
  const { cycle, dueDate, forDate, customer } = message, instant = clockInstant(env)
  const waiting = await one(env, "SELECT id FROM nc_renewal_notices WHERE term_id=? AND cycle=? AND status='waiting'", term.id, cycle)
  const id = waiting?.id ?? newId(), link = await newCancellationLink(env, term), before = (await one(env, 'SELECT token_hash FROM nc_renewal_terms WHERE id=?', term.id))?.token_hash
  const snapshot = JSON.stringify({ ...message.snapshot, links: [link.hash, ...(before ? [before] : [])] })
  try {
    await commit(env, [guard(env, 'stale', "EXISTS(SELECT 1 FROM nc_renewal_terms WHERE id=? AND revision=? AND status='active' AND cancelled_at IS NULL) AND NOT EXISTS(SELECT 1 FROM nc_renewal_notices WHERE term_id=? AND cycle=? AND status<>'waiting')", term.id, term.revision, term.id, cycle),
      waiting ? stmt(env, "UPDATE nc_renewal_notices SET recipient=?,snapshot_json=?,status='unconfirmed',retry_at=NULL WHERE id=?", customer.billing_email, snapshot, id)
        : stmt(env, "INSERT INTO nc_renewal_notices(id,term_id,cycle,due_date,renewal_date,recipient,snapshot_json,status,created_at) VALUES(?,?,?,?,?,?,?,'unconfirmed',?)", id, term.id, cycle, dueDate, forDate, customer.billing_email, snapshot, now()),
      stmt(env, 'UPDATE nc_renewal_terms SET token_hash=? WHERE id=?', link.hash, term.id)],
    { actor: 'system:renewals', action: 'renewal.notice.reserve', subject: id, detail: { term: term.id, cycle, scheduledDate: dueDate, actualDate: message.day } })
  } catch (error) { if (error instanceof NectarError && error.status === 409) return; throw error }
  let status = 'not_configured', provider: string | null = null, retryAt: number | null = null
  const mail = customerMail(env, message.kind)
  const eligible = await one(env, "SELECT 1 FROM nc_renewal_terms WHERE id=? AND revision=? AND token_hash=? AND status='active' AND cancelled_at IS NULL", term.id, term.revision, link.hash)
  if (!eligible) status = 'suppressed'
  if (eligible && mail && env.MAIL_FROM && customer.billing_email) {
    const text = message.text(link.url)
    status = 'unconfirmed'
    try {
      const result = await mail.send({ deliveryId: `renewal-${id}`, from: env.MAIL_FROM, to: [customer.billing_email], subject: message.subject, text, html: `<p>${esc(text).replaceAll('\n', '<br>')}</p>`, headers: { 'Auto-Submitted': 'auto-generated' } })
      retryAt = mailRetryAt(result, instant)
      status = retryAt ? 'waiting' : result.status === 'development' ? 'not_configured' : result.status
      provider = result.providerMessageId ?? null
    } catch { status = 'unconfirmed' }
  }
  await commit(env, [stmt(env, 'UPDATE nc_renewal_notices SET status=?,provider_ref=?,retry_at=? WHERE id=?', status, provider, retryAt, id)], { actor: 'system:renewals', action: 'renewal.notice.outcome', subject: id, detail: { status, provider } })
}
