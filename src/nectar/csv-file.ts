/** A cell a spreadsheet reads as text, never as a formula. */
const cell = (value: unknown) => {
  const text = value === null || value === undefined ? '' : String(value)
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}
export const csv = (header: string[], rows: unknown[][]) => [header, ...rows].map(row => row.map(cell).join(',')).join('\r\n') + '\r\n'

export const file = (body: string, name: string, type: string) => new Response(body, { headers: { 'content-type': type, 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } })
