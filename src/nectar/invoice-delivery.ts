import type { Bindings } from '../auth.server'
import { operatorMail } from '../mail.server.mjs'
import { actorLabel, requireMember, type Actor } from './actor'
import { collectibleInvoice } from './cadence-holds'
import { activeFinanceGuard, cadenceSourceGuard, cadenceSourceSequence } from './cadence-policy'
import { clockInstant } from './clock'
import { all, canonical, commit, fingerprint, guard, insist, NectarError, newId, one, parseJson, sha256Hex, stmt, type Row } from './core'
import { addDays, zonedStart } from './dates'
import type { Input } from './input'
import { invoicePdf } from './invoice-pdf'
import { customerText } from './locale'
import { b64url } from './mfa-crypto'
import { portalData } from './portal-data'
import { h } from './ui/html'

export const INVOICE_LINK_LIFETIME = 30 * 86400_000
const RESEND_REVIEW_LIFETIME = 30 * 60_000
const DISPUTE_RECHECK = 15 * 60_000
const SYSTEM = 'system:invoice-delivery'
export const INVOICE_MAILBOX = /^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/
const RESENDABLE = ['accepted', 'rejected', 'rate_limited', 'suppressed', 'blocked']
const CLAIM_CONFLICTS = ['cadence_source_changed', 'invoice_delivery_already_claimed', 'precondition_failed']
const BLOCKING_ERRORS = [
  'invoice_delivery_expired', 'invoice_delivery_unavailable', 'invoice_delivery_held', 'invoice_delivery_recipient_required',
  'invoice_delivery_source_changed', 'invoice_delivery_transport_unavailable', 'invoice_pdf_character_unsupported', 'not_found', 'invoice_not_found',
]

export async function invoiceDeliverySettings(env: Bindings) {
  return (await one(env, "SELECT sender,revision,archive_email FROM nc_billing_notice_settings WHERE kind='invoice_issued'"))!
}

export function invoiceDeliveryTransportAvailable(env: Bindings) {
  if (!env.MAIL_FROM) return false
  if (env.RER_DEMO === '1' || (env.AUTH_LOCAL === 'true' && env.MAIL_PROVIDER === 'development')) return true
  return !!env.MAIL_API_KEY && (env.MAIL_PROVIDER === 'resend' || env.MAIL_PROVIDER === 'sendgrid' ||
    (env.MAIL_PROVIDER === 'cloudflare' && !!env.MAIL_ACCOUNT_ID))
}

async function envelope(env: Bindings, settings: Row, invoice: Row, customer: Row, merchant: string, corrected?: string) {
  const contacts = corrected ? [] : await all(env,
    "SELECT email,role FROM nc_contacts WHERE customer_id=? AND role IN ('billing','billing_cc') ORDER BY email", customer.id)
  const primary = corrected ? [corrected] : [customer.billing_email, ...contacts.filter(c => c.role === 'billing').map(c => c.email)]
  const to = [...new Set(primary.map(email => email.toLowerCase()))]
  const cc = [...new Set(contacts.filter(c => c.role === 'billing_cc').map(c => c.email.toLowerCase()))].filter(email => !to.includes(email))
  const archive = settings.archive_email
  const bcc = archive && ![...to, ...cc].includes(archive) ? [archive] : []
  const L = customerText(customer.language, invoice.currency)
  const values = { invoice: invoice.number, merchant, amount: L.money(invoice.total_cents), date: L.day(invoice.due_date) }
  return {
    customerRevision: customer.revision, settingsRevision: settings.revision, origin: env.AUTH_ORIGIN,
    to, cc, bcc, language: L.tag, subject: L.t('billing_notice.invoice_issued.subject', values),
    body: L.t('billing_notice.invoice_issued.body', values), linkLabel: L.t('billing_notice.invoice_issued.link'),
    mailBinding: await fingerprint([env.MAIL_PROVIDER, env.MAIL_FROM, env.MAIL_API_KEY, env.MAIL_ACCOUNT_ID, env.RER_DEMO]),
  }
}
type Envelope = Awaited<ReturnType<typeof envelope>>
type Review = { message: Envelope; hold: string; pdfHash: string }

async function reserve(env: Bindings, invoice: Row, message: Envelope, kind: string, event: string, status: string, at: number, expires: number, review?: Review, actor?: Actor, existing?: Row) {
  const id = existing?.id ?? newId(), basis = canonical(review ? { ...review, nonce: newId() } : message), hash = await sha256Hex(basis)
  const { to, cc, bcc, subject, body } = message
  const snapshot = canonical({ to, cc, bcc, subject, body })
  const statements = existing ? [
    guard(env, 'invoice_delivery_already_claimed', "EXISTS(SELECT 1 FROM nc_billing_notices WHERE id=? AND status='prepared' AND claimed_at IS NULL AND basis_hash=?)", id, existing.basis_hash),
    stmt(env, `UPDATE nc_billing_notices SET recipient=?,language=?,basis_hash=?,prepared_at=?,expires_at=?,invoice_message_json=? WHERE id=?`,
      message.to[0], message.language, hash, at, expires, snapshot, id),
  ] : [
    stmt(env, `INSERT INTO nc_billing_notices(id,kind,invoice_id,customer_id,event_key,recipient,language,amount_cents,basis_hash,status,prepared_at,expires_at,invoice_message_json)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, kind, invoice.id, invoice.customer_id, event, message.to[0], message.language, invoice.total_cents, hash, status, at, expires, snapshot),
  ]
  statements.push(stmt(env, `INSERT INTO nc_billing_notice_authority(id,customer_id,owner_session_id,basis_json,subject,body) VALUES(?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET owner_session_id=excluded.owner_session_id,basis_json=excluded.basis_json,subject=excluded.subject,body=excluded.body`,
    id, invoice.customer_id, actor?.sessionId ?? '', basis, subject, body))
  return { id, hash, statements }
}

/** Called inside the issue batch. Off applies prospectively and never backfills. */
export async function reserveIssuedInvoice(env: Bindings, invoice: Row, customer: Row, merchant: string) {
  const settings = await invoiceDeliverySettings(env)
  const policy = guard(env, 'invoice_delivery_settings_changed',
    "EXISTS(SELECT 1 FROM nc_billing_notice_settings WHERE kind='invoice_issued' AND revision=?)", settings.revision)
  if (settings.sender !== 'nectar' || customer.status !== 'active' || customer.erased_at) return [policy]
  const message = await envelope(env, settings, invoice, customer, merchant), at = clockInstant(env)
  return [policy, ...(await reserve(env, invoice, message, 'invoice_issued', invoice.id, 'pending', at, at + INVOICE_LINK_LIFETIME)).statements]
}

async function currentInvoiceMail(env: Bindings, invoiceId: string, corrected?: string) {
  const invoice = await collectibleInvoice(env, invoiceId)
  const customer = await one(env, "SELECT * FROM nc_customers WHERE id=? AND status='active' AND erased_at IS NULL", invoice.customer_id)
  const settings = await invoiceDeliverySettings(env)
  insist(customer && settings.sender === 'nectar' &&
    !await one(env, 'SELECT 1 FROM nc_erased_records WHERE record_id IN (?,?)', invoiceId, customer.id), 'invoice_delivery_unavailable', 409)
  const retryAfter = invoice.balance_cents > 0 && (invoice.paused
    ? zonedStart(addDays(invoice.promise!.pay_date, 1), invoice.business.timezone)
    : invoice.disputedCents > 0 ? clockInstant(env) + DISPUTE_RECHECK : null)
  insist(!invoice.hold && !invoice.disputedCents, 'invoice_delivery_held', 409, retryAfter || undefined)
  const data = await portalData(env, { customer: customer.id }, invoiceId)
  const message = await envelope(env, settings, invoice, customer, data.merchant!.legal_name, corrected)
  insist([...message.to, ...message.cc, ...message.bcc].every(email => INVOICE_MAILBOX.test(email)), 'invoice_delivery_recipient_required', 409)
  const pdf = invoicePdf(data)
  return { invoice, message, pdf, review: { message, hold: invoice.basis, pdfHash: await sha256Hex(pdf) } }
}

const noticeSql = `SELECT n.*,a.basis_json,a.subject,a.body FROM nc_billing_notices n
  JOIN nc_billing_notice_authority a ON a.id=n.id`

const deliverySnapshot = (row: Row) => parseJson<Pick<Envelope, 'to' | 'cc' | 'bcc' | 'subject' | 'body'> | null>(row.invoice_message_json, null)
export const invoiceDeliveryOriginalCanResend = (row: Row) => row.messageAvailable &&
  (RESENDABLE.includes(row.status) || row.status === 'pending' && !row.localAuthority)

export async function invoiceEmailHistory(env: Bindings, invoice: string): Promise<Row[]> {
  const rows = await all(env, `SELECT n.*,a.id IS NOT NULL AS local_authority FROM nc_billing_notices n
    LEFT JOIN nc_billing_notice_authority a ON a.id=n.id
    WHERE n.invoice_id=? AND n.kind IN ('invoice_issued','invoice_resend')
    ORDER BY CASE n.kind WHEN 'invoice_issued' THEN 0 ELSE 1 END`, invoice)
  return rows.map(({ invoice_message_json, local_authority, ...row }) => {
    const message = deliverySnapshot({ invoice_message_json })
    return { ...row, ...(message ?? { to: [row.recipient], cc: [], bcc: [], subject: null, body: null }),
      messageAvailable: !!message, localAuthority: !!local_authority }
  })
}

export async function prepareInvoiceResend(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  input.only(['invoice', 'recipient', 'returnTo'])
  const seq = await cadenceSourceSequence(env)
  const invoiceId = input.text('invoice', { max: 100 }), recipient = input.text('recipient').toLowerCase()
  insist(INVOICE_MAILBOX.test(recipient), 'invoice_delivery_recipient_required')
  const original = (await invoiceEmailHistory(env, invoiceId))[0]
  insist(original && invoiceDeliveryOriginalCanResend(original), 'invoice_delivery_resend_unavailable', 409)
  const existing = await one(env, "SELECT id,status,basis_hash FROM nc_billing_notices WHERE kind='invoice_resend' AND event_key=?", original.id)
  insist(!existing || existing.status === 'prepared', 'invoice_delivery_resend_unavailable', 409)
  insist(![...original.to, ...original.cc, ...original.bcc].includes(recipient), 'invoice_delivery_recipient_unchanged', 409)
  const { invoice, message, review } = await currentInvoiceMail(env, invoiceId, recipient)
  const at = clockInstant(env)
  const { id, hash, statements } = await reserve(env, invoice, message, 'invoice_resend', original.id, 'prepared', at, at + RESEND_REVIEW_LIFETIME, review, actor, existing ?? undefined)
  await commit(env, [activeFinanceGuard(env, actor), cadenceSourceGuard(env, seq),
    ...(!existing ? [guard(env, 'invoice_delivery_resend_unavailable', "NOT EXISTS(SELECT 1 FROM nc_billing_notices WHERE kind='invoice_resend' AND event_key=?)", original.id)] : []),
    ...statements], { actor: actorLabel(actor), action: 'invoice.delivery.prepare', subject: id, detail: { invoice: invoiceId, original: original.id, basisHash: hash, replacedBasis: existing?.basis_hash } })
  return { id, basis: hash, recipient, subject: message.subject, body: message.body, bcc: message.bcc }
}

async function submitInvoiceMail(env: Bindings, row: Row, current: Awaited<ReturnType<typeof currentInvoiceMail>>, seq: number, actor?: Actor) {
  const { message, pdf } = current
  const at = clockInstant(env), key = b64url(crypto.getRandomValues(new Uint8Array(32)))
  const url = new URL(`/invoice-delivery/${row.id}`, message.origin)
  url.searchParams.set('key', key)
  const mail = operatorMail(env), from = env.MAIL_FROM
  insist(mail && from && invoiceDeliveryTransportAvailable(env),
    'invoice_delivery_transport_unavailable', 409)
  await commit(env, [cadenceSourceGuard(env, seq), ...(actor ? [activeFinanceGuard(env, actor)] : []),
    guard(env, 'invoice_delivery_already_claimed', `EXISTS(SELECT 1 FROM nc_billing_notices WHERE id=? AND status=? AND basis_hash=? AND claimed_at IS NULL AND expires_at>?)`,
      row.id, actor ? 'prepared' : 'pending', row.basis_hash, at),
    stmt(env, "UPDATE nc_billing_notices SET status='sending',claimed_at=?,mail_provider=?,next_attempt_at=NULL WHERE id=?",
      at, env.RER_DEMO === '1' ? 'development' : env.MAIL_PROVIDER, row.id),
    stmt(env, 'UPDATE nc_billing_notice_authority SET delivery_key_hash=? WHERE id=?', await sha256Hex(key), row.id),
  ], { actor: actor ? actorLabel(actor) : SYSTEM, action: 'invoice.delivery.claim', subject: row.id, detail: { invoice: row.invoice_id, basisHash: row.basis_hash } })
  let status = 'uncertain', provider: string | null = null
  try {
    const result = await mail.send({
      deliveryId: `invoice-delivery-${row.id}`, from, to: message.to, ...(message.cc.length ? { cc: message.cc } : {}),
      ...(message.bcc.length ? { bcc: message.bcc } : {}), subject: message.subject,
      text: `${message.body}\n\n${message.linkLabel}: ${url}`,
      html: h`<!doctype html><html lang="${message.language}"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font:16px/1.5 sans-serif;margin:24px;overflow-wrap:anywhere"><p>${message.body}</p><p><a href="${url.href}" style="display:inline-block;padding:12px 0">${message.linkLabel}</a></p></body></html>`.html,
      headers: { 'Auto-Submitted': 'auto-generated' },
      attachments: [{ filename: 'invoice.pdf', contentType: 'application/pdf', content: pdf }],
    })
    status = result.status === 'development' ? 'suppressed' : result.status
    provider = result.providerMessageId
  } catch { /* A lost response never authorizes another submission. */ }
  await commit(env, [
    guard(env, 'invoice_delivery_outcome_changed', "EXISTS(SELECT 1 FROM nc_billing_notices WHERE id=? AND status='sending')", row.id),
    stmt(env, 'UPDATE nc_billing_notices SET status=?,provider_ref=?,finished_at=? WHERE id=?', status, provider, clockInstant(env), row.id),
  ], { actor: actor ? actorLabel(actor) : SYSTEM, action: 'invoice.delivery.outcome', subject: row.id, detail: { invoice: row.invoice_id, status, provider } })
  return { id: row.id, status }
}

export async function approveInvoiceResend(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  input.only(['notice', 'basis_hash', 'confirm', 'returnTo'])
  const seq = await cadenceSourceSequence(env)
  const row = await one(env, `${noticeSql} WHERE n.id=? AND n.kind='invoice_resend'`, input.text('notice', { max: 100 }))
  insist(row?.status === 'prepared' && row.expires_at > clockInstant(env) && input.flag('confirm') &&
    input.text('basis_hash', { max: 100 }) === row.basis_hash, 'invoice_delivery_review_required', 409)
  const current = await currentInvoiceMail(env, row.invoice_id, row.recipient)
  const { message, hold, pdfHash } = JSON.parse(row.basis_json) as Review
  insist(canonical(current.review) === canonical({ message, hold, pdfHash }), 'invoice_delivery_source_changed', 409)
  return submitInvoiceMail(env, row, current, seq, actor)
}

export async function runInvoiceDelivery(env: Bindings) {
  const at = clockInstant(env)
  const pending = await all(env, `${noticeSql} WHERE n.kind='invoice_issued' AND n.status='pending'
    AND COALESCE(n.next_attempt_at,0)<=? ORDER BY COALESCE(n.next_attempt_at,0),n.prepared_at,n.id LIMIT 20`, at)
  for (const row of pending) {
    const seq = await cadenceSourceSequence(env)
    try {
      insist(row.expires_at > clockInstant(env), 'invoice_delivery_expired', 409)
      const current = await currentInvoiceMail(env, row.invoice_id)
      insist(canonical(current.message) === row.basis_json, 'invoice_delivery_source_changed', 409)
      await submitInvoiceMail(env, row, current, seq)
    } catch (error) {
      if (!(error instanceof NectarError)) throw error
      if (CLAIM_CONFLICTS.includes(error.code)) continue
      if (!BLOCKING_ERRORS.includes(error.code)) throw error
      const retryAt = error.code === 'invoice_delivery_held' && typeof error.detail === 'number'
        ? Math.min(row.expires_at, error.detail) : null
      try {
        await commit(env, [cadenceSourceGuard(env, seq),
          guard(env, 'invoice_delivery_already_claimed', `EXISTS(SELECT 1 FROM nc_billing_notices
            WHERE id=? AND status='pending' AND COALESCE(next_attempt_at,0)<=?)`, row.id, at),
          retryAt === null
            ? stmt(env, "UPDATE nc_billing_notices SET status='blocked',finished_at=?,next_attempt_at=NULL WHERE id=?", clockInstant(env), row.id)
            : stmt(env, 'UPDATE nc_billing_notices SET next_attempt_at=? WHERE id=?', retryAt, row.id),
        ], { actor: SYSTEM, action: retryAt === null ? 'invoice.delivery.blocked' : 'invoice.delivery.deferred',
          subject: row.id, detail: { invoice: row.invoice_id, reason: error.code, retryAt } })
      } catch (conflict) {
        if (!(conflict instanceof NectarError) || !CLAIM_CONFLICTS.includes(conflict.code)) throw conflict
      }
    }
  }
}
