// A customer asks for the invoice they already paid. An agent proposes the copy
// and one person approves it; the send is the ordinary invoice resend, with its
// recipient, opt-out, hold and evidence rules. Preparation mails nobody.
import type { Bindings } from '../auth.server'
import type { Actor } from './actor'
import { canonical, fingerprint, insist, one, parseJson, type Row } from './core'
import { Input } from './input'
import { invoiceDeliveryStatus, invoicePaid, prepareInvoiceResend, resendApproved, resendTarget, type DeliveryApproval } from './invoice-delivery'

export async function invoiceCopyPlan(env: Bindings, payload: Row) {
  const input = Input.of(payload)
  input.only(['invoice_copy', 'invoice', 'recipient'])
  const invoice = await one(env, `SELECT i.id,i.number,i.total_cents,i.currency,c.id AS customer_id,c.name,c.billing_email FROM nc_invoices i
    JOIN nc_customers c ON c.id=i.customer_id WHERE i.id=? AND i.status='issued' AND c.erased_at IS NULL`, input.text('invoice', { max: 100 }))
  insist(invoice, 'invoice_not_found', 404)
  insist(await invoicePaid(env, invoice.id), 'paid_invoice_required', 409)
  const recipient = (input.text('recipient', { max: 200, optional: true }) || invoice.billing_email).toLowerCase()
  const { follows, current: { message, review } } = await resendTarget(env, invoice.id, recipient)
  const known = await one(env, 'SELECT 1 FROM nc_contacts WHERE customer_id=? AND LOWER(email)=?', invoice.customer_id, recipient)
  return {
    normalized: { invoice_copy: true, invoice: invoice.id, recipient },
    impact: { customer: { id: invoice.customer_id, name: invoice.name }, copy: { invoice: invoice.id, number: invoice.number, totalCents: invoice.total_cents, currency: invoice.currency, owedCents: 0,
      recipient, addressOnRecord: recipient === invoice.billing_email.toLowerCase() || !!known, archive: message.bcc, subject: message.subject, body: message.body } },
    basis: { copy: await fingerprint({ review, follows }) },
  }
}

/** The proposal closes in the transaction that claims the send, so one approval is one email. */
export async function sendInvoiceCopy(env: Bindings, actor: Actor, row: Row, close: (result: Row) => D1PreparedStatement[], audit: DeliveryApproval['audit']) {
  const { invoice, recipient } = parseJson<Row>(row.payload_json, {})
  const { id: notice, basis } = await prepareInvoiceResend(env, actor, Input.of({ invoice, recipient }))
  const checked = await invoiceCopyPlan(env, { invoice_copy: true, invoice, recipient })
  insist(canonical(checked.basis) === canonical(parseJson(row.basis_json, {})), 'proposal_stale', 409)
  await resendApproved(env, actor, Input.of({ notice, basis_hash: basis, confirm: true }), { statements: close({ invoice, notice }), audit })
  return { invoice, notice, delivery: await invoiceDeliveryStatus(env, invoice, notice) }
}
