import { fingerprint } from './core'

export const erasedSandboxEventPrefix = 'erased-sandbox:'

export async function erasedSandboxEventId(customer: string, event: string) {
  return erasedSandboxEventPrefix + await fingerprint([customer, event])
}

// Withdraw incidental personal text while keeping sandbox calculation evidence
// and its references to the synthetic usage rows intact.
export function sandboxRedaction(value: unknown, personal: string[], events: ReadonlyMap<string, string>, key = ''): unknown {
  if (typeof value === 'string') {
    if (key === 'eventId' || key === 'eventIds' || key === 'consumedEvents') return events.get(value) ?? value
    if (['label', 'description', 'meterCode', 'unitLabel'].includes(key)) return personal.reduce((text, item) => text.split(item).join('[erased]'), value)
    return value
  }
  if (Array.isArray(value)) return value.map(item => sandboxRedaction(item, personal, events, key))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([field, item]) =>
    [field, sandboxRedaction(item, personal, events, key === 'meters' && field === 'code' ? 'meterCode' : field)]))
  return value
}
