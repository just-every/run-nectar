import type { Bindings } from '../../auth.server'
import { all, parseJson, type Row } from '../core'
import { micros } from '../decimal'
import type { Rating } from '../rating'

const DISCOUNTS = 'Discounts'

export async function compareChargebeeInvoice(env: Bindings, invoices: Row[], period: { start: string; end: string }, rating: Rating) {
  const source = 'chargebee'
  const overlapping = invoices.filter(invoice => invoice.provider === source && invoice.status !== 'void'
    && invoice.period_start < period.end && (invoice.period_end > period.start || invoice.period_start === period.start))
  const [invoice] = overlapping
  if (overlapping.length !== 1 || invoice.period_start !== period.start || invoice.period_end !== period.end
    || parseJson<Row>(invoice.source_json, {}).shadowComparable !== true) return { source, found: false, overlapping: overlapping.map(row => row.number) }

  // A one-time charge on the same bill is no part of what renews, so it is named and left out of the comparison.
  const billed = parseJson<Row[]>(invoice.lines_json, []), sourceLines = billed.filter(line => line.recurring)
  const oneTime = billed.filter(line => !line.recurring).reduce((sum, line) => sum + line.amount_cents - (line.discount_amount_cents ?? 0), 0)
  const priceIds = JSON.stringify(rating.lines.map(line => line.priceId).filter(Boolean))
  const refs = new Map((await all(env, "SELECT p.id, p.provider_ref FROM nc_prices p JOIN json_each(?) ids ON p.id=ids.value WHERE p.created_by='import:chargebee'", priceIds)).map(row => [row.id, row.provider_ref]))
  const lineKey = (line: Rating['lines'][number]) => line.priceId ? refs.get(line.priceId) ?? line.priceId : line.kind === 'discount' ? DISCOUNTS : line.kind
  const ratedLines = new Map<string, Rating['lines']>()
  for (const line of rating.lines) {
    const key = lineKey(line)
    const group = ratedLines.get(key) ?? []
    group.push(line)
    ratedLines.set(key, group)
  }
  const capturedLines = new Map(sourceLines.map(line => [line.price_ref, line]))
  const discount = sourceLines.reduce((sum, line) => sum + (line.discount_amount_cents ?? 0), 0)
  if (discount) capturedLines.set(DISCOUNTS, { amount_cents: -discount })
  const prices = [...new Set([...ratedLines.keys(), ...capturedLines.keys()])].sort()
  const rows = prices.map(price => {
    const ours = ratedLines.get(price) ?? [], theirs = capturedLines.get(price)
    const nectarCents = ours.reduce((sum, line) => sum + line.amountCents, 0)
    const incumbentCents = theirs?.amount_cents ?? 0
    const differences: string[] = []
    if (!ours.length) differences.push('Missing from Nectar')
    // Nectar takes a discount off each line it covers, so only its total can be compared.
    else if (ours.length > 1 && price !== DISCOUNTS) differences.push('Multiple lines in Nectar')
    if (!theirs) differences.push('Missing from Chargebee')
    if (ours.length && theirs && price === DISCOUNTS && nectarCents !== incumbentCents) differences.push('Discount amount')
    if (ours.length === 1 && theirs && price !== DISCOUNTS) {
      const [line] = ours
      if (nectarCents !== incumbentCents) differences.push('Line amount')
      if (line.quantity !== String(theirs.quantity)) differences.push('Quantity')
      if (line.periodStart !== theirs.period_start || line.periodEnd !== theirs.period_end) differences.push('Service period')
      if (theirs.unit_amount_cents != null && (!line.unitAmount || micros(line.unitAmount) !== BigInt(theirs.unit_amount_cents) * 10_000n))
        differences.push('Unit price')
    }
    return { price, nectarCents, incumbentCents, matches: differences.length === 0, differences }
  })
  const incumbentTotalCents = invoice.total_cents - oneTime
  return {
    source, found: true, invoices: [invoice.number], rows, ...(oneTime ? { oneTimeCents: oneTime } : {}),
    incumbentSubtotalCents: incumbentTotalCents - invoice.tax_cents, nectarSubtotalCents: rating.subtotalCents,
    incumbentTaxCents: invoice.tax_cents, incumbentTotalCents,
    reconciled: rows.every(row => row.matches) && rating.taxCents === invoice.tax_cents && rating.totalCents === incumbentTotalCents,
  }
}
