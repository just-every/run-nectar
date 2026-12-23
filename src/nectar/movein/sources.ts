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

/** Sources whose subscriptions the owner can start here. Chargebee ones stay in shadow. */
export type CutoverSource = Exclude<MoveSource, 'chargebee'>
export const isCutoverSource = (source: unknown): source is CutoverSource => source === 'stripe' || source === 'paddle'

export const paddleReference = (ref: string) => `paddle:${ref}`
export const isPaddleReference = (reference: unknown) => typeof reference === 'string' && reference.startsWith('paddle:')

export const chargebeeSite = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
export const chargebeeReference = (site: string, ref: string) => `chargebee:${site}:${ref}`

export function chargebeeCustomerSource(reference: unknown) {
  if (typeof reference !== 'string') return null
  const match = /^chargebee:([^:]+):(.+)$/.exec(reference)
  return match && chargebeeSite.test(match[1]) ? { site: match[1], ref: match[2] } : null
}
