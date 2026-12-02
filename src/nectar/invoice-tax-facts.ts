// What an issued invoice says about its tax, read from its saved calculation: the tax's name and rate, the business's
// registration number, and for EU reverse charge the customer's VAT number and the statement the law asks for.
import type { Row } from './core'

export interface TaxFacts { label: string; rate: string | null; registration: string | null; reverseCharge: { customerCountry: string; customerTaxId: string } | null }

export function taxFacts(tax: Row | undefined): TaxFacts {
  const label = tax?.label ?? (tax?.jurisdiction === 'AU' && tax?.mode === 'flat_rate' ? 'GST' : 'Tax')
  return { label, rate: tax?.reverseCharge ? null : tax?.rate ?? null, registration: tax?.registration ?? null, reverseCharge: tax?.reverseCharge ?? null }
}

/** The totals row's heading: "VAT (23%)", "GST (10%)", "VAT (reverse charge)" or "Tax". */
export function taxHeading(tax: Row | undefined) {
  const facts = taxFacts(tax)
  return `${facts.label}${facts.reverseCharge ? ' (reverse charge)' : facts.rate ? ` (${facts.rate}%)` : ''}`
}

/** The lines a customer's copy carries under the totals, in the customer's language. */
export function customerTaxLines(tax: Row | undefined, t: (key: string, values?: Record<string, unknown>) => string) {
  const facts = taxFacts(tax)
  return [
    facts.registration ? t('invoice.taxRegistration', { label: facts.label === 'Tax' ? 'tax' : facts.label, number: facts.registration }) : '',
    facts.reverseCharge ? t('invoice.customerTaxId', { number: facts.reverseCharge.customerTaxId }) : '',
    facts.reverseCharge ? t('invoice.reverseCharge') : '',
  ].filter(Boolean)
}
