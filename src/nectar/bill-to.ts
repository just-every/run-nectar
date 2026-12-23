// Whom a bill was issued to. An issued bill never changes, so its page and PDF
// show the name and address it was issued with, not the customer's of today.
// The issue record holds both; a correction is one more record beside it, with
// who, when and why. It never touches the amount, the tax or the number.
// A bill issued before addresses were kept shows its issued name and no address.
import type { Bindings } from '../auth.server'
import { actorLabel, requireMember, type Actor } from './actor'
import { requireBusiness } from './business'
import { clockInstant } from './clock'
import { all, commit, fingerprint, guard, insist, newId, now, one, parseJson, stmt, type Audit, type Row } from './core'
import { today } from './dates'
import { Input } from './input'
import { printable } from './invoice-pdf'

/** What the document prints. `reason` and `by` are for the company's own pages. */
export type BilledTo = { name: string; address: string; corrected: { on: string; from: { name: string; address: string }; reason?: string; by?: string } | null }

/** Every record of a bill's name and address, oldest first. An erased customer's records are empty and read as such. */
const records = (env: Bindings, invoice: string) => all(env, `SELECT seq,at,actor,action,detail FROM nc_audit
  WHERE subject=? AND action IN ('invoice.issue','invoice.correct') ORDER BY seq`, invoice)

export async function billedTo(env: Bindings, invoice: { id: string; legal_name: string | null }, currentName: string): Promise<BilledTo> {
  const rows = await records(env, invoice.id)
  const issued = parseJson<Row>(rows.find(row => row.action === 'invoice.issue')?.detail, {})
  const first = { name: invoice.legal_name || currentName, address: String(issued.address ?? '') }
  const last = rows.findLast(row => row.action === 'invoice.correct'), detail = parseJson<Row>(last?.detail, {})
  if (!last || typeof detail.name !== 'string') return { ...first, corrected: null }
  return { name: detail.name, address: String(detail.address ?? ''), corrected: { on: detail.on, from: first, reason: String(detail.reason ?? ''), by: last.actor } }
}

const text = (value: string) => value.replace(/\r\n?/g, '\n').split('\n').map(line => line.trim()).filter(Boolean).join('\n')

/** What a correction would change, checked the same way for a person's form, a proposal and its approval. */
export async function billCorrectionPlan(env: Bindings, input: Input) {
  // A customer who asks names the number they see, so it finds the bill as well as its ID.
  const asked = input.text('invoice', { max: 100 }), found = await all(env, `SELECT i.id,i.number,i.currency,i.total_cents,i.legal_name,i.customer_id,c.name AS customer_name,c.address AS customer_address,c.revision
    FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id WHERE (i.id=? OR i.number=?) AND i.status='issued' AND c.erased_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (i.id,c.id)) LIMIT 2`, asked, asked)
  const invoice = found.length === 1 ? found[0] : null
  insist(invoice, 'invoice_not_found', 404)
  const before = await billedTo(env, invoice as Row & { id: string; legal_name: string | null }, invoice.customer_name)
  const name = input.text('name', { max: 160 }), reason = input.text('reason', { max: 500 })
  // Left out, the address stays as the bill shows it. Sent empty, the bill prints none.
  const address = input.sent('address') ? text(input.text('address', { max: 400, optional: true })) : before.address
  const updateCustomer = input.flag('update_customer')
  insist(printable(name), 'invoice_pdf_character_unsupported', 409)
  insist(name !== before.name || address !== text(before.address), 'invoice_details_unchanged', 409)
  return {
    normalized: { invoice_correction: true, invoice: invoice.id, name, address, reason, update_customer: updateCustomer },
    impact: { customer: { id: invoice.customer_id, name: invoice.customer_name }, correction: { invoice: invoice.id, number: invoice.number, totalCents: invoice.total_cents, currency: invoice.currency,
      from: { name: before.name, address: before.address }, to: { name, address }, updateCustomer, customerRecord: { name: invoice.customer_name, address: invoice.customer_address } } },
    basis: { correction: await fingerprint({ invoice: invoice.id, before, revision: updateCustomer ? invoice.revision : null }) },
    invoice, before, seq: (await records(env, invoice.id)).at(-1)?.seq ?? 0,
  }
}

/** An agent's way to the same correction: a proposal one person approves. */
export async function invoiceCorrectionPlan(env: Bindings, payload: Row) {
  const { invoice_correction: _, ...fields } = payload, input = Input.of(fields)
  input.only(['invoice', 'name', 'address', 'reason', 'update_customer'])
  const { normalized, impact, basis } = await billCorrectionPlan(env, input)
  return { normalized, impact, basis }
}

export async function billCorrectionStatements(env: Bindings, actor: Actor, input: Input): Promise<{ statements: D1PreparedStatement[]; audits: Audit[]; result: Row }> {
  requireMember(actor, 'approve')
  const { normalized, invoice, before, seq } = await billCorrectionPlan(env, input), by = actorLabel(actor)
  const { name, address, reason } = normalized
  const customerChanges = normalized.update_customer && (name !== invoice.customer_name || address !== invoice.customer_address)
  if (customerChanges) requireMember(actor, 'records')
  const on = today((await requireBusiness(env)).timezone, clockInstant(env))
  return {
    statements: [
      guard(env, 'stale', `EXISTS(SELECT 1 FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id WHERE i.id=? AND i.status='issued' AND c.erased_at IS NULL${customerChanges ? ' AND c.revision=?' : ''})
        AND NOT EXISTS(SELECT 1 FROM nc_audit WHERE subject=? AND action='invoice.correct' AND seq>?)`, invoice.id, ...(customerChanges ? [invoice.revision] : []), invoice.id, seq),
      ...(customerChanges ? [stmt(env, 'UPDATE nc_customers SET name=?,address=?,revision=?,updated_at=? WHERE id=?', name, address, newId(), now(), invoice.customer_id)] : []),
    ],
    audits: [
      { actor: by, action: 'invoice.correct', subject: invoice.id, detail: { number: invoice.number, on, name, address, was: { name: before.name, address: before.address }, reason } },
      ...(customerChanges ? [{ actor: by, action: 'customer.update', subject: invoice.customer_id, detail: { name, correctedWithInvoice: invoice.id } }] : []),
    ],
    result: { invoice: invoice.id, number: invoice.number, name, address, customerUpdated: customerChanges },
  }
}

/** The person's own door. The audit record is the trace the bill, its page and its PDF read. */
export async function correctBill(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  input.only(['invoice', 'name', 'address', 'reason', 'update_customer', 'confirm', 'returnTo'])
  insist(input.flag('confirm'), 'confirmation_required')
  const { statements, audits, result } = await billCorrectionStatements(env, actor, input)
  await commit(env, statements, audits)
  return { id: result.invoice, ...result, next: AFTER_CORRECTION }
}

export const AFTER_CORRECTION = 'The bill’s page, its PDF and every link already sent that still opens show the corrected name and address. Nothing was mailed. To send the corrected bill, a person with approval uses Invoice email on the bill.'
