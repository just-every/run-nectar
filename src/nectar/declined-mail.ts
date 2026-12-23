// One email when the first automatic charge of an invoice is declined: what is
// owed, whether the card is tried again, and how to use another card. Only a
// link whose approver read these words sends it, once for each invoice.
import type { Bindings } from '../auth.server'
import { operatorMail } from '../mail.server.mjs'
import { submitNotice } from './billing-notices'
import { requireBusiness } from './business'
import { collectibleInvoice } from './cadence-holds'
import { clockInstant } from './clock'
import { all, canonical, commit, fingerprint, guard, NectarError, newId, stmt } from './core'
import { customerPortal } from './customer-portal'
import { localDate } from './dates'
import { INVOICE_MAILBOX, mailOnHold } from './invoice-delivery'
import { customerText } from './locale'
import { declinedMail } from './signup-words'
import { standingOpen, standingSignups } from './standing-authority'

/** An older decline is not news. This also keeps an update, or mail turned on later, from telling old ones. */
const RECENT = 2 * 86_400_000

const DUE = `SELECT DISTINCT r.collection_id,r.invoice_id,r.customer_id,r.next_at,r.status AS retry,r.first_failed_at,c.billing_email,c.language,i.number,i.currency
  FROM ${standingSignups} JOIN nc_automatic_collections a ON json_extract(a.basis_json,'$.standing.attribution')=n.id JOIN nc_retry_series r ON r.collection_id=a.id
    JOIN nc_subscriptions s ON s.id=n.subscription_id JOIN nc_customers c ON c.id=n.customer_id JOIN nc_invoices i ON i.id=r.invoice_id
  WHERE ${standingOpen} AND l.approval_status='approved' AND json_extract(l.terms_json,'$.signupMail')=1 AND s.billing_mode='live'
    AND a.status='refused' AND r.first_failed_at>? AND c.status='active' AND c.erased_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM nc_billing_notices WHERE kind='payment_failed' AND event_key=r.invoice_id)
    AND NOT EXISTS(SELECT 1 FROM nc_billing_notice_settings WHERE kind='payment_failed' AND sender='processor')
  LIMIT 40`

export async function runDeclinedMail(env: Bindings) {
  if (!operatorMail(env) || !env.MAIL_FROM) return
  const at = clockInstant(env), rows = await all(env, DUE, at - RECENT)
  if (!rows.length || await mailOnHold(env)) return
  const business = await requireBusiness(env), portal = await customerPortal(env)
  for (const row of rows) {
    const invoice = await collectibleInvoice(env, row.invoice_id)
    if (invoice.hold || invoice.disputedCents || invoice.collectibleCents <= 0 || !INVOICE_MAILBOX.test(row.billing_email)) continue
    const L = customerText(row.language, row.currency), id = newId(), by = 'system:billing-notices'
    const { subject, text } = declinedMail(L, { merchant: business.legal_name, invoice: row.number, amount: L.money(invoice.collectibleCents),
      again: row.retry === 'scheduled' && row.next_at ? L.day(localDate(row.next_at, business.timezone)) : null, portal: portal.on ? portal.address : null })
    const basis = canonical({ kind: 'payment_failed', invoice: row.invoice_id, collection: row.collection_id, holdBasis: invoice.basis, subject, body: text })
    try {
      await commit(env, [guard(env, 'notice_already_prepared', "NOT EXISTS(SELECT 1 FROM nc_billing_notices WHERE kind='payment_failed' AND event_key=?)", row.invoice_id),
        stmt(env, `INSERT INTO nc_billing_notices(id,kind,invoice_id,customer_id,event_key,recipient,language,amount_cents,basis_hash,status,prepared_at,expires_at,claimed_at) VALUES(?,'payment_failed',?,?,?,?,?,?,?,'sending',?,?,?)`,
          id, row.invoice_id, row.customer_id, row.invoice_id, row.billing_email, L.tag, invoice.collectibleCents, await fingerprint(basis), at, at + RECENT, at),
        stmt(env, "INSERT INTO nc_billing_notice_authority(id,customer_id,owner_session_id,basis_json,subject,body) VALUES(?,?,'',?,?,?)", id, row.customer_id, basis, subject, text)],
      { actor: by, action: 'billing.notice.claim', subject: id, detail: { kind: 'payment_failed', invoice: row.invoice_id, collection: row.collection_id, amountCents: invoice.collectibleCents } })
    } catch (error) { if (error instanceof NectarError && error.status === 409) continue; throw error }
    // Put off by the relay, it waits as any notice does. Its words may be old by then, so it is written again.
    await submitNotice(env, { id, kind: 'payment_failed', recipient: row.billing_email, language: L.tag, subject, body: text }, 'payment_failed', `billing-notice-${id}`, by)
  }
}
