import type { Bindings } from '../../auth.server'
import { actorLabel, requireMember, type Actor } from '../actor'
import { requireBusiness } from '../business'
import { commit, guard, insist, one, stmt } from '../core'
import type { Input } from '../input'
import { pantryClient, pantryOrigin, pantryRecord } from './pantry'

export interface PantryMapping {
  origin: string
  incomeAccountId: string
  bankAccountId: string
}

export const pantryMapping = (env: Bindings) => one<PantryMapping>(env,
  'SELECT origin, income_account_id AS incomeAccountId, bank_account_id AS bankAccountId FROM nc_pantry_mapping WHERE id=1')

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

export async function configurePantry(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  const incomeAccountId = input.text('income_account')
  const bankAccountId = input.text('bank_account')
  await requireBusiness(env)
  const origin = pantryOrigin(env)
  insist(origin, 'pantry_connection_missing', 409)

  const { accounts, bankAccounts } = await pantryAccounts(env)
  insist(accounts.some(account => account.id === incomeAccountId), 'pantry_income_account_unknown', 409)
  insist(bankAccounts.some(account => account.id === bankAccountId), 'pantry_bank_account_unknown', 409)
  await commit(env, [
    guard(env, 'pantry_origin_changed', 'NOT EXISTS(SELECT 1 FROM nc_pantry_mapping WHERE origin<>?)', origin),
    stmt(env, `INSERT INTO nc_pantry_mapping(id,origin,income_account_id,bank_account_id) VALUES(1,?,?,?)
    ON CONFLICT(id) DO UPDATE SET income_account_id=excluded.income_account_id,bank_account_id=excluded.bank_account_id`,
  origin, incomeAccountId, bankAccountId)], {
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
  insist(mapping && mapping.origin === client.origin, 'pantry_mapping_required', 409)
  insist(await one(env, "SELECT 1 FROM nc_customers WHERE id=? AND erased_at IS NULL AND currency='USD'", customerId),
    'customer_not_found', 404)
  const result = pantryRecord(await client.call(`contacts?${new URLSearchParams({ id: contactId })}`))
  insist(Array.isArray(result.contacts), 'pantry_invalid_response', 502)
  insist(result.contacts.some(value => {
    const row = pantryRecord(value)
    return row.id === contactId && row.kind === 'customer' && row.active !== false && row.active !== 0
  }), 'pantry_customer_contact_unknown', 409)
  await commit(env, [
    guard(env, 'customer_not_found', 'EXISTS(SELECT 1 FROM nc_customers WHERE id=? AND erased_at IS NULL)', customerId),
    stmt(env, `INSERT INTO nc_pantry_contacts(customer_id,contact_id) VALUES(?,?)
      ON CONFLICT(customer_id) DO UPDATE SET contact_id=excluded.contact_id`, customerId, contactId),
  ], { actor: actorLabel(actor), action: 'pantry.contact', subject: customerId, detail: { contactId } })
  return { customerId, contactId }
}
