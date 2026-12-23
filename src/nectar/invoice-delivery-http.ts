import type { Bindings } from '../auth.server'
// The vendored Base mail event module does not ship TypeScript declarations.
// @ts-expect-error JavaScript verifier dependency
import { verifyWebhook } from '../modules/mail/src/events/verify.mjs'
import { boundedBody } from './card-lifecycle-webhook'
import { clockInstant } from './clock'
import { commit, guard, NectarError, newId, one, sha256Hex, stmt, type Row } from './core'
import { customerLineFacts } from './customer-invoice'
import { today } from './dates'
import { INVOICE_LINK_LIFETIME } from './invoice-delivery'
import { invoicePdf } from './invoice-pdf'
import { customerTaxHeading, customerTaxLines } from './invoice-tax-facts'
import { customerText } from './locale'
import { portalData } from './portal-data'
import { howToPay, portalHeaders, portalPage, portalStyle } from './portal-page'
import { transferInstructionFacts } from './transfer-instruction-presentation'
import { h } from './ui/html'

const headers = { ...portalHeaders, 'content-security-policy': "default-src 'none'; style-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'" }
const absent = () => new Response(null, { status: 404, headers })

export async function invoiceDeliveryLink(request: Request, env: Bindings) {
  const url = new URL(request.url)
  const id = url.pathname.match(/^\/invoice-delivery\/([a-f0-9-]{36})$/)?.[1]
  if (!id) return null
  if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405, headers: { ...headers, allow: 'GET, HEAD' } })
  const key = url.searchParams.get('key'), at = clockInstant(env)
  if (url.origin !== env.AUTH_ORIGIN || url.searchParams.getAll('key').length !== 1 || !key || !/^[\w-]{43}$/.test(key)) return absent()
  const notice = await one(env, `SELECT n.invoice_id,n.customer_id,a.basis_json,n.kind,c.revision
    FROM nc_billing_notices n JOIN nc_billing_notice_authority a ON a.id=n.id JOIN nc_customers c ON c.id=n.customer_id
    WHERE n.id=? AND n.kind IN ('invoice_issued','invoice_resend') AND a.delivery_key_hash=?
      AND (n.status IN ('sending','accepted','uncertain') OR EXISTS(SELECT 1 FROM json_each(n.invoice_message_json,'$.outcomes')
        WHERE json_extract(value,'$.status') IN ('accepted','uncertain'))) AND n.bounced_at IS NULL AND n.claimed_at BETWEEN ? AND ?
      AND c.status='active' AND c.erased_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN(n.id,n.invoice_id,n.customer_id))
      AND NOT EXISTS(SELECT 1 FROM nc_billing_notices r JOIN nc_billing_notices o ON o.invoice_id=r.invoice_id AND o.kind='invoice_issued'
        WHERE r.invoice_id=n.invoice_id AND r.kind='invoice_resend' AND r.claimed_at IS NOT NULL AND r.rowid>n.rowid AND json_extract(r.invoice_message_json,'$.paid') IS NULL
        AND NOT EXISTS(SELECT 1 FROM json_each(o.invoice_message_json,'$.outcomes') WHERE json_extract(value,'$.email')=r.recipient))`,
  id, await sha256Hex(key), at - INVOICE_LINK_LIFETIME + 1, at)
  if (!notice) return absent()
  const basis = JSON.parse(notice.basis_json), message = notice.kind === 'invoice_issued' ? basis : basis.message
  if (message.customerRevision !== notice.revision || message.origin !== url.origin) return absent()
  try {
    const data = await portalData(env, { customer: notice.customer_id }, notice.invoice_id)
    const row = data.invoices[0], L = customerText(data.customer.language, row.currency)
    const format = url.searchParams.get('format'), head = request.method === 'HEAD'
    if (format === 'pdf') return new Response(head ? null : invoicePdf(data).buffer as ArrayBuffer, {
      headers: { ...headers, 'content-type': 'application/pdf', 'content-disposition': 'attachment; filename=invoice.pdf' },
    })
    if (format === 'style') return portalStyle(data.content!.branding.color)
    if (format === 'logo' && data.content!.branding.logo) return new Response(head ? null : Uint8Array.from(atob(data.content!.branding.logo), c => c.charCodeAt(0)), {
      headers: { ...headers, 'content-type': 'image/jpeg' },
    })
    if (format) return absent()
    const link = (format: string) => `${url.pathname}?key=${key}&format=${format}`
    const content = data.content!
    const response = portalPage(row.number, h`<h1>${row.number}</h1><p>${data.customer.name}</p>${row.paid_in_full ? h`<p><strong>${L.t('invoice.paidInFull')}</strong></p>` : ''}
      <section class="card">
      ${content.branding.logo ? h`<img src="${link('logo')}" alt="${data.merchant?.legal_name}" width="96">` : ''}
      <dl><dt>${L.t('portal.issued')}</dt><dd>${L.day(row.issue_date)}</dd><dt>${L.t('portal.due')}</dt><dd>${L.day(row.due_date)}</dd>
      ${content.poNumber ? h`<dt>${L.t('invoice.po')}</dt><dd>${content.poNumber}</dd>` : ''}
      ${Object.entries(content.customFields).map(([label, value]) => h`<dt>${label}</dt><dd>${String(value)}</dd>`)}
      <dt>${L.t('portal.subtotal')}</dt><dd>${L.money(row.subtotal_cents)}</dd><dt>${customerTaxHeading(data.tax, L.t)}</dt><dd>${L.money(row.tax_cents)}</dd>
      <dt>${L.t('portal.total')}</dt><dd>${L.money(row.total_cents)}</dd>
      <dt>${L.t('portal.credited')}</dt><dd>${L.money(row.credited_cents)}</dd>
      <dt>${L.t('portal.paid')}</dt><dd>${L.money(row.paid_cents)}</dd>
      ${row.refunded_cents ? h`<dt>${L.t('invoice.refunded')}</dt><dd>${L.money(row.refunded_cents)}</dd>` : ''}
      <dt>${L.t('portal.owed')}</dt><dd>${L.money(row.balance_cents)}</dd></dl>${customerTaxLines(data.tax,L.t).map(line=>h`<p>${line}</p>`)}
      ${row.transferInstructions && !row.paid_in_full ? h`<section><h2>${L.t('transfer.heading')}</h2><p>${L.t('transfer.testMode')}</p>
        <dl>${transferInstructionFacts(row.transferInstructions, L).map(([label, value]) => h`<dt>${label}</dt><dd>${value}</dd>`)}</dl></section>` : ''}
      <h2>${L.t('portal.lines')}</h2><ul>${data.lines?.map(line => h`<li>${line.description} · ${L.money(line.amount_cents)}
        ${line.quantity !== undefined ? h`<details><summary>${L.t('invoice.calculation')}</summary>
          <ul>${customerLineFacts(line, L, row.currency).map(fact => h`<li>${fact}</li>`)}</ul></details>` : ''}</li>`)}</ul>
      <p>${content.memo}</p>${row.paid_in_full ? '' : howToPay(L.t('billing_notice.invoice_issued.pay'), content.branding.remitTo)}<p><a href="${link('pdf')}">${L.t('invoice.pdf')}</a></p>
      <footer>${content.branding.footer}</footer></section>`, { lang: L.tag, name: data.merchant?.legal_name, style: link('style') })
    return new Response(head ? null : response.body, { headers: { ...Object.fromEntries(response.headers), ...headers } })
  } catch (error) {
    if (error instanceof NectarError && error.status < 500) return absent()
    throw error
  }
}

const eventColumns = new Map([['email.delivered', 'delivered_at'], ['email.bounced', 'bounced_at'], ['email.opened', 'opened_at']])
const eventResponse = (status: number) => new Response(null, { status, headers: portalHeaders })
const MAIL_EVENT_TOLERANCE = 300_000

async function cadenceMailEvent(env: Bindings, event: {
  type: 'email.delivered' | 'email.bounced', reference: string, recipient: string, occurred: number, at: number
}) {
  const { type, reference, recipient, occurred, at } = event
  // Read the accepted reference and any pending claim in one snapshot. Acceptance
  // could otherwise land between two reads and lose the callback. Only an exact
  // reference can record evidence. An address alone can only request a retry.
  const row = await one(env, `SELECT d.id,d.invoice_id,d.stage,d.status,d.claimed_at,i.customer_id,i.number,e.occurred_at,b.timezone
    FROM nc_cadence_deliveries d JOIN nc_invoices i ON i.id=d.invoice_id JOIN nc_customers c ON c.id=i.customer_id
    JOIN nc_business b ON b.singleton=1
    LEFT JOIN nc_cadence_mail_events e ON e.delivery_id=d.id AND e.event=?
    WHERE d.mail_provider='resend' AND d.recipient=? AND c.status='active' AND c.erased_at IS NULL
      AND ((d.status='accepted' AND d.provider_ref=?) OR (d.status='sending' AND d.claimed_at>=?))
    ORDER BY d.status='accepted' DESC LIMIT 1`, type, recipient, reference, at - MAIL_EVENT_TOLERANCE)
  if (!row) return null
  if (row.occurred_at !== null || occurred < row.claimed_at - MAIL_EVENT_TOLERANCE) return eventResponse(204)
  if (row.status === 'sending') return eventResponse(503)

  const task = type === 'email.bounced' ? newId() : null
  try {
    await commit(env, [
      guard(env, 'cadence_mail_event_recorded', `EXISTS(SELECT 1 FROM nc_cadence_deliveries d
        JOIN nc_invoices i ON i.id=d.invoice_id JOIN nc_customers c ON c.id=i.customer_id
        WHERE d.id=? AND d.status='accepted' AND c.status='active' AND c.erased_at IS NULL)
        AND NOT EXISTS(SELECT 1 FROM nc_cadence_mail_events WHERE delivery_id=? AND event=?)`, row.id, row.id, type),
      ...(task ? [stmt(env, `INSERT INTO nc_tasks(id,customer_id,invoice_id,title,due_date,status,created_by,created_at)
        VALUES(?,?,?,?,?,'open','system:cadences',?)`, task, row.customer_id, row.invoice_id,
        `Check billing contact for bounced reminder on ${row.number}`, today(row.timezone, at), at)] : []),
      stmt(env, 'INSERT INTO nc_cadence_mail_events(delivery_id,event,occurred_at,task_id) VALUES(?,?,?,?)', row.id, type, occurred, task),
    ], { actor: 'system:cadences', action: 'cadence.mail.event', subject: row.id,
      detail: { invoice: row.invoice_id, stage: row.stage, type, occurred, task } })
  } catch (error) {
    if (!(error instanceof NectarError) || !['cadence_mail_event_recorded', 'precondition_failed'].includes(error.code)) throw error
  }
  return eventResponse(204)
}

/** The provider signature authenticates the event; the stored provider reference
 * and frozen envelope identify the affected delivery inside this installation. */
export async function invoiceMailEvent(request: Request, env: Bindings) {
  if (new URL(request.url).pathname !== '/api/nectar/mail/resend-events') return null
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { ...portalHeaders, allow: 'POST' } })
  if (!env.MAIL_RESEND_WEBHOOK_SECRET) return eventResponse(404)
  let rawBody: Uint8Array
  try { rawBody = await boundedBody(request) } catch (error) {
    if (error instanceof NectarError) return eventResponse(error.status)
    throw error
  }
  const at = clockInstant(env)
  if (!await verifyWebhook({ provider: 'resend', rawBody, headers: request.headers, key: env.MAIL_RESEND_WEBHOOK_SECRET, now: at })) return eventResponse(401)
  let event: Row
  try { event = JSON.parse(new TextDecoder().decode(rawBody)) } catch { return eventResponse(400) }
  const column = eventColumns.get(event?.type)
  if (!column) return eventResponse(204)
  const data = event.data, recipients: unknown = data?.to, reference = data?.email_id
  if (typeof reference !== 'string' || !reference.trim() || reference.length > 255 || !Array.isArray(recipients) || !recipients.length ||
      recipients.some(address => typeof address !== 'string')) return eventResponse(400)
  const occurred = Date.parse(event.created_at)
  if (!Number.isFinite(occurred) || occurred > at + MAIL_EVENT_TOLERANCE) return eventResponse(400)
  const row = await one(env, `SELECT n.*,a.basis_json FROM nc_billing_notices n JOIN nc_billing_notice_authority a ON a.id=n.id
    JOIN nc_customers c ON c.id=n.customer_id WHERE n.mail_provider='resend' AND n.provider_ref=? AND n.kind IN ('invoice_issued','invoice_resend')
    AND c.status='active' AND c.erased_at IS NULL`, reference)
  if (!row) {
    if (recipients.length === 1 && (event.type === 'email.delivered' || event.type === 'email.bounced')) {
      const response = await cadenceMailEvent(env, { type: event.type, reference, recipient: recipients[0].toLowerCase(), occurred, at })
      if (response) return response
    }
    // A callback can arrive before the provider response is committed.
    return eventResponse(await one(env, "SELECT 1 FROM nc_billing_notices WHERE mail_provider='resend' AND status='sending' AND claimed_at>=?", at - MAIL_EVENT_TOLERANCE) ? 503 : 204)
  }
  const basis = JSON.parse(row.basis_json), message = row.kind === 'invoice_issued' ? basis : basis.message
  const envelope = [...message.to, ...message.cc, ...message.bcc]
  if (row[column] !== null || occurred < row.claimed_at - MAIL_EVENT_TOLERANCE || !recipients.every(address => envelope.includes(address.toLowerCase()))) return eventResponse(204)
  const isBounce = column === 'bounced_at'
  const business = isBounce ? await one(env, 'SELECT timezone FROM nc_business WHERE singleton=1') : null
  try {
    await commit(env, [
      guard(env, 'invoice_delivery_event_recorded', `EXISTS(SELECT 1 FROM nc_billing_notices n JOIN nc_customers c ON c.id=n.customer_id
        WHERE n.id=? AND n.${column} IS NULL AND c.status='active' AND c.erased_at IS NULL)`, row.id),
      stmt(env, `UPDATE nc_billing_notices SET ${column}=? WHERE id=?`, occurred, row.id),
      ...(isBounce ? [stmt(env, `INSERT INTO nc_tasks(id,customer_id,invoice_id,title,due_date,status,created_by,created_at)
        VALUES(?,?,?,'Fix bounced invoice billing contact',?,'open','system:invoice-delivery',?) ON CONFLICT(id) DO NOTHING`,
      `invoice-bounce-${row.invoice_id}`, row.customer_id, row.invoice_id, today(business!.timezone, at), at)] : []),
    ], { actor: 'system:invoice-delivery', action: 'invoice.delivery.event', subject: row.id, detail: { invoice: row.invoice_id, type: event.type, occurred } })
  } catch (error) {
    if (!(error instanceof NectarError) || !['invoice_delivery_event_recorded', 'precondition_failed'].includes(error.code)) throw error
  }
  return eventResponse(204)
}
