// One sales line for each different tax on an issued invoice, from the tax facts
// frozen on it, and the same split for a credit on it. Nectar knows one declared
// rate and whether a line is taxable. It does not know whether an untaxed line
// is zero-rated, exempt or outside the tax, so it says only that none was charged.
import { parseJson, type Row } from '../core'
import { shareCents } from '../payment-matching'
import type { SalesLine, SalesTax } from './sales-shape'

type TaxLabel = { country: string; name: string }

function taxName(tax: Row, business: { tax_country: string; tax_label: string }, retained: boolean): TaxLabel {
  if (tax.label) return { country: tax.jurisdiction, name: tax.label }
  if (tax.jurisdiction === 'AU') return { country: 'AU', name: 'GST' }
  // The tax facts kept after an erasure leave out the tax's name.
  if (retained && business.tax_country !== 'US' && business.tax_country === tax.jurisdiction && business.tax_label) return { country: tax.jurisdiction, name: business.tax_label }
  return { country: 'US', name: 'sales tax' }
}

const rateText = (rate: string) => rate.includes('.') ? rate.replace(/\.?0+$/, '') : rate

/** Null when the facts cannot give lines that add up to the invoice. */
export function invoiceLines(invoice: Row, business: { tax_country: string; tax_label: string }): SalesLine[] | null {
  const calculation = parseJson<Row>(invoice.calculation_json, {})
  // A plan change's invoice repeats only VAT or GST. The change keeps the tax it was priced under.
  const priced = parseJson<Row>(invoice.plan_tax_json, {})
  const own: Row | undefined = calculation.tax?.mode ? calculation.tax : priced.mode ? priced : undefined
  const section: Row | undefined = calculation.inputs?.consolidation?.sections?.find((row: Row) => row.calculation?.tax?.mode)?.calculation.tax
  const kept = parseJson<Row>(invoice.kept_tax_json, {})
  const tax = own ?? section ?? (kept.mode ? kept : undefined)
  if (!tax) return null

  // A correction of earlier usage or a plan change brings its own tax with it.
  const corrections = [...calculation.inputs?.usageAdjustments ?? []].filter((row: Row) => row.taxCents)
  const taxed = invoice.taxable_cents + corrections.reduce((sum: number, row: Row) => sum + row.line.amountCents, 0)
  const untaxed = invoice.subtotal_cents - taxed
  const parts = (section && !own ? calculation.inputs.consolidation.sections.length : 1) + corrections.length
  const { country, name } = taxName(tax, business, !own && !section)
  const about = (treatment: SalesTax['treatment'], amount = 0, rate = '0'): SalesTax => ({ amount, country, name, treatment, rate })

  let first: SalesTax | null
  if (tax.reverseCharge || String(tax.rule ?? '').startsWith('reverse charge')) first = about('reverse-charge')
  else if (tax.exempt) first = country === 'US' ? null : about('exempt')
  else if (tax.mode === 'no_tax') first = null
  else if (tax.mode !== 'flat_rate') return null
  else if (invoice.tax_cents) {
    if (!tax.rate) return null
    first = about('standard', invoice.tax_cents, rateText(String(tax.rate)))
  } else first = Number(tax.rate) === 0 && tax.rate !== undefined ? about('zero') : null
  if (!first?.amount && invoice.tax_cents) return null
  if (taxed < 0 || untaxed < 0 || (first?.amount && taxed === 0)) return null

  if (!first) return [{ description: `Invoice ${invoice.number}`, net: invoice.subtotal_cents, tax: null }]
  return [
    ...(taxed ? [{ description: `Invoice ${invoice.number}`, net: taxed, tax: first, ...(parts > 1 ? { parts } : {}) }] : []),
    ...(untaxed ? [{ description: `Invoice ${invoice.number}, not taxed`, net: untaxed, tax: null }] : []),
  ]
}

/** Split a credit of `net` and `tax` over the lines of the invoice it is on. */
export function creditLines(lines: SalesLine[], description: string, net: number, tax: number): SalesLine[] | null {
  const [first, second] = lines
  const taxed = first.tax
  if (tax && !taxed?.amount) return null
  const firstNet = !second ? net
    : taxed?.amount ? Math.min(net, shareCents(first.net, tax, taxed.amount))
    : shareCents(net, first.net, first.net + second.net)
  return [
    ...(firstNet || tax ? [{ ...first, description, net: firstNet, tax: taxed && { ...taxed, amount: tax } }] : []),
    ...(net - firstNet ? [{ ...second, description: `${description}, not taxed`, net: net - firstNet }] : []),
  ]
}
