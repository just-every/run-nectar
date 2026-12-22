// Splits collected cash by the source each paying account's join link recorded. Every row and every currency total
// comes from the same grouped query, so the split always adds up to the totals beside it.
type Via = 'join_link' | 'source_removed' | 'other'
export interface SourceLabel { origin: string | null; via: Via }
export interface SourceMovement extends SourceLabel { currency: string | null; grossCents: number; refundedCents: number }

const LISTED = 100

// nc_payment_link_attempts keeps the source, one completed join per account. Erasure deletes it and an exported
// copy leaves it out, while the attribution written with the same join stays and shows that a source is missing.
export const sourceColumns = `j.join_source_json AS origin,
  CASE WHEN j.id IS NOT NULL THEN 'join_link'
    WHEN EXISTS(SELECT 1 FROM nc_payment_link_attributions k WHERE k.customer_id=m.account AND k.status='complete' AND k.created_at<=?3
      AND NOT EXISTS(SELECT 1 FROM nc_payment_links p WHERE p.id=k.link_id AND json_extract(p.terms_json,'$.invoice.id') IS NOT NULL))
    AND NOT EXISTS(SELECT 1 FROM nc_payment_link_attempts o WHERE o.customer_id=m.account) THEN 'source_removed' ELSE 'other' END AS via`
export const sourceJoin = "LEFT JOIN nc_payment_link_attempts j ON j.customer_id=m.account AND j.status='complete' AND j.completed_at<=?3"

const cents = (value: number) => {
  if (!Number.isSafeInteger(value)) throw new Error('Invalid billing amount')
  return value
}

export function collectionsBySource(movements: SourceMovement[]) {
  const currencies = new Map<string, { source: string | null; medium: string | null; campaign: string | null; via: Via; currency: string; grossCents: number; refundedCents: number; netCents: number }[]>()
  for (const { currency, origin, via, grossCents, refundedCents } of movements) {
    if (!currency) continue
    const carried = origin ? JSON.parse(origin) as { source: string; medium: string | null; campaign: string | null } : null
    const rows = currencies.get(currency) ?? []
    rows.push({ source: carried?.source ?? null, medium: carried?.medium ?? null, campaign: carried?.campaign ?? null, via,
      currency, grossCents: cents(grossCents), refundedCents: cents(refundedCents), netCents: grossCents - refundedCents })
    currencies.set(currency, rows)
  }
  // Money without a source leads each currency, so a long list never hides it. The rest follow by cash moved.
  const lists = [...currencies.values()].map(rows => rows.sort((a, b) =>
    Number(b.source === null) - Number(a.source === null) || (b.grossCents + b.refundedCents) - (a.grossCents + a.refundedCents)))
  const bySourceRest = lists.filter(rows => rows.length > LISTED).map(rows => {
    const rest = rows.slice(LISTED), sum = (key: 'grossCents' | 'refundedCents') => cents(rest.reduce((total, row) => total + row[key], 0))
    const grossCents = sum('grossCents'), refundedCents = sum('refundedCents')
    return { currency: rest[0].currency, sourceCount: rest.length, grossCents, refundedCents, netCents: grossCents - refundedCents }
  })
  return { bySource: lists.flatMap(rows => rows.slice(0, LISTED)), bySourceComplete: !bySourceRest.length, bySourceRest }
}

const label = { type: ['string', 'null'] }, money = { type: 'integer' }
const amounts = { currency: { type: 'string' }, grossCents: money, refundedCents: money, netCents: money }
const closed = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false })
export const sourceRow = closed({ source: label, medium: label, campaign: label, via: { enum: ['join_link', 'source_removed', 'other'] }, ...amounts })
export const sourceOutputs = {
  bySourceComplete: { type: ['boolean', 'null'] },
  bySourceRest: { type: ['array', 'null'], items: closed({ ...amounts, sourceCount: money }) },
}
export const sourceDefinition = `bySource splits the same cash by the source recorded on the paying account's join link (utm_source, utm_medium, utm_campaign), however long after joining it was paid, and gives each refund to the account whose payment it returned. It records which link the account joined through, not why it bought. Rows with source null are unattributed: via "join_link" means the link carried no source, "source_removed" that the account joined through a link but its source record is gone (the customer was erased, or this store was restored from an export), and "other" that no completed join link is recorded. Within each currency, bySource plus bySourceRest equals amounts. At most ${LISTED} rows per currency are listed, the unattributed ones first and then the largest. When more exist, bySourceComplete is false and bySourceRest totals the rest.`
