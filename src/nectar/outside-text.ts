// Text that somebody outside the company may have written.

// Control characters and the invisible marks that hide, join or turn text
// around. Joiners inside a script or an emoji, tabs and line breaks stay.
const HIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g

/** Every text inside a posted value as a person will read it. */
export function readable<T>(value: T): T {
  if (typeof value === 'string') return value.replace(HIDDEN, '') as T
  if (Array.isArray(value)) return value.map(readable) as T
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, readable(item)])) as T
  return value
}

/** Outside words inside one of Nectar's own sentences: one line, in quotation marks they cannot close. */
export const quoted = (text: unknown, max = 100) => {
  const line = readable(String(text ?? '')).replace(/[“”„‟"]/g, "'").replace(/\s+/g, ' ').trim()
  return `“${line.length > max ? `${line.slice(0, max)}…` : line}”`
}
