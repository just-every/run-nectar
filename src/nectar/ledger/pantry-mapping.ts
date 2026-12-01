import type { Bindings } from '../../auth.server'
import { actorLabel, requireMember, requireOwner, type Actor } from '../actor'
import { requireBusiness } from '../business'
import { commit, guard, insist, one, stmt } from '../core'
import type { Input } from '../input'
import { requireFreshFactor } from '../mfa'
import { pantryClient, pantryRecord } from './pantry'

export interface PantryMapping {
  origin: string
  incomeAccountId: string
  bankAccountId: string
  taxCodeId: string | null
  connectionHash: string | null
}

export const pantryMapping = (env: Bindings) => one<PantryMapping>(env,
  `SELECT origin, income_account_id AS incomeAccountId, bank_account_id AS bankAccountId,
    tax_code_id AS taxCodeId,connection_hash AS connectionHash FROM nc_pantry_mapping WHERE id=1`)

function choices(values: unknown) {
  insist(Array.isArray(values), 'pantry_invalid_response', 502)
  return values.map(value => {
    const row = pantryRecord(value)
    insist(typeof row.id === 'string' && typeof row.name === 'string', 'pantry_invalid_response', 502)
    return { id: row.id, name: typeof row.code === 'string' ? `${row.code} · ${row.name}` : row.name }
  })
}

export async function pantryAccounts(env: Bindings) {
  const state = pantryRecord(await pantryClient(env).call('state'))
  insist(Array.isArray(state.taxCodes), 'pantry_invalid_response', 502)
  const taxCodes = state.taxCodes.map(value => {
    const code = pantryRecord(value)
    insist(typeof code.id === 'string', 'pantry_invalid_response', 502)
    return { id: code.id, name: typeof code.name === 'string' ? code.name : typeof code.code === 'string' ? code.code : code.id }
  }).filter(code => code.id !== 'exempt')
  return { accounts: choices(state.accounts), bankAccounts: choices(state.bankAccounts), taxCodes }
}

const livePostings = `SELECT 1 FROM nc_pantry_postings p JOIN nc_invoices i ON i.id=p.invoice_id
  JOIN nc_customers c ON c.id=i.customer_id WHERE c.erased_at IS NULL`
const mappingUsed = 'SELECT 1 FROM nc_pantry_contacts UNION ALL SELECT 1 FROM nc_pantry_postings'

async function verifyRotation(env: Bindings, actor: Actor, client: ReturnType<typeof pantryClient>) {
  requireOwner(actor)
  await requireFreshFactor(env, actor)
  const witness = await one<{ remoteId: string; number: string; totalCents: number; contactId: string }>(env, `
    SELECT p.remote_id AS remoteId,i.number,i.total_cents AS totalCents,json_extract(p.body_json,'$.customerId') AS contactId
    FROM nc_pantry_postings p JOIN nc_invoices i ON i.id=p.invoice_id
    JOIN nc_customers c ON c.id=i.customer_id
    WHERE p.kind='invoice' AND p.remote_id IS NOT NULL AND c.erased_at IS NULL ORDER BY i.issued_at DESC LIMIT 1`)
  if (!witness) return false
  const result = pantryRecord(await client.call(`invoices?${new URLSearchParams({ id: witness.remoteId })}`))
  insist(Array.isArray(result.invoices) && result.invoices.length === 1, 'pantry_book_unverified', 409)
  const invoice = pantryRecord(result.invoices[0])
  insist(invoice.id === witness.remoteId && invoice.number === witness.number && invoice.customer_id === witness.contactId &&
    invoice.total_cents === witness.totalCents, 'pantry_book_unverified', 409)
  return true
}

export async function configurePantry(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  const incomeAccountId = input.text('income_account')
  const bankAccountId = input.text('bank_account')
  await requireBusiness(env)
  const client = pantryClient(env)
  const { origin } = client
  const [mapping, hash] = await Promise.all([pantryMapping(env), client.credentialHash()])
  const taxCodeId = input.text('tax_code', { optional: true, fallback: mapping?.taxCodeId ?? '' }) || null
  insist(!mapping || mapping.origin === origin, 'pantry_origin_changed', 409)
  const rotating = mapping?.connectionHash != null && mapping.connectionHash !== hash
  const verified = rotating && await verifyRotation(env, actor, client)
  if (rotating) {
    insist(verified || !await one(env, `${mappingUsed} LIMIT 1`), 'pantry_book_unverified', 409)
    insist(!await one(env, `${livePostings} AND p.remote_id IS NULL LIMIT 1`), 'pantry_rotation_pending', 409)
  }
  if (!mapping?.connectionHash) {
    insist(!await one(env, `${livePostings} AND p.credential_hash<>? LIMIT 1`, hash), 'pantry_retry_credential_changed', 409)
  }

  const { accounts, bankAccounts, taxCodes } = await pantryAccounts(env)
  insist(accounts.some(account => account.id === incomeAccountId), 'pantry_income_account_unknown', 409)
  insist(bankAccounts.some(account => account.id === bankAccountId), 'pantry_bank_account_unknown', 409)
  insist(!taxCodeId || taxCodes.some(code => code.id === taxCodeId), 'pantry_tax_code_unknown', 409)
  await commit(env, [
    guard(env, 'stale', 'NOT EXISTS(SELECT 1 FROM nc_pantry_mapping WHERE origin<>? OR connection_hash IS NOT ? OR tax_code_id IS NOT ?)',
      origin, mapping?.connectionHash ?? null, mapping?.taxCodeId ?? null),
    ...(!mapping?.connectionHash ? [guard(env, 'stale', `NOT EXISTS(${livePostings} AND p.credential_hash<>?)`, hash)] : []),
    ...(rotating ? [
      guard(env, 'stale', `? OR NOT EXISTS(${mappingUsed})`, Number(verified)),
      guard(env, 'stale', `NOT EXISTS(${livePostings} AND p.remote_id IS NULL)`),
    ] : []),
    stmt(env, `INSERT INTO nc_pantry_mapping(id,origin,income_account_id,bank_account_id,connection_hash,tax_code_id) VALUES(1,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET income_account_id=excluded.income_account_id,bank_account_id=excluded.bank_account_id,
      connection_hash=excluded.connection_hash,tax_code_id=excluded.tax_code_id`, origin, incomeAccountId, bankAccountId, hash, taxCodeId)], {
    actor: actorLabel(actor), action: 'pantry.configure', subject: 'installation-business', detail: { incomeAccountId, bankAccountId, taxCodeId },
  })
  return { incomeAccountId, bankAccountId, taxCodeId }
}

export async function mapPantryContact(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  const customerId = input.text('customer')
  const contactId = input.text('contact')
  const mapping = await pantryMapping(env)
  const client = pantryClient(env)
  insist(mapping?.origin === client.origin && mapping.connectionHash === await client.credentialHash(), 'pantry_mapping_required', 409)
  const customer = "SELECT 1 FROM nc_customers WHERE id=? AND erased_at IS NULL AND billing_entity_id IS NULL AND currency='USD'"
  insist(await one(env, customer, customerId),
    'customer_not_found', 404)
  const result = pantryRecord(await client.call(`contacts?${new URLSearchParams({ id: contactId })}`))
  insist(Array.isArray(result.contacts), 'pantry_invalid_response', 502)
  insist(result.contacts.some(value => {
    const row = pantryRecord(value)
    return row.id === contactId && row.kind === 'customer' && row.active !== false && row.active !== 0
  }), 'pantry_customer_contact_unknown', 409)
  await commit(env, [
    guard(env, 'stale', 'EXISTS(SELECT 1 FROM nc_pantry_mapping WHERE connection_hash=?)', mapping.connectionHash),
    guard(env, 'stale', `EXISTS(${customer})`, customerId),
    stmt(env, `INSERT INTO nc_pantry_contacts(customer_id,contact_id) VALUES(?,?)
      ON CONFLICT(customer_id) DO UPDATE SET contact_id=excluded.contact_id`, customerId, contactId),
  ], { actor: actorLabel(actor), action: 'pantry.contact', subject: customerId, detail: { contactId } })
  return { customerId, contactId }
}
