// An issued bill as the PDF its customer gets, for a company that sends it from
// its own mail. Downloading sends nothing and records no delivery.
import type { Bindings } from '../auth.server'
import { requireRead, type Actor } from './actor'
import { insist, one } from './core'
import { invoicePdf } from './invoice-pdf'
import { portalData } from './portal-data'

export async function invoiceFile(env: Bindings, actor: Actor, id: string) {
  // The bill lists each payment made on it.
  requireRead(actor, 'invoices'); requireRead(actor, 'payments')
  const invoice = await one(env, `SELECT i.customer_id,i.number FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id
    WHERE i.id=? AND i.status='issued' AND c.erased_at IS NULL`, id)
  insist(invoice, 'not_found', 404)
  const pdf = invoicePdf(await portalData(env, { customer: invoice.customer_id }, id))
  return new Response(pdf.buffer as ArrayBuffer, { headers: {
    'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${invoice.number}.pdf"`,
    'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox",
  } })
}
