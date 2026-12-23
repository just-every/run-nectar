// How Chargebee taxed a customer, and which of it Nectar can keep: an exemption, or a country and VAT number.
import type { Business } from '../business'
import type { Row } from '../core'
import { COUNTRY_CODES, EU_VAT_COUNTRIES } from '../regions'
import { reverseChargeApplies } from '../tax-input'
import { text } from './chargebee-fields'

export interface CustomerTax { value: { taxExempt: number; taxExemptRef: string; taxCountry?: string; taxNumber?: string }; own: string[]; shared: string[] }

/** The customers Chargebee billed, and whether any of those bills carried tax. */
export function taxedCustomers(invoices: Iterable<Row>) {
  const billed = new Map<string, boolean>()
  for (const invoice of invoices) if (invoice.status !== 'voided') billed.set(invoice.customer_id, billed.get(invoice.customer_id) === true || !!invoice.tax)
  return billed
}

/** `own` is said of this customer by name; `shared` is the same for many and is said once. `taxed` is undefined for a customer never billed. */
export function chargebeeCustomerTax(customer: Row, business: Business, taxed: boolean | undefined, untaxedReference: string): CustomerTax {
  const value: CustomerTax['value'] = { taxExempt: 0, taxExemptRef: '' }, own: string[] = [], shared: string[] = []
  if (customer.taxability === 'exempt') {
    const number = text(customer.exempt_number)
    if (number && number.length <= 120) {
      own.push(`is exempt from tax in Chargebee under number ${number} and arrives exempt here under the same number. Nectar does not know when a number runs out: check that it still holds, and remove the exemption if it does not`)
      return { value: { taxExempt: 1, taxExemptRef: number }, own, shared }
    }
    own.push(`is exempt from tax in Chargebee without a ${number ? 'usable ' : ''}number; the exemption is not moved. Enter it on the customer here with the number or the reason`)
    return { value, own, shared }
  }
  const country = text(customer.billing_address?.country).toUpperCase(), number = text(customer.vat_number).replace(/[\s.-]/g, '').toUpperCase()
  if (number && COUNTRY_CODES.includes(country) && /^[A-Z0-9+*]{1,40}$/.test(number)) {
    Object.assign(value, { taxCountry: country, taxNumber: number })
    if (reverseChargeApplies(business, { tax_country: country, tax_number: number })) {
      shared.push('The country and VAT number come along, so bills here add no VAT and say reverse charge.')
      return { value, own, shared }
    }
    if (taxed === false && EU_VAT_COUNTRIES.includes(country) && business.tax_label === 'VAT' && country !== business.tax_country && !business.tax_reverse_charge) {
      shared.push('Chargebee charges no tax to this business with a VAT number in another EU country, and Nectar would add your declared rate. If reverse charge applies, turn it on under Business and tax before the first bill.')
      return { value, own, shared }
    }
  } else if (number) own.push(`has the VAT number ${number.slice(0, 40)}, which is not moved: enter its country and number on the customer here`)
  if (taxed !== false || business.tax_mode === 'no_tax') return { value, own, shared }
  if (!untaxedReference) shared.push('Chargebee charges no tax here, and Nectar would add your declared rate. If that is right, preview again with untaxed_reference: the reason, in your words, why these customers are not taxed.')
  else {
    Object.assign(value, { taxExempt: 1, taxExemptRef: untaxedReference })
    shared.push(`Chargebee charges no tax; imported as exempt under “${untaxedReference}”.`)
  }
  return { value, own, shared }
}
