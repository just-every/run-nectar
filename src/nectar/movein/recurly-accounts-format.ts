import { CsvIntake } from '../../modules/import-kit/src/door/intake/csv'
import { DoorError } from '../../modules/import-kit/src/door/protocol'
import { insist, NectarError } from '../core'

export const RECURLY_ACCOUNTS_FIELD = 'recurly_accounts'
export const RECURLY_ACCOUNTS_FILE_BYTES = 6_000_000
export const RECURLY_ACCOUNTS = { namespace: 'recurly', mappingVersion: 'recurly-accounts-1' }

const customerColumns = [
  'account_code', 'account_email', 'account_company_name', 'account_first_name', 'account_last_name',
  'account_address1', 'account_address2', 'account_city', 'account_state', 'account_postal_code',
  'account_country',
] as const
const fields = [...customerColumns, 'account_tax_exempt', 'closed_at', 'bill_to', 'parent_account_code'] as const
const required = ['account_code', 'account_email', 'account_company_name', 'account_first_name', 'account_last_name'] as const
type Account = Partial<Record<typeof fields[number], string>>

export function readRecurlyAccounts(bytes: Uint8Array) {
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { throw new NectarError('recurly_csv_requires_utf8') }

  const parser = new CsvIntake(fields, { maxBytes: RECURLY_ACCOUNTS_FILE_BYTES, maxRecordBytes: 100_000, maxRecords: 10_000 })
  const accounts: { row: number; account: Account }[] = []
  const add = (json: string | undefined, row: number) => {
    if (json === undefined) return
    const account: Account = JSON.parse(json)
    accounts.push({ row, account })
  }
  try {
    for (const character of text) {
      const row = parser.row
      add(parser.push(character), row)
    }
    add(parser.finish(), parser.row)
  } catch (error) {
    if (error instanceof DoorError) throw new NectarError(`recurly_${error.code}`, error.status, error.details)
    throw error
  }
  const missing = required.filter(field => !parser.columns.includes(field))
  insist(!missing.length, 'recurly_accounts_missing_columns', 400, { missing })
  insist(accounts.length, 'recurly_accounts_csv_has_no_rows')
  const mappedColumns = new Set<string>(customerColumns)
  return { accounts, omittedColumns: parser.columns.filter(column => !mappedColumns.has(column)) }
}
