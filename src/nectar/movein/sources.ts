export const MOVE_DESTINATION = 'billing'
export const MOVE_SOURCES = { stripe: 'stripe-billing-1', chargebee: 'chargebee-item-prices-1', paddle: 'paddle-billing-1' } as const
export type MoveSource = keyof typeof MOVE_SOURCES

export function isMoveSource(value: unknown, version?: unknown): value is MoveSource {
  return typeof value === 'string' && Object.hasOwn(MOVE_SOURCES, value)
    && (version === undefined || MOVE_SOURCES[value as MoveSource] === version)
}

const NAMES: Record<MoveSource, string> = { stripe: 'Stripe', chargebee: 'Chargebee', paddle: 'Paddle' }
export const moveSourceName = (source: unknown) => isMoveSource(source) ? NAMES[source] : 'Previous biller'

/** Which move wrote an imported record. */
export const importedBySource = (source: MoveSource) => `import:${source}`
export const sourceOfRecord = (createdBy: unknown): MoveSource => {
  const source = String(createdBy).replace(/^import:/, '')
  return isMoveSource(source) ? source : 'stripe'
}

/** The biller an imported customer came from, read from its reference there. Recurly customers come without subscriptions. */
export const customerSourceSql = (reference: string) => `CASE WHEN ${reference} LIKE 'chargebee:%' THEN 'chargebee' WHEN ${reference} LIKE 'paddle:%' THEN 'paddle' WHEN ${reference} LIKE 'recurly:%' THEN 'recurly' WHEN ${reference} IS NOT NULL THEN 'stripe' END`
/** The subscription's own ID at that biller. Here a Chargebee one also names its site. */
export const theirReference = (source: MoveSource, reference: unknown) => source === 'chargebee' ? chargebeeCustomerSource(reference)?.ref ?? String(reference) : String(reference)

export const paddleReference = (ref: string) => `paddle:${ref}`
export const isPaddleReference = (reference: unknown) => typeof reference === 'string' && reference.startsWith('paddle:')

export const chargebeeSite = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
export const chargebeeReference = (site: string, ref: string) => `chargebee:${site}:${ref}`

export function chargebeeCustomerSource(reference: unknown) {
  if (typeof reference !== 'string') return null
  const match = /^chargebee:([^:]+):(.+)$/.exec(reference)
  return match && chargebeeSite.test(match[1]) ? { site: match[1], ref: match[2] } : null
}
