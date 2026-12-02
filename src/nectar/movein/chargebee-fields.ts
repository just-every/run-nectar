import { BILLING_CURRENCIES } from '../currency'
import { insist } from '../core'

export const paymentSecretField = /^(?:(?:card|payment_method)\[(?:number|card_number|cvv|cvc|security_code)\]|bank_account\[(?:account_number|iban)\])$/i

// Check original envelopes as well as mapped rows. Sidecars and rejected rows
// would otherwise still be retained with the exact source file.
export function checkChargebeePaymentDetails(root: unknown, file: string) {
  const pending: { parent: string; data: unknown }[] = [{ parent: '', data: root }]
  while (pending.length) {
    const { parent, data } = pending.pop()!
    if (!data || typeof data !== 'object') continue
    for (const [key, value] of Object.entries(data)) {
      if (value != null && value !== '') insist(!paymentSecretField.test(`${parent}[${key}]`), 'chargebee_capture_contains_payment_details', 422, { file })
      if (value && typeof value === 'object') pending.push({ parent: Array.isArray(data) ? parent : key, data: value })
    }
  }
}

export function chargebeeCustomerTerms(currencyCode: unknown, taxabilityCode: unknown, exemption: unknown) {
  if (currencyCode != null && typeof currencyCode !== 'string') return 'invalid preferred currency'
  const code = currencyCode?.trim().toUpperCase() || 'USD'
  const currency = BILLING_CURRENCIES.find(value => value === code)
  if (!currency) return 'preferred currency is unsupported in Nectar'
  const taxability = typeof taxabilityCode === 'string' ? taxabilityCode.trim().toLowerCase() : taxabilityCode ?? ''
  if (typeof taxability !== 'string' || !['', 'taxable', 'exempt'].includes(taxability)) return 'taxability must be reviewed in Nectar'
  const taxExemptRef = taxability === 'exempt' && typeof exemption === 'string' ? exemption.trim() : ''
  if (taxability === 'exempt' && (!taxExemptRef || taxExemptRef.length > 120)) return 'tax exemption needs a valid exemption number'
  return { taxExempt: taxability === 'exempt' ? 1 : 0, taxExemptRef, ...(currency === 'USD' ? {} : { currency }) }
}
