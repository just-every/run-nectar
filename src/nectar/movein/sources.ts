export const MOVE_DESTINATION = 'billing'
export const MOVE_SOURCES = { stripe: 'stripe-billing-1', chargebee: 'chargebee-item-prices-1' } as const
export type MoveSource = keyof typeof MOVE_SOURCES

export function isMoveSource(value: unknown, version?: unknown): value is MoveSource {
  return typeof value === 'string' && Object.hasOwn(MOVE_SOURCES, value)
    && (version === undefined || MOVE_SOURCES[value as MoveSource] === version)
}

export const moveSourceName = (source: unknown) => source === 'chargebee' ? 'Chargebee' : source === 'stripe' ? 'Stripe' : 'Previous biller'

export const chargebeeSite = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
export const chargebeeReference = (site: string, ref: string) => `chargebee:${site}:${ref}`

export function chargebeeCustomerSource(reference: unknown) {
  if (typeof reference !== 'string') return null
  const match = /^chargebee:([^:]+):(.+)$/.exec(reference)
  return match && chargebeeSite.test(match[1]) ? { site: match[1], ref: match[2] } : null
}
