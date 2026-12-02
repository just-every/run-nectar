import { CsvIntake } from '../../modules/import-kit/src/door/intake/csv'
import { assertNoCredentials, CredentialError } from '../../modules/import-kit/src/provenance/credentials'
import { paymentSecretField } from './chargebee-fields'
import { DoorError } from '../../modules/import-kit/src/door/protocol'
import { insist, NectarError } from '../core'
import { parseCsv } from '../usage'

export const CHARGEBEE_CUSTOMERS_BYTES = 2_000_000
export const CHARGEBEE_CUSTOMERS_FIELD = 'chargebee_customers'
const addressFields = ['line1', 'line2', 'line3', 'city', 'state', 'state_code', 'zip', 'country'] as const
const customerFields = [
  'customer[id]', 'customer[first_name]', 'customer[last_name]', 'customer[company]', 'customer[email]',
  'customer[preferred_currency_code]', 'customer[taxability]', 'customer[exempt_number]',
  ...addressFields.map(field => `billing_address[${field}]`),
]
const mappedFields = new Set(customerFields)

export function readChargebeeCsv(bytes: Uint8Array) {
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
  // Chargebee field names occupy one header line. Project every column so the
  // preview can account for values that only stay in the original.
  const [header = []] = parseCsv(contents.slice(0, contents.search(/\r|\n|$/)))
  const csv = new CsvIntake(header, { maxBytes: CHARGEBEE_CUSTOMERS_BYTES, maxRecordBytes: 32_768, maxRecords: 2_000 })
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
  insist(csv.columns.length > 0 && csv.columns.length === header.length && header.every((field, i) => field === csv.columns[i] && field.trim()), 'chargebee_csv_invalid_headers', 422)
  return { headers: header, rows }
}

export function readChargebeeCustomers(bytes: Uint8Array) {
  const { rows } = readChargebeeCsv(bytes)
  insist(rows.length, 'chargebee_csv_has_no_customer_rows', 422)
  const headers = rows[0].cells
  insist(Object.hasOwn(headers, 'customer[id]') && !Object.hasOwn(headers, 'subscription[id]'), 'chargebee_csv_expected_customer_headers', 422)
  return rows
}

export function rejectChargebeeSecrets(rows: ReturnType<typeof readChargebeeCustomers>) {
  for (const { row, cells } of rows) {
    try {
      for (const [column, value] of Object.entries(cells)) {
        const parts = column.split(/[\[\]]+/).filter(part => part && !/^\d+$/.test(part))
        for (const field of parts) assertNoCredentials({ [field]: value })
      }
    } catch (error) {
      if (error instanceof CredentialError) throw new NectarError('chargebee_csv_contains_credentials', 422, { row })
      throw error
    }
    const field = Object.keys(cells).find(field => cells[field].trim() && (
      paymentSecretField.test(field.trim().replace(/\[\d+\]/g, ''))
      || /^(?:(?:credit )?card number|bank account number|iban|cvv|cvc|card security code)$/i.test(field.trim().replace(/[_-]+/g, ' '))
    ))
    insist(!field, 'chargebee_csv_contains_payment_details', 422, { row, field })
  }
}

export function originalOnlyChargebeeFields(cells: Record<string, string>, taxExempt: number) {
  return Object.keys(cells).filter(field => cells[field].trim() && (
    !mappedFields.has(field)
    || ((field === 'customer[first_name]' || field === 'customer[last_name]') && cells['customer[company]']?.trim())
    || (field === 'billing_address[state]' && cells['billing_address[state_code]']?.trim())
    || (field === 'customer[exempt_number]' && !taxExempt)
  ))
}

export function chargebeeBillingAddress(cells: Record<string, string>) {
  const address = Object.fromEntries(addressFields.map(field => [field, cells[`billing_address[${field}]`]?.trim() ?? '']))
  return [address.line1, address.line2, address.line3, address.city, address.state_code || address.state, address.zip, address.country]
    .filter(Boolean).join(', ')
}
