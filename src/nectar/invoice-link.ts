// How long the private link in an invoice email opens the invoice. It belongs to
// the people it was mailed to, so it lives while they are still on the
// customer's record: a new name, postal address, phone or language changes
// nothing, a billing email that was corrected ends it. It stays open while money
// is owed, and for a time after, so the customer can fetch the settled invoice.
// Erasure, archiving, a bounce and a person who never asked for the mail end it.
import type { Bindings } from '../auth.server'
import { BALANCE_SQL, SETTLED_AT_SQL } from './balance-sql'
import { all, one, sha256Hex, type Row } from './core'
import { DID_NOT_ASK, deliveryOutcomes, deliveryState, NOT_TAKEN } from './invoice-delivery-status'

/** After the invoice owes nothing, or after the send if that is later. */
export const INVOICE_LINK_LIFETIME = 90 * 86400_000

/** Whether every one of these addresses is a billing email or contact of the customer now. */
export async function addressesOnRecord(env: Bindings, customer: string, emails: string[]) {
  const known = new Set((await all(env, `SELECT LOWER(billing_email) AS email FROM nc_customers WHERE id=?1
    UNION SELECT LOWER(email) FROM nc_contacts WHERE customer_id=?1`, customer)).map(row => row.email))
  return emails.every(email => known.has(email.toLowerCase()))
}

/** The send this key belongs to, and whether it still opens. Null when the key is not one of ours. */
export async function invoiceLink(env: Bindings, id: string, key: string, at: number): Promise<{ notice: Row; message: Row; open: boolean } | null> {
  const notice = await one(env, `SELECT n.*,a.basis_json,c.revision,c.status AS customer_status,c.erased_at,${BALANCE_SQL} AS balance_cents,
      EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN(n.id,n.invoice_id,n.customer_id)) AS erased
    FROM nc_billing_notices n JOIN nc_billing_notice_authority a ON a.id=n.id JOIN nc_customers c ON c.id=n.customer_id JOIN nc_invoices i ON i.id=n.invoice_id
    WHERE n.id=?1 AND n.kind IN ('invoice_issued','invoice_resend') AND (a.delivery_key_hash=?2
      OR EXISTS(SELECT 1 FROM json_each(n.invoice_message_json,'$.keys') WHERE value=?2))`, id, await sha256Hex(key))
  if (!notice) return null
  const basis = JSON.parse(notice.basis_json), message: Row = notice.kind === 'invoice_issued' ? basis : basis.message
  const outcomes = deliveryOutcomes(notice), taken = outcomes.filter(item => ![...NOT_TAKEN, 'waiting'].includes(deliveryState(item.status)))
  const sent = ['sending', 'accepted', 'uncertain'].includes(notice.status) || outcomes.some(item => ['accepted', 'uncertain'].includes(item.status))
  const open = sent && notice.customer_status === 'active' && !notice.erased_at && !notice.erased && notice.bounced_at === null && notice.claimed_at !== null && notice.claimed_at <= at
    && (notice.balance_cents > 0 || at < Math.max(notice.claimed_at, (await one(env, `SELECT ${SETTLED_AT_SQL} AS at`, notice.invoice_id))?.at ?? 0) + INVOICE_LINK_LIFETIME)
    && await stillTheirs(env, notice, message, taken.filter(item => item.role !== 'archive').map(item => item.email))
  return { notice, message, open }
}

async function stillTheirs(env: Bindings, notice: Row, message: Row, emails: string[]) {
  // A person who said they never asked for this company's mail is not this customer.
  if (await one(env, `SELECT 1 FROM nc_billing_notices n,json_each(n.invoice_message_json,'$.outcomes') o WHERE n.customer_id=?
    AND json_extract(o.value,'$.code')=? AND json_extract(o.value,'$.email') IN (SELECT value FROM json_each(?))`, notice.customer_id, DID_NOT_ASK,JSON.stringify(emails))) return false
  if (await addressesOnRecord(env, notice.customer_id, emails)) return true
  // A person chose this address although it is not on the record. It holds until a later
  // send corrects it. Sends made before that choice was kept hold while nothing changed.
  return (message.offRecord || message.customerRevision === notice.revision) && !await one(env, `SELECT 1 FROM nc_billing_notices r
    JOIN nc_billing_notices o ON o.invoice_id=r.invoice_id AND o.kind='invoice_issued'
    WHERE r.invoice_id=? AND r.kind='invoice_resend' AND r.claimed_at IS NOT NULL AND r.rowid>(SELECT rowid FROM nc_billing_notices WHERE id=?) AND r.recipient<>? AND json_extract(r.invoice_message_json,'$.paid') IS NULL
      AND NOT EXISTS(SELECT 1 FROM json_each(o.invoice_message_json,'$.outcomes') WHERE json_extract(value,'$.email')=r.recipient)`, notice.invoice_id, notice.id, notice.recipient)
}
