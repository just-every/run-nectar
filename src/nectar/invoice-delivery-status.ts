// What became of an invoice email, per recipient. Acceptance by a mail service
// is never called received or read, and a missing answer is never called sent.
import { parseJson, type Row } from './core'

export type DeliveryRole = 'billing' | 'copy' | 'archive'
export type DeliveryOutcome = { email: string; role: DeliveryRole; status: string; code?: string; ref?: string | null }
type Envelope = { to: string[]; cc: string[]; bcc: string[] }

export const DELIVERY_STATES = ['not_emailed', 'waiting', 'not_sent', 'accepted', 'refused', 'unknown', 'suppressed'] as const
export type DeliveryState = typeof DELIVERY_STATES[number]

const STATES: Record<string, DeliveryState> = {
  pending: 'waiting', prepared: 'waiting', blocked: 'not_sent', accepted: 'accepted', suppressed: 'suppressed',
  rejected: 'refused', rate_limited: 'refused',
}
export const deliveryState = (status: string): DeliveryState => STATES[status] ?? 'unknown'
/** No mail service has the message. Demo and development modes send nothing, so such a bill was never mailed. */
export const NOT_TAKEN: DeliveryState[] = ['refused', 'not_sent', 'suppressed']

export const envelopeRecipients = ({ to, cc, bcc }: Envelope): Pick<DeliveryOutcome, 'email' | 'role'>[] => [
  ...to.map(email => ({ email, role: 'billing' as const })), ...cc.map(email => ({ email, role: 'copy' as const })),
  ...bcc.map(email => ({ email, role: 'archive' as const }))]

/** Saved outcomes, or the one outcome an older or whole-envelope send recorded. */
export function deliveryOutcomes(row: Row): DeliveryOutcome[] {
  const message = parseJson<(Envelope & { outcomes?: DeliveryOutcome[] }) | null>(row.invoice_message_json, null)
  return message?.outcomes ?? envelopeRecipients(message ?? { to: [row.recipient], cc: [], bcc: [] })
    .map(recipient => ({ ...recipient, status: row.status }))
}

const UNSENT: Record<string, string> = {
  business_mail_recipient_forbidden: 'The owner has not turned on mail to customers, so nothing was sent. Ask the owner to turn it on.',
  invoice_delivery_recipient_closed: 'Every billing recipient told the mail service to stop, so this copy was not sent either.',
  invoice_delivery_stopped: 'The Business was stopped while this message was being sent, so it did not go to this address.',
  invoice_delivery_held: 'The invoice was voided, credited, written off, promised or disputed when Nectar was due to send it. Read its balance and holds first.',
  invoice_delivery_transport_unavailable: 'No usable mail service was configured. Ask the owner to finish the mail settings.',
  invoice_delivery_recipient_required: 'A billing address is not valid. Correct it on the customer.',
  invoice_delivery_source_changed: 'The customer, billing contacts, mail settings or delivery policy changed after issue.',
  invoice_delivery_expired: 'The send was not made within 30 days of issue.',
  invoice_pdf_character_unsupported: 'The invoice has a character its PDF cannot show.',
}
const RESEND_INVOICE = 'Then a person with approval can review a resend on the invoice in Nectar, or an agent with send.bills calls nectar.invoice.send again with a new idempotency_key.'

/** The relay's codes for a person who must never be written to again. */
export const CLOSED_CODES = ['business_mail_recipient_opted_out', 'business_mail_recipient_did_not_ask']
/** Such an address stays closed here, whichever mail service the company uses next. */
export const optedOut = (code?: string) => /did_not_ask|opt(ed)?_?out|unsubscri|suppress|withdrawn|do_not_(mail|contact)|complain/.test(code ?? '')

/** The next step in words. Unrecognised service codes keep the general advice. `RESEND` says how this kind of message is tried again. */
export function deliveryNext(state: DeliveryState, code?: string, RESEND = RESEND_INVOICE): string {
  if (state === 'not_emailed') return 'Nectar has no email on record for this invoice. By itself it emails only invoices issued while invoice email is on, and turning it on later does not send earlier ones. An agent with send.bills sends this one with nectar.invoice.send, or a person shares the PDF another way.'
  if (state === 'waiting') return 'Nothing has been sent yet. Nectar sends queued invoices each minute; a payment promise or a dispute holds one back, and so does a Business Stop when mail goes through the Business relay. A prepared resend waits for a person to approve it.'
  if (state === 'accepted') return 'The mail service took the message. That does not show it arrived or was read, and says nothing about payment. Check the invoice balance for payment.'
  if (state === 'suppressed') return `This installation is in demo or development mode, so nothing was sent. The customer does not have it yet. Set up a mail service first. ${RESEND}`
  if (state === 'unknown') return 'No clear answer came back, so it may or may not have gone. Nectar will not send it to this address again. Ask the customer or the mail service before anyone shares the PDF another way.'
  if (state === 'not_sent') return `${UNSENT[code ?? ''] ?? 'Nectar stopped before sending. Check the invoice, its customer and the mail settings.'} ${RESEND}`
  const reason = code ?? ''
  if (optedOut(code)) {
    return `${reason === 'business_mail_recipient_did_not_ask' ? 'This person said they did not ask for this company’s mail.' : 'This person opted out and said stop.'} Never write to them again, by any route. Nectar offers no resend to them. Ask the company who else should receive its invoices.`
  }
  if (/invalid_(to|recipient|address)|recipient_invalid/.test(reason)) return `The mail service says the address is not valid. Correct it on the customer. ${RESEND}`
  if (/hours/.test(reason)) return `It is outside the hours this company mails customers. It can go when they open again. ${RESEND}`
  if (/limit|http_429|quota/.test(reason)) return `The mail service is limiting how much this company sends. Wait for the limit to pass. ${RESEND}`
  if (/recipient|not_(yet_)?allowed|allow_?list|consent/.test(reason)) {
    return `The mail service does not let this company mail this address yet. The owner settles that with the mail service. ${RESEND}`
  }
  if (/http_40[12]|unauthori[sz]ed|api_key|credential|paused|stopped|payment_required/.test(reason)) {
    return `The mail service refused this company's account, not the address. The owner checks the mail settings and that account. ${RESEND}`
  }
  return `The mail service refused the message. The owner checks the reason with the mail service. ${RESEND}`
}

/** The newest outcome per recipient. A corrected address replaces the recipients before it; a paid copy to another address does not. */
export function deliverySummary(rows: Row[]) {
  const sent = rows.filter(row => row.claimed_at !== null || row.status !== 'prepared')
  const original = new Set(sent.length ? deliveryOutcomes(sent[0]).map(item => item.email) : [])
  const corrected = sent.findLastIndex(row => row.claimed_at !== null && !original.has(row.recipient) && !parseJson<Row | null>(row.invoice_message_json, null)?.paid)
  const latest = new Map<string, DeliveryOutcome & { deliveredAt: number | null; bouncedAt: number | null }>()
  // Provider events name the message, not one of its recipients.
  for (const row of sent.slice(Math.max(0, corrected))) for (const outcome of deliveryOutcomes(row)) {
    // A copy that was refused does not undo the invoice that address already has.
    const had = latest.get(outcome.email)
    if (had && !NOT_TAKEN.includes(deliveryState(had.status)) && NOT_TAKEN.includes(deliveryState(outcome.status)) && parseJson<Row | null>(row.invoice_message_json, null)?.copy) continue
    latest.set(outcome.email, { ...outcome, deliveredAt: row.delivered_at, bouncedAt: row.bounced_at })
  }
  const sends = [...latest.values()].map(({ role, status, code, deliveredAt, bouncedAt }) => {
    const state = deliveryState(status)
    return { role, status: state, reason: NOT_TAKEN.includes(state) ? code ?? null : null,
      delivered: deliveredAt !== null, bounced: bouncedAt !== null,
      next: bouncedAt !== null ? `A receiving mail server returned this message. Ask the customer for a working billing address. ${RESEND_INVOICE}` : deliveryNext(state, code) }
  })
  const billing = sends.filter(item => item.role === 'billing')
  const worst = (['refused', 'not_sent', 'unknown', 'waiting', 'suppressed', 'accepted'] as const)
    .find(state => billing.some(item => item.status === state)) ?? 'not_emailed'
  const lead = billing.find(item => item.bounced) ?? billing.find(item => item.status === worst)
  return { status: worst, next: lead?.next ?? deliveryNext('not_emailed'), sends }
}
export type DeliverySummary = ReturnType<typeof deliverySummary>
