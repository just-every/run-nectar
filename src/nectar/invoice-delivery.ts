import type { Bindings } from '../auth.server'
import { operatorMail } from '../mail.server.mjs'
import { runningPair } from '../modules/agent-door/pairing.ts'
import { actorLabel, requireMember, type Actor } from './actor'
import { PAID_SQL, PROCESSOR_REVERSED_SQL } from './balance-sql'
import { collectibleInvoice } from './cadence-holds'
import { activeFinanceGuard, cadenceSourceGuard, cadenceSourceSequence } from './cadence-policy'
import { clockInstant } from './clock'
import { all, canonical, commit, fingerprint, guard, insist, NectarError, newId, one, parseJson, sha256Hex, stmt, type Audit, type Row } from './core'
import { addDays, zonedStart } from './dates'
import type { Input } from './input'
import { CLOSED_CODES, deliveryOutcomes, deliveryState, deliverySummary, envelopeRecipients, NOT_TAKEN, optedOut, type DeliveryOutcome } from './invoice-delivery-status'
import { addressesOnRecord, INVOICE_LINK_LIFETIME } from './invoice-link'
import { invoicePdf } from './invoice-pdf'
import { customerText } from './locale'
import { b64url } from './mfa-crypto'
import { portalData } from './portal-data'
import { heldText } from './portal-page'
import { transferInstructionFacts } from './transfer-instruction-presentation'
import { h } from './ui/html'

/** How long a queued original may wait for a promise, a dispute or a Stop to end. */
const QUEUE_LIFETIME = 30 * 86400_000
const SUBMITTING = 10 * 60_000
const RESEND_REVIEW_LIFETIME = 30 * 60_000
const DISPUTE_RECHECK = 15 * 60_000
const SYSTEM = 'system:invoice-delivery'
export const INVOICE_MAILBOX = /^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/
const RESENDABLE = ['accepted', 'rejected', 'rate_limited', 'suppressed', 'blocked']
const CLAIM_CONFLICTS = ['invoice_delivery_stopped', 'cadence_source_changed', 'invoice_delivery_already_claimed', 'precondition_failed']
const BLOCKING_ERRORS = [
  'invoice_delivery_expired', 'invoice_delivery_unavailable', 'invoice_delivery_held', 'invoice_delivery_recipient_required',
  'invoice_delivery_source_changed', 'invoice_delivery_transport_unavailable', 'invoice_pdf_character_unsupported', 'not_found', 'invoice_not_found',
]

export async function invoiceDeliverySettings(env: Bindings) {
  return (await one(env, "SELECT sender,revision,archive_email FROM nc_billing_notice_settings WHERE kind='invoice_issued'"))!
}

/** The Business relay takes one recipient and no attachment, so its mail carries
 * the private links and payment details that the PDF would have carried. */
export const relaysInvoices = (env: Bindings) => env.MAIL_PROVIDER === 'rer' && env.RER_DEMO !== '1'

export function invoiceDeliveryTransportAvailable(env: Bindings) {
  if (!env.MAIL_FROM) return false
  if (env.RER_DEMO === '1' || (env.AUTH_LOCAL === 'true' && env.MAIL_PROVIDER === 'development')) return true
  if (relaysInvoices(env)) return !!env.MAIL_API_KEY && !!env.MAIL_RELAY_URL
  return !!env.MAIL_API_KEY && (env.MAIL_PROVIDER === 'resend' || env.MAIL_PROVIDER === 'sendgrid' ||
    (env.MAIL_PROVIDER === 'cloudflare' && !!env.MAIL_ACCOUNT_ID))
}

/** Stopped, or paired settings and policy that name different installations: the agent door counts both as stopped. */
export const businessStopped = (env: Bindings) => one(env, `SELECT 1 FROM bs_settings WHERE singleton=1 AND (stopped=1
  OR (document IS NOT NULL AND EXISTS(SELECT 1 FROM agent_door_state WHERE id=1) AND NOT ${runningPair}))`)

/** The addresses an invoice goes to: the billing email with its billing contacts, and those that get a copy. */
async function invoiceRecipients(env: Bindings, customer: Row) {
  const contacts = await all(env,
    "SELECT email,role FROM nc_contacts WHERE customer_id=? AND role IN ('billing','billing_cc') ORDER BY email", customer.id)
  const to: string[] = [...new Set<string>([customer.billing_email, ...contacts.filter(c => c.role === 'billing').map(c => c.email)].map(email => email.toLowerCase()))]
  return { to, cc: [...new Set<string>(contacts.filter(c => c.role === 'billing_cc').map(c => c.email.toLowerCase()))].filter(email => !to.includes(email)) }
}

/** What is already settled and what is still owed, once part of an invoice is. A credit is never called a payment. */
export async function partPaid(env: Bindings, invoice: Row, L: ReturnType<typeof customerText>) {
  const settled = invoice.total_cents - invoice.balance_cents
  if (invoice.balance_cents <= 0 || settled <= 0) return null
  const paid = await one(env, `SELECT COALESCE((SELECT SUM(amount_cents) FROM nc_allocations WHERE invoice_id=i.id),0)-${PROCESSOR_REVERSED_SQL} AS cents FROM nc_invoices i WHERE i.id=?`, invoice.id)
  return L.t(paid!.cents === settled ? 'billing_notice.part_paid' : 'billing_notice.part_settled', { paid: L.money(settled), owed: L.money(invoice.balance_cents) })
}

/** `paid` is present only once the invoice is paid, and then the words ask for nothing. `part` says what is still owed
 * on one that is paid in part, and `copy` that the customer already has this invoice. */
async function envelope(env: Bindings, settings: Row, invoice: Row, customer: Row, merchant: string, corrected?: string[], archived = false, paid?: { refundedCents: number; on: string }, part?: string | null, copy = false) {
  const relay = relaysInvoices(env)
  const { to, cc } = corrected ? { to: corrected, cc: [] as string[] } : await invoiceRecipients(env, customer)
  const archive = archived ? '' : settings.archive_email
  const bcc = archive && ![...to, ...cc].includes(archive) ? [archive] : []
  const L = customerText(customer.language, invoice.currency)
  const values = { invoice: invoice.number, merchant, amount: L.money(invoice.total_cents), date: L.day(invoice.due_date), paid: paid ? L.day(paid.on) : '', days: INVOICE_LINK_LIFETIME / 86400_000 }
  const words = `billing_notice.invoice_issued.${paid ? 'paid_' : ''}` as const, body = L.t(`${words}${relay ? 'body_link' : 'body'}`, values)
  const said = [...(copy ? [L.t('billing_notice.invoice_issued.copy')] : []), body, ...(part ? [part] : []),
    ...(paid?.refundedCents ? [L.t('billing_notice.invoice_issued.paid_refunded', { merchant, refunded: L.money(paid.refundedCents) })] : [])]
  return {
    customerRevision: customer.revision, settingsRevision: settings.revision, origin: env.AUTH_ORIGIN,
    to, cc, bcc, language: L.tag, subject: L.t(copy && !paid ? 'billing_notice.invoice_issued.copy_subject' : `${words}subject`, values),
    body: said.join(' '),
    linkLabel: L.t('billing_notice.invoice_issued.link'), ...(paid ? { paid: true } : {}), ...(copy ? { copy: true } : {}),
    ...(corrected && !await addressesOnRecord(env, customer.id, to) ? { offRecord: true } : {}),
    mailBinding: await fingerprint([env.MAIL_PROVIDER, env.MAIL_FROM, env.MAIL_API_KEY, env.MAIL_ACCOUNT_ID, env.RER_DEMO, ...(relay ? [env.MAIL_RELAY_URL] : [])]),
  }
}
type Envelope = Awaited<ReturnType<typeof envelope>>
type Review = { message: Envelope; hold: string; pdfHash: string }

async function reserve(env: Bindings, invoice: Row, message: Envelope, kind: string, event: string, status: string, at: number, expires: number, review?: Review, actor?: Actor, existing?: Row) {
  const id = existing?.id ?? newId(), basis = canonical(review ? { ...review, nonce: newId() } : message), hash = await sha256Hex(basis)
  const { to, cc, bcc, subject, body, paid, copy } = message
  const snapshot = canonical({ to, cc, bcc, subject, body, ...(paid ? { paid } : {}), ...(copy ? { copy } : {}) })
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
  return [policy, ...(await reserve(env, invoice, message, 'invoice_issued', invoice.id, 'pending', at, at + QUEUE_LIFETIME)).statements]
}

export const invoicePaid = async (env: Bindings, invoice: string) =>
  !!await one(env, `SELECT 1 FROM nc_invoices i WHERE i.id=? AND i.status='issued' AND ${PAID_SQL}`, invoice)

/** How the customer pays one invoice: the same details its PDF prints, never details of Nectar's own. */
export function paymentDetails(data: Awaited<ReturnType<typeof portalData>>, L: ReturnType<typeof customerText>): string[] {
  const { memo, branding } = data.content!, transfer = data.invoices[0].transferInstructions
  return [memo, branding.remitTo, ...(transfer ? [[L.t('transfer.heading'), L.t('transfer.testMode'),
    ...transferInstructionFacts(transfer, L).map(([label, value]) => `${label}: ${value}`)].join('\n')] : [])].filter(Boolean)
}

/** Never set up, "Off" only means that Nectar mails no invoice by itself. An owner who then turned it off wants no invoice mail. */
const invoiceMailTurnedOff = (settings: Row) => settings.sender !== 'nectar' && settings.revision > 0

/** `asked` is a call for this one invoice, which the owner allows apart from the setting for mail at issue. */
async function currentInvoiceMail(env: Bindings, invoiceId: string, corrected?: string[], asked?: { copy: boolean }) {
  const invoice = await collectibleInvoice(env, invoiceId)
  const customer = await one(env, "SELECT * FROM nc_customers WHERE id=? AND status='active' AND erased_at IS NULL", invoice.customer_id)
  const settings = await invoiceDeliverySettings(env)
  insist(customer && (asked ? !invoiceMailTurnedOff(settings) : settings.sender === 'nectar') &&
    !await one(env, 'SELECT 1 FROM nc_erased_records WHERE record_id IN (?,?)', invoiceId, customer.id), 'invoice_delivery_unavailable', 409)
  const retryAfter = invoice.balance_cents > 0 && (invoice.paused
    ? zonedStart(addDays(invoice.promise!.pay_date, 1), invoice.business.timezone)
    : invoice.disputedCents > 0 ? clockInstant(env) + DISPUTE_RECHECK : null)
  const paid = invoice.hold === 'paid' && await invoicePaid(env, invoiceId)
  insist((!invoice.hold || paid) && !invoice.disputedCents, 'invoice_delivery_held', 409, retryAfter || undefined)
  const data = await portalData(env, { customer: customer.id }, invoiceId)
  // Trying a refused address again must not mail the archive a second copy.
  const earlier = corrected ? (await deliveryRows(env, invoiceId)).filter(row => row.claimed_at !== null || row.status === 'blocked').flatMap(deliveryOutcomes) : []
  const archived = !!corrected && earlier.some(item => corrected.includes(item.email)) &&
    earlier.some(item => item.email === settings.archive_email && !NOT_TAKEN.includes(deliveryState(item.status)))
  const asIssued = await envelope(env, settings, invoice, customer, data.merchant!.legal_name, corrected, archived)
  const L = customerText(customer.language, invoice.currency), part = await partPaid(env, invoice, L)
  const words = paid || part || asked?.copy ? await envelope(env, settings, invoice, customer, data.merchant!.legal_name, corrected, archived,
    paid ? { refundedCents: data.invoices[0].refunded_cents, on: data.invoices[0].paid_on } : undefined, part, asked?.copy) : asIssued
  const held = paid ? 0 : data.invoices[0].held_credit_cents, correction = data.billedTo!.corrected
  // True when it is sent, so never part of what was reserved at issue.
  const message = { ...words, body: [words.body, ...(correction ? [L.t('billing_notice.invoice_issued.corrected', { date: L.day(correction.on) })] : []),
    ...(held ? [heldText(held, data.merchant!.legal_name, L)] : [])].join(' ') }
  insist([...message.to, ...message.cc, ...message.bcc].every(email => INVOICE_MAILBOX.test(email)), 'invoice_delivery_recipient_required', 409)
  const pdf = invoicePdf(data)
  const payment = relaysInvoices(env) && !paid ? paymentDetails(data, L) : []
  return { invoice, message, asIssued, pdf, payment, payHeading: L.t('billing_notice.invoice_issued.pay'), pdfLabel: L.t('invoice.pdf'), review: { message, hold: invoice.basis, pdfHash: await sha256Hex(pdf) } }
}

const noticeSql = `SELECT n.*,a.basis_json,a.subject,a.body FROM nc_billing_notices n
  JOIN nc_billing_notice_authority a ON a.id=n.id`

const deliverySnapshot = (row: Row) => parseJson<Pick<Envelope, 'to' | 'cc' | 'bcc' | 'subject' | 'body' | 'paid' | 'copy'> | null>(row.invoice_message_json, null)

const deliveryRows = (env: Bindings, invoice: string) => all(env, `SELECT n.*,a.id IS NOT NULL AS local_authority FROM nc_billing_notices n
  LEFT JOIN nc_billing_notice_authority a ON a.id=n.id
  WHERE n.invoice_id=? AND n.kind IN ('invoice_issued','invoice_resend')
  ORDER BY CASE n.kind WHEN 'invoice_issued' THEN 0 ELSE 1 END,n.prepared_at,n.rowid`, invoice)

export async function invoiceEmailHistory(env: Bindings, invoice: string): Promise<Row[]> {
  return (await deliveryRows(env, invoice)).map(row => {
    const { invoice_message_json, local_authority, ...rest } = row, message = deliverySnapshot(row)
    const { to, cc, bcc, subject, body } = message ?? { to: [row.recipient], cc: [], bcc: [], subject: null, body: null }
    return { ...rest, to, cc, bcc, subject, body, outcomes: deliveryOutcomes(row), messageAvailable: !!message, localAuthority: !!local_authority, ...(message?.paid ? { paid: true } : {}), ...(message?.copy ? { copy: true } : {}) }
  })
}

/** Status without addresses, for anyone who may already read the invoice. `notice` narrows it to one send. */
export const invoiceDeliveryStatus = async (env: Bindings, invoice: string, notice?: string) =>
  deliverySummary((await deliveryRows(env, invoice)).filter(row => !notice || row.id === notice))

/** Recipients who told the relay to stop, on any invoice or reminder, with the code it gave. */
export const closedRecipients = async (env: Bindings, emails: string[]) => new Map((await all(env, `SELECT email,MAX(code) AS code FROM (
    SELECT json_extract(o.value,'$.email') AS email,json_extract(o.value,'$.code') AS code
      FROM nc_billing_notices n,json_each(n.invoice_message_json,'$.outcomes') o WHERE n.kind IN ('invoice_issued','invoice_resend')
    UNION ALL SELECT d.recipient,json_extract(a.detail,'$.code') FROM nc_audit a JOIN nc_cadence_deliveries d ON d.id=a.subject
      WHERE a.action='cadence.mail.outcome' AND d.status='rejected' AND d.recipient IN (SELECT value FROM json_each(?2)))
  WHERE code IN (SELECT value FROM json_each(?1)) AND email IN (SELECT value FROM json_each(?2)) GROUP BY 1`,
  JSON.stringify(CLOSED_CODES), JSON.stringify(emails))).map(row => [row.email as string, row.code as string]))

/** Which send a new resend follows, and which addresses it may go to. A
 * recipient whose mail was taken, or may have been, or who opted out, never gets another.
 * A paid invoice reads differently from the open one, so its copy counts on its
 * own: it needs no earlier send, and an address that took the open invoice may take it once. */
export function invoiceResendOptions(history: Row[], paid = false) {
  const last = history.at(-1), prepared = last?.kind === 'invoice_resend' && last.status === 'prepared' ? last : null
  const sent = prepared ? history.slice(0, -1) : history, prior = sent.at(-1), latest = new Map<string, DeliveryOutcome[]>()
  for (const item of sent.flatMap(row => row.outcomes as DeliveryOutcome[])) latest.set(item.email, [...latest.get(item.email) ?? [], item])
  const refused = [...latest].filter(([, items]) => items.every(item => NOT_TAKEN.includes(deliveryState(item.status)) && !optedOut(item.code))).map(([email]) => email)
  const unknown = sent.some(row => row.claimed_at !== null && row.outcomes.some((item: DeliveryOutcome) => deliveryState(item.status) === 'unknown'))
  const corrected = !!prior?.messageAvailable && !unknown && (RESENDABLE.includes(prior.status) || prior.status === 'pending' && !prior.localAuthority) &&
    (prior.kind === 'invoice_issued' || prior.bounced_at !== null || NOT_TAKEN.includes(deliveryState(prior.status)))
  if (!paid) return { prepared, prior, refused: prior?.messageAvailable ? refused : [], corrected, known: [...latest.keys()] }
  // An original still queued goes out by itself, as paid.
  const queued = prior?.status === 'pending' && prior.localAuthority
  const taken = sent.flatMap(row => (row.outcomes as DeliveryOutcome[]).filter(item => row.paid && !NOT_TAKEN.includes(deliveryState(item.status)) || row.bounced_at !== null || optedOut(item.code)).map(item => item.email))
  return { prepared, prior, refused, corrected: !unknown && !queued, known: taken }
}

/** Where a person may deliberately send the invoice a second time: an address an earlier send
 * reached, may have reached or bounced from. Nothing while a send is queued or under way. */
export function invoiceAgainRecipients(history: Row[], at: number) {
  if (history.some(row => row.status === 'pending' && row.localAuthority || row.status === 'sending' && row.claimed_at > at - SUBMITTING)) return []
  const items = history.filter(row => row.claimed_at !== null).flatMap(row => row.outcomes as DeliveryOutcome[])
  const closed = new Set(items.filter(item => optedOut(item.code)).map(item => item.email))
  return [...new Set(items.filter(item => item.role !== 'archive' && !NOT_TAKEN.includes(deliveryState(item.status)) && !closed.has(item.email)).map(item => item.email))]
}

/** The checks a resend passes before any wording is built. The first copy of a paid invoice may follow no send at all.
 * `again` is a person's deliberate second send to the same address; an opt-out still refuses it. */
export async function resendTarget(env: Bindings, invoiceId: string, recipient: string, again = false) {
  insist(INVOICE_MAILBOX.test(recipient), 'invoice_delivery_recipient_required')
  const paid = await invoicePaid(env, invoiceId), history = await invoiceEmailHistory(env, invoiceId)
  const { prepared, prior, refused, corrected, known } = invoiceResendOptions(history, paid)
  const repeats = again && invoiceAgainRecipients(history, clockInstant(env)).includes(recipient)
  insist((prior || paid) && (corrected || refused.includes(recipient) || repeats), 'invoice_delivery_resend_unavailable', 409)
  insist((refused.includes(recipient) || !known.includes(recipient) || repeats) && !(await closedRecipients(env, [recipient])).size, 'invoice_delivery_recipient_unchanged', 409)
  return { existing: prepared, follows: prior?.id as string ?? invoiceId, current: await currentInvoiceMail(env, invoiceId, [recipient]) }
}

export async function prepareInvoiceResend(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  input.only(['invoice', 'recipient', 'again', 'returnTo'])
  const seq = await cadenceSourceSequence(env)
  const invoiceId = input.text('invoice', { max: 100 }), recipient = input.text('recipient').toLowerCase(), again = input.flag('again')
  const { existing, follows, current: { invoice, message, review, payment } } = await resendTarget(env, invoiceId, recipient, again)
  const at = clockInstant(env)
  const { id, hash, statements } = await reserve(env, invoice, message, 'invoice_resend', follows,'prepared', at, at + RESEND_REVIEW_LIFETIME, review, actor, existing ?? undefined)
  await commit(env, [activeFinanceGuard(env, actor), cadenceSourceGuard(env, seq),
    ...(!existing ? [guard(env, 'invoice_delivery_resend_unavailable', "NOT EXISTS(SELECT 1 FROM nc_billing_notices WHERE kind='invoice_resend' AND event_key=?)", follows)] : []),
    ...statements], { actor: actorLabel(actor), action: 'invoice.delivery.prepare', subject: id, detail: { invoice: invoiceId, original: follows, basisHash: hash, replacedBasis: existing?.basis_hash, ...(again ? { again } : {}) } })
  return { id, basis: hash, recipient, subject: message.subject, body: message.body, payment, bcc: message.bcc }
}

type InvoiceMail = Awaited<ReturnType<typeof currentInvoiceMail>>
/** The words of an invoice email, without the private links that are made as it goes out. */
const invoiceMailText = ({ message, payment, payHeading }: InvoiceMail) =>
  [message.body, ...(payment.length ? [`${payHeading}\n${payment.join('\n\n')}`] : [])].join('\n\n')

/** Closes the proposal a person approved in the same transaction that claims the send. */
export type DeliveryApproval = { statements: D1PreparedStatement[]; audit: Audit }

async function submitInvoiceMail(env: Bindings, row: Row, current: InvoiceMail, seq: number, actor?: Actor, approval?: DeliveryApproval) {
  const { message, pdf, payment } = current, relay = relaysInvoices(env)
  const at = clockInstant(env), key = b64url(crypto.getRandomValues(new Uint8Array(32)))
  const url = new URL(`/invoice-delivery/${row.id}`, message.origin)
  url.searchParams.set('key', key)
  const mail = operatorMail(env), from = env.MAIL_FROM
  insist(mail && from && invoiceDeliveryTransportAvailable(env),
    'invoice_delivery_transport_unavailable', 409)
  insist(!relay || !await businessStopped(env), 'invoice_delivery_stopped', 409)
  const closed = await closedRecipients(env, [...message.to, ...message.cc, ...message.bcc]), open = (emails: string[]) => emails.filter(email => !closed.has(email))
  const outcomes: DeliveryOutcome[] = envelopeRecipients(message).map(recipient => ({ ...recipient,
    ...(closed.has(recipient.email) ? { status: 'rejected', code: closed.get(recipient.email) } : { status: 'sending' }) }))
  await commit(env, [cadenceSourceGuard(env, seq), ...(actor?.kind === 'member' ? [activeFinanceGuard(env, actor)] : []), ...(approval?.statements ?? []),
    guard(env, 'invoice_delivery_already_claimed', `EXISTS(SELECT 1 FROM nc_billing_notices WHERE id=? AND status=? AND basis_hash=? AND claimed_at IS NULL AND expires_at>?)`,
      row.id, row.status, row.basis_hash, at),
    stmt(env, "UPDATE nc_billing_notices SET status='sending',claimed_at=?,mail_provider=?,next_attempt_at=NULL,invoice_message_json=json_set(invoice_message_json,'$.outcomes',json(?)) WHERE id=?",
      at, env.RER_DEMO === '1' ? 'development' : env.MAIL_PROVIDER, JSON.stringify(outcomes), row.id),
    stmt(env, 'UPDATE nc_billing_notice_authority SET delivery_key_hash=? WHERE id=?', await sha256Hex(key), row.id),
    // Paid, in full or in part, between issue and send: the record keeps the words that went out.
    ...(message.subject === row.subject && message.body === row.body ? [] : [
      stmt(env, `UPDATE nc_billing_notices SET invoice_message_json=json_set(invoice_message_json,'$.subject',?,'$.body',?${message.paid ? ",'$.paid',json('true')" : ''}) WHERE id=?`, message.subject, message.body, row.id),
      stmt(env, 'UPDATE nc_billing_notice_authority SET subject=?,body=? WHERE id=?', message.subject, message.body, row.id)]),
  ], [...(approval ? [approval.audit] : []), { actor: actor ? actorLabel(actor) : SYSTEM, action: 'invoice.delivery.claim', subject: row.id, detail: { invoice: row.invoice_id, basisHash: row.basis_hash, ...(message.paid ? { paid: true } : {}) } }])
  const button = (href: string, label: string) => h`<p><a href="${href}" style="display:inline-block;padding:12px 0">${label}</a></p>`
  const pdfUrl = new URL(url)
  pdfUrl.searchParams.set('format', 'pdf')
  const links = [[message.linkLabel, url.href], ...(relay ? [[current.pdfLabel, pdfUrl.href]] : [])]
  const content = {
    subject: message.subject,
    text: [invoiceMailText(current), links.map(([label, href]) => `${label}: ${href}`).join('\n')].join('\n\n'),
    html: h`<!doctype html><html lang="${message.language}"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font:16px/1.5 sans-serif;margin:24px;overflow-wrap:anywhere"><p>${message.body}</p>${payment.length
      ? h`<h2 style="font-size:18px">${current.payHeading}</h2>${payment.map(text => h`<p style="white-space:pre-line">${text}</p>`)}` : ''}${links.map(([label, href]) => button(href, label))}</body></html>`.html,
    headers: { 'Auto-Submitted': 'auto-generated' },
  }
  // The relay takes one recipient per message. Other services take the whole envelope once.
  const sends = relay ? outcomes.map(outcome => ({ to: open([outcome.email]), reached: [outcome] }))
    : [{ to: open(message.to), ...(open(message.cc).length ? { cc: open(message.cc) } : {}), ...(open(message.bcc).length ? { bcc: open(message.bcc) } : {}), reached: outcomes }]
  let status = 'sending'
  for (const [index, { reached, ...recipients }] of sends.entries()) {
    let result: Awaited<ReturnType<typeof mail.send>> | null = null
    // A Stop that lands between recipients holds the ones not yet submitted.
    const held = !recipients.to.length ? 'invoice_delivery_recipient_closed' : relay && index > 0 && await businessStopped(env) ? 'invoice_delivery_stopped' : null
    if (!held) try {
      result = await mail.send({ deliveryId: `invoice-delivery-${row.id}${index ? `-${index}` : ''}`, from, ...recipients, ...content,
        ...(relay ? {} : { attachments: [{ filename: 'invoice.pdf', contentType: 'application/pdf', content: pdf }] }) })
    } catch { /* A lost response never authorizes another submission. */ }
    for (const outcome of reached) {
      if (closed.has(outcome.email)) continue
      const own = result?.reason === 'outside_mail_off' ? 'blocked' : result?.recipientResults?.find(item => item.recipient.toLowerCase() === outcome.email)?.status ?? result?.status ?? (held ? 'blocked' : 'uncertain')
      Object.assign(outcome, { status: own === 'development' ? 'suppressed' : own, ref: result?.providerMessageId ?? null, ...(held ? { code: held } : result?.code ? { code: result.code } : {}) })
    }
    const done = index === sends.length - 1, billing = outcomes.filter(outcome => outcome.role === 'billing')
    // Whole-envelope services answer for the message. Relay mail follows its worst billing recipient.
    if (done) status = !relay ? result?.status === 'development' ? 'suppressed' : result?.status ?? (held ? 'rejected' : 'uncertain')
      : (['rejected', 'rate_limited', 'blocked', 'uncertain'].find(state => billing.some(outcome => outcome.status === state)) ?? 'accepted')
    const provider = billing.find(outcome => outcome.ref)?.ref ?? null
    await commit(env, [
      guard(env, 'invoice_delivery_outcome_changed', "EXISTS(SELECT 1 FROM nc_billing_notices WHERE id=? AND status='sending')", row.id),
      stmt(env, "UPDATE nc_billing_notices SET status=?,provider_ref=?,finished_at=?,invoice_message_json=json_set(invoice_message_json,'$.outcomes',json(?)) WHERE id=?",
        status, provider, done ? clockInstant(env) : null, JSON.stringify(outcomes), row.id),
    ], { actor: actor ? actorLabel(actor) : SYSTEM, action: 'invoice.delivery.outcome', subject: row.id,
      detail: { invoice: row.invoice_id, status: reached[0].status, provider: reached[0].ref, role: reached[0].role, code: reached[0].code } })
  }
  return { id: row.id, status }
}

export const approveInvoiceResend = (env: Bindings, actor: Actor, input: Input) => resendApproved(env, actor, input)

export async function resendApproved(env: Bindings, actor: Actor, input: Input, approval?: DeliveryApproval) {
  requireMember(actor, 'approve')
  input.only(['notice', 'basis_hash', 'confirm', 'returnTo'])
  const seq = await cadenceSourceSequence(env)
  const row = await one(env, `${noticeSql} WHERE n.id=? AND n.kind='invoice_resend'`, input.text('notice', { max: 100 }))
  insist(row?.status === 'prepared' && row.expires_at > clockInstant(env) && input.flag('confirm') &&
    input.text('basis_hash', { max: 100 }) === row.basis_hash, 'invoice_delivery_review_required', 409)
  const current = await currentInvoiceMail(env, row.invoice_id, [row.recipient])
  const { message, hold, pdfHash } = JSON.parse(row.basis_json) as Review
  insist(canonical(current.review) === canonical({ message, hold, pdfHash }), 'invoice_delivery_source_changed', 409)
  return submitInvoiceMail(env, row, current, seq, actor, approval)
}

/** Why a call sends nothing. `refused` names the reason; the words for the agent belong to its door. */
export type NoSend = { refused: string; detail?: Row }
export const noSend = (refused: string, detail?: Row): NoSend => ({ refused, ...(detail ? { detail } : {}) })
const when = (at: number) => new Date(at).toISOString()

/** What a call to mail this one issued invoice would send now, and to whom, or why it sends nothing. An invoice goes once
 * to each address; `copy` sends it again on purpose and says so. Reads only. */
export async function planInvoiceMail(env: Bindings, invoiceId: string, copy: boolean) {
  const seq = await cadenceSourceSequence(env)
  const found = await one(env, `SELECT i.status,c.id AS customer,c.name,c.billing_email,c.status AS customer_status
    FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id
    WHERE i.id=? AND c.erased_at IS NULL AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (i.id,c.id))`, invoiceId)
  if (!found) return noSend('invoice_not_found')
  if (found.status !== 'issued') return noSend('invoice_not_issued')
  if (found.customer_status !== 'active') return noSend('customer_not_active')
  const history = await invoiceEmailHistory(env, invoiceId), at = clockInstant(env)
  if (history.some(row => row.status === 'pending' && row.localAuthority)) return noSend('invoice_mail_queued')
  if (invoiceMailTurnedOff(await invoiceDeliverySettings(env))) return noSend('invoice_mail_turned_off')
  if (!invoiceDeliveryTransportAvailable(env)) return noSend('mail_off')
  if (relaysInvoices(env) && await businessStopped(env)) return noSend('business_stopped')
  const prepared = history.find(row => row.status === 'prepared')
  if (prepared?.localAuthority && prepared.expires_at > at) return noSend('invoice_resend_with_person')
  const sent = history.filter(row => row !== prepared), last = sent.at(-1)
  const outcomes = sent.flatMap(row => row.outcomes as DeliveryOutcome[]), taken = new Set(outcomes.filter(item => !NOT_TAKEN.includes(deliveryState(item.status))).map(item => item.email))
  // No clear answer: it may have gone. Only a copy, which says that it is one, may follow.
  if (!copy && outcomes.some(item => ['unknown', 'waiting'].includes(deliveryState(item.status)))) return noSend('invoice_mail_unclear')
  const { to } = await invoiceRecipients(env, { id: found.customer, billing_email: found.billing_email })
  const closed = await closedRecipients(env, to), open = to.filter(email => !closed.has(email))
  if (!open.length) return noSend('customer_said_stop')
  // A repeated request after a lost answer is not a second copy.
  const copied = sent.findLast(row => row.copy && row.claimed_at > at - 86400_000 && (row.outcomes as DeliveryOutcome[]).some(item => !NOT_TAKEN.includes(deliveryState(item.status))))
  if (copy && copied) return noSend('invoice_copy_just_sent', { sent_at: when(copied.claimed_at) })
  const bounced = sent.filter(row => row.bounced_at !== null).flatMap(row => row.outcomes as DeliveryOutcome[]).map(item => item.email)
  const due = copy ? open : open.filter(email => !taken.has(email))
  if (open.every(email => bounced.includes(email))) return noSend('invoice_bounced')
  if (!due.length) return noSend('invoice_already_mailed', { sent_at: when(sent.findLast(row => row.claimed_at !== null)?.claimed_at ?? last!.prepared_at), paid: await invoicePaid(env, invoiceId) })
  try {
    const first = !last && !prepared, current = await currentInvoiceMail(env, invoiceId, first ? undefined : due, { copy }), { message, invoice } = current
    const all = [...message.to, ...message.cc, ...message.bcc], shut = await closedRecipients(env, all)
    return { seq, first, current, follows: last?.id as string ?? invoiceId, prepared,
      invoice: { id: invoiceId, number: invoice.number as string, customer: found.name as string, currency: invoice.currency as string, owedCents: invoice.balance_cents as number },
      recipients: all.filter(email => !shut.has(email)), subject: message.subject, text: invoiceMailText(current) }
  } catch (error) {
    if (!(error instanceof NectarError)) throw error
    if (error.code !== 'invoice_delivery_held') return noSend(error.code)
    const held = await collectibleInvoice(env, invoiceId)
    return held.disputedCents ? noSend('invoice_disputed') : held.hold === 'promise' ? noSend('payment_promised', { promised_through: held.promise!.pay_date }) : noSend('nothing_owed')
  }
}
export type InvoiceMailPlan = Exclude<Awaited<ReturnType<typeof planInvoiceMail>>, NoSend>

/** Sends exactly what was planned. The record, the claim and `guards` are one transaction, so a changed invoice, a yes that
 * was taken back or a second call sends nothing. */
export async function sendPlannedInvoice(env: Bindings, actor: Actor, plan: InvoiceMailPlan, guards: D1PreparedStatement[]) {
  const { current, seq, first, follows, prepared, invoice: { id: invoiceId } } = plan, { message } = current, at = clockInstant(env)
  const status = first ? 'pending' : 'prepared'
  const { id, hash, statements } = await reserve(env, current.invoice, message, first ? 'invoice_issued' : 'invoice_resend', follows, status, at, at + RESEND_REVIEW_LIFETIME, first ? undefined : current.review, undefined, prepared)
  await submitInvoiceMail(env, { id, invoice_id: invoiceId, basis_hash: hash, status, subject: message.subject, body: message.body }, current, seq, actor, {
    statements: [...guards, ...statements],
    audit: { actor: actorLabel(actor), action: 'invoice.delivery.ask', subject: id, detail: { invoice: invoiceId, basisHash: hash, ...(first ? {} : { original: follows }), ...(message.copy ? { copy: true } : {}) } },
  })
  return invoiceDeliveryStatus(env, invoiceId, id)
}

/** Whether a queued bill still goes to the same people by the same service. As for its link, a new name, postal address,
 * phone or language of the customer changes nothing, and a corrected billing email does. The subject names the invoice
 * and merchant. The body's wording may be a newer version's. */
function sameSend(now: Envelope, reserved: Envelope) {
  const facts = ({ customerRevision: _, body: __, language, subject, linkLabel, ...send }: Envelope) => canonical({ ...send, ...(now.language === reserved.language ? { language, subject, linkLabel } : {}) })
  return facts(now) === facts(reserved)
}

export async function runInvoiceDelivery(env: Bindings) {
  const at = clockInstant(env)
  const pending = await all(env, `${noticeSql} WHERE n.kind='invoice_issued' AND n.status='pending'
    AND COALESCE(n.next_attempt_at,0)<=? ORDER BY COALESCE(n.next_attempt_at,0),n.prepared_at,n.id LIMIT 20`, at)
  for (const row of pending) {
    // A Business Stop leaves relay mail queued until the Business runs again.
    if (relaysInvoices(env) && await businessStopped(env)) return
    const seq = await cadenceSourceSequence(env)
    try {
      insist(row.expires_at > clockInstant(env), 'invoice_delivery_expired', 409)
      const current = await currentInvoiceMail(env, row.invoice_id)
      insist(sameSend(current.asIssued, JSON.parse(row.basis_json)), 'invoice_delivery_source_changed', 409)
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
            ? stmt(env, "UPDATE nc_billing_notices SET status='blocked',finished_at=?,next_attempt_at=NULL,invoice_message_json=json_set(invoice_message_json,'$.outcomes',json(?)) WHERE id=?",
              clockInstant(env), JSON.stringify(deliveryOutcomes(row).map(outcome => ({ ...outcome, status: 'blocked', code: error.code }))), row.id)
            : stmt(env, 'UPDATE nc_billing_notices SET next_attempt_at=? WHERE id=?', retryAt, row.id),
        ], { actor: SYSTEM, action: retryAt === null ? 'invoice.delivery.blocked' : 'invoice.delivery.deferred',
          subject: row.id, detail: { invoice: row.invoice_id, reason: error.code, retryAt } })
      } catch (conflict) {
        if (!(conflict instanceof NectarError) || !CLAIM_CONFLICTS.includes(conflict.code)) throw conflict
      }
    }
  }
}
