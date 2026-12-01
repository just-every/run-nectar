import type { Bindings } from '../auth.server'
import { insist, parseJson } from './core'
import type { Input } from './input'

interface CustomerField {
  key: string
  label: string
  hint?: string
}

export function customerFields(env: Bindings): CustomerField[] {
  const fields = parseJson<unknown>(env.NECTAR_CUSTOMER_FIELDS ?? '[]', null)
  insist(Array.isArray(fields) && fields.length <= 50, 'invalid_customer_fields_config', 500)
  const keys = new Set<string>()
  for (const field of fields) {
    insist(field && typeof field === 'object' && !Array.isArray(field)
      && typeof field.key === 'string' && /^[a-z][a-z0-9_]{0,39}$/.test(field.key)
      && !keys.has(field.key) && typeof field.label === 'string' && field.label.trim()
      && (field.hint === undefined || typeof field.hint === 'string'), 'invalid_customer_fields_config', 500)
    keys.add(field.key)
  }
  return fields
}

export const customerFieldInputName = (key: string) => `metadata_${key}`

export function initialCustomerMetadata(env: Bindings, input: Input) {
  const entries = customerFields(env).map(({ key }) => [key, input.text(customerFieldInputName(key), { max: 160, optional: true })])
  return Object.fromEntries(entries.filter(([, value]) => value))
}

export function customerFieldValue(metadata: Record<string, string>, key: string) {
  return Object.hasOwn(metadata, key) ? metadata[key] : ''
}
