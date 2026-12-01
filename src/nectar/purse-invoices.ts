import type { Bindings } from '../auth.server'
import { actorLabel, can, requireMember, requireRead, type Actor } from './actor'
import { BALANCE_SQL } from './balance-sql'
import { customerInvoiceContent } from './customer-invoice'
import { all, commit, guard, insist, NectarError, now, one, sha256Hex, stmt } from './core'
import { cents, lineCents, micros } from './decimal'
import type { Input } from './input'
import { invoicePdf } from './invoice-pdf'
import { portalData } from './portal-data'
import { purseLink, purseOrder, purseStatus, purseSubmission, submitPurseForm, type PurseStatus } from './purse-portal'

type Submission = {
  link_hash: string
  status: PurseStatus | 'pending'
  checked_at: number | null
  revision: number
}

const present = (row: Submission | null) => row && { status: row.status, checkedAt: row.checked_at }
const submission = (env: Bindings, invoice: string) =>
  one<Submission>(env, 'SELECT link_hash,status,checked_at,revision FROM nc_purse_invoice_submissions WHERE invoice_id=?', invoice)

export const canManagePurse = (actor: Actor) => actor.kind === 'member' && can(actor, 'approve') && can(actor, 'receivables')

export async function purseInvoiceStatus(env: Bindings, actor: Actor, invoice: string) {
  requireRead(actor, 'invoices')
  return actor.kind === 'member' ? present(await submission(env, invoice)) : null
}

const liveInvoice = `FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id
  WHERE i.id=? AND i.status='issued' AND c.erased_at IS NULL
  AND NOT EXISTS(SELECT 1 FROM nc_hierarchy_sources WHERE invoice_id=i.id)`
const availableBalance = `AND i.total_cents>0 AND ${BALANCE_SQL}=i.total_cents
  AND NOT EXISTS(SELECT 1 FROM nc_credit_notes WHERE invoice_id=i.id)`

async function source(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  requireMember(actor, 'receivables')
  requireRead(actor, 'invoices')
  const id = input.text('invoice', { max: 100 })
  const invoice = await one(env, `SELECT i.* ${liveInvoice}`, id)
  insist(invoice, 'purse_issued_invoice_required', 409)
  const purchaseOrder = customerInvoiceContent(invoice.calculation_json).poNumber
  insist(purchaseOrder, 'purse_po_required', 409)
  const link = purseLink(env, input.text('supplier_link', { max: 2048 }))
  const linkHash = await sha256Hex(link.href)
  return { invoice, purchaseOrder, link, linkHash }
}

async function observe(env: Bindings, actor: Actor, context: Awaited<ReturnType<typeof source>>, saved: Submission) {
  const { invoice, purchaseOrder, link, linkHash } = context
  insist(saved.link_hash === linkHash, 'purse_submission_link_changed', 409)
  const status = purseStatus(await purseOrder(link, purchaseOrder), invoice.number)
  if (!status) {
    insist(saved.status === 'pending', 'purse_submission_not_found', 409)
    const current = await submission(env, invoice.id)
    insist(current, 'purse_submission_not_found', 409)
    return present(current)
  }
  const checkedAt = now()
  try {
    await commit(env, [
      guard(env, 'stale', `EXISTS(SELECT 1 ${liveInvoice})
        AND EXISTS(SELECT 1 FROM nc_purse_invoice_submissions WHERE invoice_id=? AND revision=?)`, invoice.id, invoice.id, saved.revision),
      stmt(env, 'UPDATE nc_purse_invoice_submissions SET status=?,checked_at=?,revision=revision+1 WHERE invoice_id=?', status, checkedAt, invoice.id),
    ], { actor: actorLabel(actor), action: 'invoice.purse.refresh', subject: invoice.id, detail: { status } })
  } catch (error) {
    if (!(error instanceof NectarError) || error.code !== 'stale') throw error
    const current = await submission(env, invoice.id)
    insist(current, 'purse_submission_not_found', 409)
    return present(current)
  }
  return { status, checkedAt }
}

export async function refreshPurseInvoice(env: Bindings, actor: Actor, input: Input) {
  const context = await source(env, actor, input)
  const saved = await submission(env, context.invoice.id)
  insist(saved, 'purse_submission_not_found', 409)
  return observe(env, actor, context, saved)
}

export async function submitPurseInvoice(env: Bindings, actor: Actor, input: Input) {
  const context = await source(env, actor, input)
  const { invoice, purchaseOrder, link, linkHash } = context
  const saved = await submission(env, invoice.id)
  if (saved) return observe(env, actor, context, saved)

  insist(await one(env, `SELECT 1 ${liveInvoice} ${availableBalance}`, invoice.id), 'purse_unpaid_invoice_required', 409)
  const lines = await all(env, 'SELECT quantity,amount_cents,unit_amount FROM nc_invoice_lines WHERE invoice_id=? ORDER BY seq', invoice.id)
  const [line] = lines
  insist(lines.length === 1 && line.amount_cents === invoice.subtotal_cents &&
    /^\d{1,12}(\.\d{1,2})?$/.test(line.unit_amount) && /^\d{1,12}(\.\d{1,3})?$/.test(line.quantity) &&
    invoice.tax_cents >= 0 && invoice.total_cents === invoice.subtotal_cents + invoice.tax_cents,
  'purse_invoice_lines_unsupported', 409)
  const quantity = micros(line.quantity)
  const unitCents = cents(line.unit_amount, 'purse_unit_amount')
  insist(quantity > 0n && unitCents > 0 && lineCents(micros(line.unit_amount), quantity) === BigInt(invoice.subtotal_cents),
    'purse_invoice_lines_unsupported', 409)

  const order = await purseOrder(link, purchaseOrder)
  if (purseStatus(order, invoice.number)) {
    const existing = await submission(env, invoice.id)
    insist(existing, 'purse_invoice_already_exists', 409)
    return observe(env, actor, context, existing)
  }
  const data = await portalData(env, { customer: invoice.customer_id }, invoice.id)
  const pdf = invoicePdf(data).buffer as ArrayBuffer
  const { target, payload } = purseSubmission(order, link, {
    number: invoice.number, issueDate: invoice.issue_date, quantity: line.quantity, unitCents,
    taxCents: invoice.tax_cents, currency: invoice.currency, pdf,
  })
  // Irreversible remote creation has one durable claim. If a connection drops
  // after Purse accepts, all subsequent requests are observations.
  try {
    await commit(env, [
      guard(env, 'source_changed', `EXISTS(SELECT 1 ${liveInvoice} ${availableBalance} AND i.source_fingerprint=?)`, invoice.id, invoice.source_fingerprint),
      stmt(env, "INSERT INTO nc_purse_invoice_submissions(invoice_id,link_hash,status) VALUES (?,?,'pending')", invoice.id, linkHash),
    ], { actor: actorLabel(actor), action: 'invoice.purse.submit', subject: invoice.id })
  } catch (error) {
    if (!(error instanceof NectarError) || error.code !== 'already_exists') throw error
    const existing = await submission(env, invoice.id)
    insist(existing, 'purse_submission_not_found', 409)
    return observe(env, actor, context, existing)
  }

  await submitPurseForm(target, payload)
  return observe(env, actor, context, { link_hash: linkHash, status: 'pending', checked_at: null, revision: 0 })
}
