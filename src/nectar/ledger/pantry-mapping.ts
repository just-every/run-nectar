import type { Bindings } from '../../auth.server'
import { actorLabel, requireMember, type Actor } from '../actor'
import { requireBusiness } from '../business'
import { commit, insist, one, stmt } from '../core'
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
  const existing = await pantryMapping(env)
  insist(!existing || existing.origin === origin, 'pantry_origin_changed', 409)

  const { accounts, bankAccounts } = await pantryAccounts(env)
  insist(accounts.some(account => account.id === incomeAccountId), 'pantry_income_account_unknown', 409)
  insist(bankAccounts.some(account => account.id === bankAccountId), 'pantry_bank_account_unknown', 409)
  await commit(env, [stmt(env, `INSERT INTO nc_pantry_mapping(id,origin,income_account_id,bank_account_id) VALUES(1,?,?,?)
    ON CONFLICT(id) DO UPDATE SET income_account_id=excluded.income_account_id,bank_account_id=excluded.bank_account_id`,
  origin, incomeAccountId, bankAccountId)], {
    actor: actorLabel(actor), action: 'pantry.configure', subject: 'installation-business', detail: { incomeAccountId, bankAccountId },
  })
  return { incomeAccountId, bankAccountId }
}
