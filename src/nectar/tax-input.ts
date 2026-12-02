// The declared tax policy as a rating input, the same for subscription, standalone and preview invoices. Keys beyond
// mode, rate and jurisdiction appear only when they apply, so a US or Australian declaration rates exactly as before.
import type { Business } from './business'
import type { RatingInput } from './rating'
import { EU_VAT_COUNTRIES } from './regions'

export interface TaxCustomer { tax_country?: string | null; tax_number?: string | null }

/** EU reverse charge: the business declared VAT in a member state and opted in, and the customer is a business in another
 * member state with a VAT number on its record. Both facts are the owner's; Nectar does not validate the number. */
export function reverseChargeApplies(b: Business, customer: TaxCustomer) {
  const country = customer.tax_country ?? '', number = customer.tax_number ?? ''
  return b.tax_mode === 'flat_rate' && b.tax_label === 'VAT' && !!b.tax_reverse_charge && EU_VAT_COUNTRIES.includes(b.tax_country)
    && !!number && EU_VAT_COUNTRIES.includes(country) && country !== b.tax_country
}

export function declaredTax(b: Business, customer: TaxCustomer): Pick<RatingInput['tax'], 'mode' | 'rate' | 'jurisdiction' | 'label' | 'registration' | 'reverseCharge'> {
  const tax: ReturnType<typeof declaredTax> = { mode: b.tax_mode, rate: b.tax_rate, jurisdiction: b.tax_jurisdiction }
  if (b.tax_label && !['', 'US', 'AU'].includes(b.tax_country)) tax.label = b.tax_label
  if (b.tax_registration) tax.registration = b.tax_registration
  if (reverseChargeApplies(b, customer)) tax.reverseCharge = { customerCountry: customer.tax_country!, customerTaxId: customer.tax_number! }
  return tax
}
