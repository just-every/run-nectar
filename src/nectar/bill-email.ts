// Whether an issued bill goes out by email, and who sends it. An agent reads this before it promises a customer anything.
import type { Bindings } from '../auth.server'
import { invoiceDeliverySettings, invoiceDeliveryTransportAvailable, invoiceMailTurnedOff, relaysInvoices } from './invoice-delivery'

export const BILL_EMAIL_STATES = ['automatic', 'on_request', 'off', 'no_mail_service'] as const
export type BillEmailState = typeof BILL_EMAIL_STATES[number]
/** Every button the owner presses, in order: after the first one the page says “Saved.” while email is still off. */
const TURN_ON = 'Under Invoice email delivery at /app/billing#invoice-delivery choose “Send newly issued invoices”, tick the confirmation and press “Prepare email delivery policy”. That needs a security check at /app/security within the last 15 minutes. The page then says “Saved.” and nothing has changed yet: under Policy changes at /app/settings#policy-changes tick the confirmation and press “Confirm single-approver change”. If another owner or finance member exists, that person presses “Approve policy change” instead. A bill issued before that is not mailed by itself later.'
const HOW: Record<BillEmailState, string> = {
  automatic: 'Nectar mails each bill by itself when it is issued. Do not mail it another way.',
  on_request: `Nectar mails no bill by itself yet. nectar.invoice.send, under the grant send.bills, mails one issued bill; the owner says yes to the first. The owner can also have Nectar mail each bill at issue. ${TURN_ON}`,
  off: `The owner turned bill email off, so neither Nectar nor an agent mails a bill. Only the owner turns it on again. ${TURN_ON} Until then a person shares the PDF another way.`,
  no_mail_service: 'Nectar has no working mail service, so no bill goes out by email. The owner finishes the mail settings of this installation. Until then a person shares the PDF another way.',
}
const RELAY = ' Mail to customers also needs the owner’s switch for outside mail in Business. Nectar cannot read that switch; a bill sent while it is off reads not_sent.'

export async function billEmail(env: Bindings) {
  const settings = await invoiceDeliverySettings(env)
  const state: BillEmailState = invoiceMailTurnedOff(settings) ? 'off' : !invoiceDeliveryTransportAvailable(env) ? 'no_mail_service'
    : settings.sender === 'nectar' ? 'automatic' : 'on_request'
  return { state, how: HOW[state] + (relaysInvoices(env) && ['automatic', 'on_request'].includes(state) ? RELAY : '') }
}
