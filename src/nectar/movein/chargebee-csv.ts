import { CsvIntake } from '../../modules/import-kit/src/door/intake/csv'
import { DoorError } from '../../modules/import-kit/src/door/protocol'
import { insist, NectarError } from '../core'

export const CHARGEBEE_CUSTOMERS_BYTES = 2_000_000
export const CHARGEBEE_CUSTOMERS_FIELD = 'chargebee_customers'
const addressFields = ['line1', 'line2', 'line3', 'city', 'state', 'state_code', 'zip', 'country'] as const
const fields = [
  'customer[id]', 'customer[first_name]', 'customer[last_name]', 'customer[company]', 'customer[email]',
  'customer[preferred_currency_code]', 'customer[taxability]', 'customer[exempt_number]', 'subscription[id]',
  ...addressFields.map(field => `billing_address[${field}]`),
]

export function readChargebeeCustomers(bytes: Uint8Array) {
  const csv = new CsvIntake(fields, { maxBytes: CHARGEBEE_CUSTOMERS_BYTES, maxRecordBytes: 32_768, maxRecords: 2_000 })
  const rows: { row: number; cells: Record<string, string> }[] = []
  const add = (record: string | undefined, row: number) => {
    if (record !== undefined) rows.push({ row, cells: JSON.parse(record) })
  }
  let contents: string
  try {
    contents = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new NectarError('chargebee_csv_invalid_utf8', 422)
  }
  try {
    for (const character of contents) {
      const row = csv.row
      add(csv.push(character), row)
    }
    add(csv.finish(), csv.row)
  } catch (error) {
    if (error instanceof DoorError) throw new NectarError(error.code, error.status, error.details)
    throw error
  }
  insist(rows.length, 'chargebee_csv_has_no_customer_rows', 422)
  const headers = rows[0].cells
  insist(Object.hasOwn(headers, 'customer[id]') && Object.hasOwn(headers, 'customer[email]')
    && !Object.hasOwn(headers, 'subscription[id]'), 'chargebee_csv_expected_customer_headers', 422)
  return rows
}

export function chargebeeBillingAddress(cells: Record<string, string>) {
  const address = Object.fromEntries(addressFields.map(field => [field, cells[`billing_address[${field}]`]?.trim() ?? '']))
  return [address.line1, address.line2, address.line3, address.city, address.state_code || address.state, address.zip, address.country]
    .filter(Boolean).join(', ')
}
