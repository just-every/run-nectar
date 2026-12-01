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
  connectionHash: string | null
}

export const pantryMapping = (env: Bindings) => one<PantryMapping>(env,
  `SELECT origin, income_account_id AS incomeAccountId, bank_account_id AS bankAccountId,
    connection_hash AS connectionHash FROM nc_pantry_mapping WHERE id=1`)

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
  return { accounts: choices(state.accounts), bankAccounts: choices(state.bankAccounts) }
}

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
  insist(!mapping || mapping.origin === origin, 'pantry_origin_changed', 409)
  const rotating = mapping?.connectionHash != null && mapping.connectionHash !== hash
  const verified = rotating && await verifyRotation(env, actor, client)

  const { accounts, bankAccounts } = await pantryAccounts(env)
  insist(accounts.some(account => account.id === incomeAccountId), 'pantry_income_account_unknown', 409)
  insist(bankAccounts.some(account => account.id === bankAccountId), 'pantry_bank_account_unknown', 409)
  await commit(env, [
    guard(env, 'pantry_mapping_changed', 'NOT EXISTS(SELECT 1 FROM nc_pantry_mapping WHERE origin<>? OR connection_hash IS NOT ?)', origin, mapping?.connectionHash ?? null),
    ...(!mapping?.connectionHash ? [guard(env, 'pantry_retry_credential_changed', `NOT EXISTS(
      SELECT 1 FROM nc_pantry_postings p JOIN nc_invoices i ON i.id=p.invoice_id JOIN nc_customers c ON c.id=i.customer_id
      WHERE c.erased_at IS NULL AND p.credential_hash<>?)`, hash)] : []),
    ...(rotating ? [
      guard(env, 'pantry_book_unverified', '? OR NOT EXISTS(SELECT 1 FROM nc_pantry_contacts UNION ALL SELECT 1 FROM nc_pantry_postings)', Number(verified)),
      guard(env, 'pantry_rotation_pending', `NOT EXISTS(SELECT 1 FROM nc_pantry_postings p
        JOIN nc_invoices i ON i.id=p.invoice_id JOIN nc_customers c ON c.id=i.customer_id
        WHERE p.remote_id IS NULL AND c.erased_at IS NULL)`),
    ] : []),
    stmt(env, `INSERT INTO nc_pantry_mapping(id,origin,income_account_id,bank_account_id,connection_hash) VALUES(1,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET income_account_id=excluded.income_account_id,bank_account_id=excluded.bank_account_id,
      connection_hash=excluded.connection_hash`, origin, incomeAccountId, bankAccountId, hash)], {
    actor: actorLabel(actor), action: 'pantry.configure', subject: 'installation-business', detail: { incomeAccountId, bankAccountId },
  })
  return { incomeAccountId, bankAccountId }
}

export async function mapPantryContact(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  const customerId = input.text('customer')
  const contactId = input.text('contact')
  const mapping = await pantryMapping(env)
  const client = pantryClient(env)
  insist(mapping?.origin === client.origin && mapping.connectionHash === await client.credentialHash(), 'pantry_mapping_required', 409)
  insist(await one(env, "SELECT 1 FROM nc_customers WHERE id=? AND erased_at IS NULL AND currency='USD'", customerId),
    'customer_not_found', 404)
  const result = pantryRecord(await client.call(`contacts?${new URLSearchParams({ id: contactId })}`))
  insist(Array.isArray(result.contacts), 'pantry_invalid_response', 502)
  insist(result.contacts.some(value => {
    const row = pantryRecord(value)
    return row.id === contactId && row.kind === 'customer' && row.active !== false && row.active !== 0
  }), 'pantry_customer_contact_unknown', 409)
  await commit(env, [
    guard(env, 'pantry_mapping_changed', 'EXISTS(SELECT 1 FROM nc_pantry_mapping WHERE connection_hash=?)', mapping.connectionHash),
    guard(env, 'customer_not_found', 'EXISTS(SELECT 1 FROM nc_customers WHERE id=? AND erased_at IS NULL)', customerId),
    stmt(env, `INSERT INTO nc_pantry_contacts(customer_id,contact_id) VALUES(?,?)
      ON CONFLICT(customer_id) DO UPDATE SET contact_id=excluded.contact_id`, customerId, contactId),
  ], { actor: actorLabel(actor), action: 'pantry.contact', subject: customerId, detail: { contactId } })
  return { customerId, contactId }
}
