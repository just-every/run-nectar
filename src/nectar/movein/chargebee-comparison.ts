import type { Bindings } from '../../auth.server'
import { all, parseJson, type Row } from '../core'
import type { Rating } from '../rating'

export async function compareChargebeeInvoice(env: Bindings, invoices: Row[], period: { start: string; end: string }, rating: Rating) {
  const source = 'chargebee'
  const overlapping = invoices.filter(invoice => invoice.provider === source && invoice.status !== 'void'
    && invoice.period_start < period.end && (invoice.period_end > period.start || invoice.period_start === period.start))
  const [invoice] = overlapping
  if (overlapping.length !== 1 || invoice.period_start !== period.start || invoice.period_end !== period.end
    || parseJson<Row>(invoice.source_json, {}).shadowComparable !== true) return { source, found: false }

  const sourceLines = parseJson<Row[]>(invoice.lines_json, [])
  const refs = new Map((await all(env, "SELECT id, provider_ref FROM nc_prices WHERE created_by='import:chargebee'")).map(row => [row.id, row.provider_ref]))
  const lineKey = (line: Rating['lines'][number]) => line.priceId ? refs.get(line.priceId) ?? line.priceId : line.kind
  const ratedLines = new Map<string, Rating['lines']>()
  for (const line of rating.lines) {
    const key = lineKey(line)
    const group = ratedLines.get(key) ?? []
    group.push(line)
    ratedLines.set(key, group)
  }
  const capturedLines = new Map(sourceLines.map(line => [line.price_ref, line]))
  const prices = [...new Set([...ratedLines.keys(), ...capturedLines.keys()])].sort()
  const rows = prices.map(price => {
    const ours = ratedLines.get(price) ?? [], theirs = capturedLines.get(price)
    const nectarCents = ours.reduce((sum, line) => sum + line.amountCents, 0)
    const incumbentCents = theirs?.amount_cents ?? 0
    return { price, nectarCents, incumbentCents, matches: ours.length === 1 && !!theirs && nectarCents === incumbentCents
      && String(theirs.quantity) === ours[0].quantity && ours[0].periodStart === theirs.period_start && ours[0].periodEnd === theirs.period_end }
  })
  return {
    source, found: true, invoices: [invoice.number], rows,
    incumbentSubtotalCents: invoice.total_cents - invoice.tax_cents, nectarSubtotalCents: rating.subtotalCents,
    incumbentTaxCents: invoice.tax_cents, incumbentTotalCents: invoice.total_cents,
    reconciled: rows.every(row => row.matches) && rating.taxCents === invoice.tax_cents && rating.totalCents === invoice.total_cents,
  }
}
