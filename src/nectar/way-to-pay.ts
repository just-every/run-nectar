// Whether a bill tells its customer how to pay it. The payment details are the
// company's own words, saved by the owner and frozen on each bill at issue.
// This only informs: a customer may pay in cash or already have the details,
// so nothing here refuses, holds or changes a bill.
import type { Bindings } from '../auth.server'
import type { Business } from './business'
import { parseJson, type Row } from './core'
import { invoiceBranding } from './invoice-branding'
import type { InvoiceContent } from './invoice-content'
import { liveLinks } from './live-payment-links'

export const PAYMENT_DETAILS_PATH = '/app/settings#payment-details'
export const ADD_DETAILS_HOW = `The owner adds them under “How customers pay you” at ${PAYMENT_DETAILS_PATH}, for example the bank account to transfer to. Only the owner can: an agent may ask, but never sends or chooses account details.`
export const NO_DETAILS_HOW = 'This company has saved no payment details, so its bills do not say how to pay them.'

export const companyDetails = (business: Pick<Business, 'invoice_branding_json'>) => invoiceBranding(parseJson(business.invoice_branding_json, {})).remitTo.trim()

const details = (content: Partial<InvoiceContent> | undefined) => content?.branding?.remitTo?.trim() ?? ''
/** The company may have written the details elsewhere on the bill. Nectar cannot judge that, so it says where to look. */
const elsewhere = (content: Partial<InvoiceContent> | undefined) =>
  content?.memo?.trim() || content?.branding?.footer?.trim() || Object.values(content?.customFields ?? {}).some(value => value.trim())
    ? ' Check whether its memo, footer or invoice fields say it instead.' : ''

/** A pay page takes real money only on live links, and only for a plain US dollar bill of a US dollar company. */
export const payPageBill = (currency: string, own: string, billingEntity: unknown) => currency === 'USD' && own === 'USD' && !billingEntity
const payPage = async (env: Bindings, currency: string, own: string, content: Partial<InvoiceContent> | undefined) =>
  payPageBill(currency, own, content?.billingEntity) && !!await liveLinks(env)

/** For a bill not issued yet: the exact details it would carry today, or what is missing and who can add it.
 * `later` marks a bill of a plan, which prints what is saved on the day it goes out; `approved`, one no longer waiting for a person. */
export async function plannedWayToPay(env: Bindings, business: Business, content: InvoiceContent, currency: string, totalCents: number, later = false, approved = false): Promise<{ paymentDetails?: string; paymentNote?: string }> {
  if (details(content)) return { paymentDetails: details(content) }
  if (totalCents <= 0) return {}
  const page = await payPage(env, currency, business.currency, content) ? ' Or once it is issued, an agent can prepare a page where the customer pays it by card.' : ''
  const when = later ? 'Each bill of a plan prints the details saved on the day it goes out, so details added before that day print on it' : 'Added before approval, they print on this bill'
  return { paymentNote: `This bill does not tell the customer how to pay it, because the company has saved no payment details.${elsewhere(content)} ${ADD_DETAILS_HOW} ${when}; an issued bill does not change.${page}${approved ? '' : ' It can be approved without them if the customer pays in cash or already knows how to pay.'}` }
}

/** For a draft invoice. It keeps what it was prepared with, so details added later need it prepared again. */
export const draftPaymentNote = (content: Partial<InvoiceContent> | undefined, totalCents: number) => details(content) || totalCents <= 0 ? null
  : `This invoice does not tell the customer how to pay it, because the company has saved no payment details.${elsewhere(content)} The owner adds them under “How customers pay you” in Business and tax; then prepare the draft again. You can approve it as it is if the customer already knows how to pay.`

/** For an issued bill that is still owed and was issued without payment details. */
export async function issuedPaymentNote(env: Bindings, own: string, invoice: Row): Promise<string | null> {
  const content = parseJson<Row>(invoice.calculation_json, {}).inputs?.invoiceContent as Partial<InvoiceContent> | undefined
  if (invoice.status !== 'issued' || !(invoice.balance_cents > 0) || details(content)) return null
  const page = await payPage(env, invoice.currency, own, content) ? ' Or an agent prepares a page where the customer pays it by card: proposal.create with payment_link and this invoice’s ID.' : ''
  return `This bill was issued without payment details and stays as issued.${elsewhere(content)} If the customer does not know how to pay, the company tells them.${page} For later bills the company can save payment details. ${ADD_DETAILS_HOW}`
}
