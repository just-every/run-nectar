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

/** The outcomes of a send that was cut off: the message under way then may have gone, and is never sent again by itself. */
export const cutOff = (outcomes: DeliveryOutcome[]) => outcomes.map(item => item.status === 'sending' ? { ...item, status: 'uncertain' } : item)

const UNSENT: Record<string, string> = {
  business_mail_recipient_forbidden: 'The owner has not turned on mail to customers, so nothing was sent. Ask the owner to turn it on.',
  invoice_delivery_recipient_closed: 'Every billing recipient told the mail service they want none of this company’s mail, so this copy was not sent either.',
  invoice_delivery_stopped: 'The Business was stopped while this message was being sent, so it did not go to this address.',
  invoice_delivery_held: 'The invoice was voided, credited, written off, promised or disputed when Nectar was due to send it. Read its balance and holds first.',
  invoice_delivery_transport_unavailable: 'No usable mail service was configured. Ask the owner to finish the mail settings.',
  invoice_delivery_recipient_required: 'A billing address is not valid. Correct it on the customer.',
  invoice_delivery_source_changed: 'The billing email, billing contacts, company name or mail settings changed after issue, so the queued message was not sent to the earlier address.',
  invoice_delivery_words_changed: 'The bill changed while its mail waited for the sending limit, and the yes covered the earlier words only.',
  invoice_delivery_yes_withdrawn: 'The owner took back the lasting yes to mailing bills while this waited for the sending limit.',
  invoice_delivery_expired:'The send was not made within 30 days of issue.',
  invoice_pdf_character_unsupported: 'The invoice has a character its PDF cannot show.',
}
const RESEND_INVOICE = 'Then a person with approval can review a resend on the invoice in Nectar, or an agent with send.bills calls nectar.invoice.send again with a new idempotency_key.'

/** The relay's code for a person who said they never asked for this company's mail. The relay sends them nothing, bills included. */
export const DID_NOT_ASK = 'business_mail_recipient_did_not_ask'
/** A person who opted out gets no news and no offers. The relay still takes a bill they owe, so a person or an agent may send that again. */
const OPTED_OUT = 'business_mail_recipient_opted_out'
/** Such an address stays closed here, whichever mail service the company uses next. */
export const closedTo = (code?: string) => code !== OPTED_OUT && /did_not_ask|opt(ed)?_?out|unsubscri|suppress|withdrawn|do_not_(mail|contact)|complain/.test(code ?? '')

/** Why a bill waits for a person, on its page, on Home and to an agent. */
export const MONEY_HELD = 'invoice_money_held'
/** The next step in words. Unrecognised service codes keep the general advice. `RESEND` says how this kind of message is tried again. */
export function deliveryNext(state: DeliveryState, code?: string, RESEND = RESEND_INVOICE): string {
  if (state === 'not_emailed') return 'Nectar has no email on record for this invoice. By itself it emails only invoices issued while invoice email is on, and turning it on later does not send earlier ones. An agent with send.bills sends this one with nectar.invoice.send, or a person downloads the PDF on the invoice page and sends it another way.'
  if (state === 'waiting' && code === MONEY_HELD) return 'This email is waiting for a decision about money that may already pay the bill. Review Credit held on the invoice. Nectar checks again within 15 minutes. If the approved words change, a new approval is needed. Do not send the bill another way.'
  if (state === 'waiting' && code) return 'The mail service is at its sending limit and asked Nectar to wait. Nectar sends this by itself when the limit passes, usually within a day, if it is still true then. Do not send it another way.'
  if (state === 'waiting') return 'Nothing has been sent yet. Nectar sends queued invoices each minute; a payment promise or a dispute holds one back, and so do money that may already pay it, until a person decides about that money, and a Business Stop when mail goes through the Business relay. A prepared resend waits for a person to approve it.'
  if (state === 'accepted') return 'The mail service took the message. That does not show it arrived or was read, and says nothing about payment. Check the invoice balance for payment.'
  if (state === 'suppressed') return `This installation is in demo or development mode, so nothing was sent. The customer does not have it yet. Set up a mail service first. ${RESEND}`
  if (state === 'unknown') return 'No clear answer came back, so it may have been sent. Nectar will not send it again by itself. Do not repeat it. Look at this invoice’s deliveries and at the mail service, and tell the owner. When the customer or the mail service says it never came, a person with approval can send it again on the invoice in Nectar.'
  if (state === 'not_sent') return `${UNSENT[code ?? ''] ?? 'Nectar stopped before sending. Check the invoice, its customer and the mail settings.'} ${RESEND}`
  const reason = code ?? ''
  if (reason === OPTED_OUT) return `This person opted out of this company’s mail. Send them no news and no offers, by any route. Only a bill they owe, or its reminder, may still go to them. Nectar does not send this one again by itself. ${RESEND}`
  if (closedTo(code)) return `${reason === DID_NOT_ASK ? 'This person said they did not ask for this company’s mail.' : 'This person told the mail service to stop.'} Send them nothing more, bills included, by any route. The bill stays open. Nectar offers no resend to them. Ask the company who else should receive its invoices.`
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
export function deliverySummary(rows: Row[], moneyHeld = false) {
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
  const sends = [...latest.values()].map(({ role, status, code: said, deliveredAt, bouncedAt }) => {
    const state = deliveryState(status), code = moneyHeld && state === 'waiting' ? MONEY_HELD : said
    return { role, status: state, reason: NOT_TAKEN.includes(state) || code === MONEY_HELD ? code ?? null : null,
      delivered: deliveredAt !== null, bounced: bouncedAt !== null,
      next: bouncedAt !== null ? `A receiving mail server returned this message. Ask the customer for a working billing address. ${RESEND_INVOICE}` : deliveryNext(state, code) }
  })
  const billing = sends.filter(item => item.role === 'billing')
  const worst = (['refused', 'not_sent', 'unknown', 'waiting', 'suppressed', 'accepted'] as const)
    .find(state => billing.some(item => item.status === state)) ?? 'not_emailed'
  const lead = billing.find(item => item.bounced) ?? billing.find(item => item.status === worst)
  const next = moneyHeld && worst !== 'waiting'
    ? 'Do not ask for payment or send the bill another way. Have an approver check Credit held on this invoice, then check delivery again.'
    : lead?.next ?? deliveryNext('not_emailed')
  return { status: worst, next, sends }
}
export type DeliverySummary = ReturnType<typeof deliverySummary>
