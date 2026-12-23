// What an issued invoice says about its tax, read from its saved calculation: the tax's name and rate, the business's
// registration number, and for EU reverse charge the customer's VAT number and the statement the law asks for.
import type { Row } from './core'

export interface TaxFacts { label: string; rate: string | null; registration: string | null; reverseCharge: { customerCountry: string; customerTaxId: string } | null; note?: string }

export function taxFacts(tax: Row | undefined): TaxFacts {
  const label = tax?.label ?? (tax?.jurisdiction === 'AU' && tax?.mode === 'flat_rate' ? 'GST' : 'Tax')
  return { label, rate: tax?.reverseCharge ? null : tax?.rate ?? null, registration: tax?.registration ?? null, reverseCharge: tax?.reverseCharge ?? null, ...(tax?.note ? { note: tax.note } : {}) }
}

/** VAT or GST by name, or null for a US sales tax and an undeclared one. A seller gives VAT and GST back when a
 * customer never pays; a US state decides that for sales tax, and no invoice says how. */
export function valueAddedTax(tax: Row | undefined): 'VAT' | 'GST' | null {
  const { label } = taxFacts(tax)
  return label === 'VAT' || label === 'GST' ? label : null
}

/** The declaration a document made from an earlier invoice repeats, so its copy names the same VAT or GST. */
export const repeatedTaxFacts = (tax: Row | undefined): Row => valueAddedTax(tax)
  ? Object.fromEntries(['mode', 'jurisdiction', 'label', 'registration', 'reverseCharge', ...(tax!.reverseCharge || tax!.exempt ? [] : ['rate'])]
    .flatMap(key => tax![key] === undefined || tax![key] === null ? [] : [[key, tax![key]]])) : {}

/** The totals row's heading: "VAT (23%)", "GST (10%)", "VAT (reverse charge)" or "Tax". */
export function taxHeading(tax: Row | undefined) {
  const facts = taxFacts(tax)
  return `${facts.label}${facts.reverseCharge ? ' (reverse charge)' : facts.rate ? ` (${Number(facts.rate)}%)` : ''}`
}

/** The tax row on a customer's copy: "GST (15%)" by its own name, otherwise the customer's word for tax. */
export const customerTaxHeading = (tax: Row | undefined, t: (key: string) => string) => valueAddedTax(tax) ? taxHeading(tax) : t('portal.tax')

/** The lines a customer's copy carries under the totals, in the customer's language. */
export function customerTaxLines(tax: Row | undefined, t: (key: string, values?: Record<string, unknown>) => string) {
  const facts = taxFacts(tax)
  return [
    // What the customer signed about tax, in the words they signed, such as why none is charged.
    facts.note ?? '',
    facts.registration ? t('invoice.taxRegistration', { label: facts.label === 'Tax' ? 'tax' : facts.label, number: facts.registration }) : '',
    facts.reverseCharge ? t('invoice.customerTaxId', { number: facts.reverseCharge.customerTaxId }) : '',
    facts.reverseCharge ? t('invoice.reverseCharge') : '',
  ].filter(Boolean)
}
