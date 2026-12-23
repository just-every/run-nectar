// Which of Pantry's sales tax codes a US bill is recorded under. A person can
// save one, a call can name one, and otherwise the only active code at the rate
// the bills charge is the one: Pantry chooses VAT and GST codes the same way.
import { insist } from '../core'
import type { SalesEntry } from './sales-shape'

export interface TaxCode { id: string; name: string; country: string; rate: string | null }

/** The US rates these entries charge, each once, as numbers so that 8 and 8.00 are one rate. */
const usRates = (entries: SalesEntry[]) => new Set(entries.flatMap(entry => 'lines' in entry ? entry.lines : [])
  .flatMap(line => line.tax?.country === 'US' ? [Number(line.tax.rate)] : []))

export function salesTaxCode(entries: SalesEntry[], codes: TaxCode[], argument?: string, saved?: string | null): string | undefined {
  const own = codes.filter(code => code.country === 'US'), rates = usRates(entries)
  const choices = (rows: TaxCode[]) => ({ argument: 'salesTaxCodeId', choices: rows.map(({ id, name, rate }) => ({ id, name: rate === null ? name : `${name}, ${rate}%` })) })
  insist(!argument || own.some(code => code.id === argument), 'books_account_unknown', 409, choices(own))
  if (argument || saved) return argument ?? saved ?? undefined
  if (rates.size !== 1) return undefined
  const [rate] = rates, fits = own.filter(code => code.rate !== null && Number(code.rate) === rate)
  insist(fits.length < 2, 'books_choose_account', 409, choices(fits))
  return fits[0]?.id
}
