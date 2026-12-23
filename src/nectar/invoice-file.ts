import type { Bindings } from '../auth.server'
import { canRead, requireRead, type Actor } from './actor'
import { invoiceDetail } from './billruns'
import { insist, type Row } from './core'
import { invoicePdf } from './invoice-pdf'
import { portalData } from './portal-data'

/** The bill exactly as the customer gets it, so a person can hand it over when Nectar mails nothing. */
export const canDownloadInvoice = (actor: Actor, invoice: Row) => invoice.status === 'issued' && !invoice.retainedFinancial
  && canRead(actor, 'customers') && canRead(actor, 'payments')

export async function invoiceFile(env: Bindings, actor: Actor, id: string) {
  requireRead(actor, 'customers')
  requireRead(actor, 'payments')
  const invoice = await invoiceDetail(env, actor, id)
  insist(canDownloadInvoice(actor, invoice), 'not_found', 404)
  const data = await portalData(env, { customer: invoice.customer_id }, id)
  return new Response(invoicePdf(data).buffer as ArrayBuffer, { headers: { 'content-type': 'application/pdf',
    'content-disposition': `attachment; filename="${invoice.number}.pdf"`, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } })
}
