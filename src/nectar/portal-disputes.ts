import type { Bindings } from '../auth.server'
import { all, commit, guard, insist, newId, now, one, stmt } from './core'
import { customerInvoiceContent } from './customer-invoice'
import { cents } from './decimal'
import { disputeHref, invoiceDisputeRecords } from './invoice-dispute-records'
import type { Input } from './input'
import type { CustomerText } from './locale'
import { deliverAlerts } from './notification-mail'
import { alertStatements } from './notifications'
import { PORTAL_INVOICE_VISIBLE } from './portal-data'
import { customerSessionGuard, type CustomerSession } from './portal-session'
import { h } from './ui/html'

// A grouped usage total has no single source line a customer can dispute.
const VISIBLE_LINE = "l.amount_cents>0 AND (NOT ? OR l.meter_id IS NULL OR l.price_id IS NULL)"

export async function requestInvoiceDispute(env: Bindings, session: CustomerSession, invoiceId: string, input: Input) {
  const invoice = await one(env, `SELECT calculation_json FROM nc_invoices i
    WHERE ${PORTAL_INVOICE_VISIBLE} AND i.id=?`, session.customer, invoiceId)
  insist(invoice, 'not_found', 404)
  input.only(['line', 'amount', 'amount_cents', 'reason'])
  const lineId = input.text('line', { max: 100 })
  const line = await one(env, `SELECT l.amount_cents FROM nc_invoice_lines l WHERE l.invoice_id=? AND l.id=? AND ${VISIBLE_LINE}`,
    invoiceId, lineId, Number(customerInvoiceContent(invoice.calculation_json).hideUsageDetail))
  insist(line, 'not_found', 404)
  insist(input.has('amount_cents') !== input.has('amount'), 'invalid_amount')
  const amount = input.has('amount_cents') ? input.integer('amount_cents', { min: 1, max: 9_000_000_000_000 })! : cents(input.text('amount'))
  insist(amount>0, 'invalid_amount')
  insist(amount<=line.amount_cents, 'dispute_exceeds_line', 409)
  const reason = input.text('reason', { max: 1000 }), id = newId(), actor = `customer:${session.customer}`
  const alerts = await alertStatements(env, 'disputes', id, disputeHref(invoiceId, id))
  await commit(env, [customerSessionGuard(env, session),
    guard(env, 'invoice_changed', `EXISTS(SELECT 1 FROM nc_invoices i WHERE ${PORTAL_INVOICE_VISIBLE} AND i.id=?)`, session.customer, invoiceId),
    guard(env, 'dispute_already_requested', `NOT EXISTS(SELECT 1 FROM nc_portal_invoice_disputes p
      LEFT JOIN nc_cadence_disputes d ON d.id=p.id WHERE p.invoice_id=? AND p.line_id=? AND d.resolved_at IS NULL)`, invoiceId, lineId),
    stmt(env, 'INSERT INTO nc_portal_invoice_disputes(id,invoice_id,line_id,customer_id,amount_cents,reason,recorded_at) VALUES (?,?,?,?,?,?,?)',
      id, invoiceId, lineId, session.customer, amount, reason, now()), ...alerts],
    { actor, action: 'cadence.dispute.request', subject: invoiceId, detail: { dispute: id, line: lineId, amountCents: amount } })
  if (alerts.length) await deliverAlerts(env, 'disputes', id, actor)
  return { id, status: 'pending' }
}

export async function invoiceDisputesPage(env: Bindings, session: CustomerSession, invoiceId: string, currency: string, hideUsage: boolean, L: CustomerText, action: string) {
  const visible = await one(env, `SELECT 1 FROM nc_invoices i WHERE ${PORTAL_INVOICE_VISIBLE} AND i.id=?`, session.customer, invoiceId)
  if (!visible) return ''
  const disputes = await invoiceDisputeRecords(env, 'invoice', invoiceId)
  const outstanding = new Set(disputes.filter(row => row.status !== 'resolved').map(row => row.line_id))
  const lines = (await all(env, `SELECT l.id,l.description,l.amount_cents FROM nc_invoice_lines l JOIN nc_invoices i ON i.id=l.invoice_id
    WHERE ${PORTAL_INVOICE_VISIBLE} AND i.id=? AND ${VISIBLE_LINE} ORDER BY l.seq`, session.customer, invoiceId, Number(hideUsage))).filter(line => !outstanding.has(line.id))
  if (!lines.length && !disputes.length) return ''
  return h`<section aria-label="${L.t('portal.dispute.heading')}"><h3>${L.t('portal.dispute.heading')}</h3>
    ${disputes.map(row => h`<article><h4>${row.description} · ${L.money(row.amount_cents, currency)}</h4>
      <p>${row.status === 'resolved' ? L.t('portal.dispute.resolved') : row.status === 'held' ? L.t('portal.dispute.held') : L.t('portal.dispute.pending')}</p>
      <dl><dt>${L.t('portal.dispute.reason')}</dt><dd>${row.reason}</dd>
        ${row.outcome ? h`<dt>${L.t('portal.dispute.outcome')}</dt><dd>${row.outcome}</dd>` : ''}</dl></article>`)}
    ${lines.length ? h`<form method="post" action="${action}"><p>${L.t('portal.dispute.help')}</p>
      <p><label>${L.t('portal.dispute.line')} <select name="line" required>${lines.map(line => h`<option value="${line.id}">${line.description} · ${L.money(line.amount_cents, currency)}</option>`)}</select></label></p>
      <p><label>${L.t('portal.dispute.amount', { currency })} <input type="number" name="amount" min="0.01" step="0.01" required></label></p>
      <p><label>${L.t('portal.dispute.reason')} <textarea name="reason" maxlength="1000" required></textarea></label></p>
      <button type="submit">${L.t('portal.dispute.submit')}</button></form>` : ''}</section>`
}
