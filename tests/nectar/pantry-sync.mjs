import assert from 'node:assert/strict'

const origin = 'https://pantry.example.test'
const api = '/api/pantry/integration/v1/'
let edge

export function harnessOptions() {
  edge = {
    async fetch(request) {
      assert.equal(request.headers.has('authorization'), true)
      assert.equal(new URL(request.url).pathname, api + 'state')
      return Response.json({
        accounts: [{ id: 'income-sales', code: '4000', name: 'Sales income' }],
        bankAccounts: [{ id: 'bank-clearing', name: 'Bank clearing', account_id: 'bank-ledger' }],
      })
    },
  }
  return {
    localTime: '2026-08-29T20:00:00Z',
    settings: { PANTRY_ORIGIN: origin, PANTRY_INTEGRATION_TOKEN: 'synthetic-pantry-integration' },
    pantryFetch: edge.fetch,
  }
}

export async function pantrySyncFlow(h, owner) {
  const mapping = { income_account: 'income-sales', bank_account: 'bank-clearing' }
  await h.api('access.give', owner, { email: 'pantry-finance@example.test', name: 'Pantry Finance', role: 'finance' })
  const finance = await h.signIn('pantry-finance@example.test', { requested: true })
  await h.api('pantry.configure', undefined, mapping, 401)
  assert.equal((await h.api('pantry.configure', finance, { ...mapping, bank_account: 'bank-ledger' }, 409)).error, 'pantry_bank_account_unknown')
  assert.deepEqual(await h.api('pantry.configure', finance, mapping), { incomeAccountId: 'income-sales', bankAccountId: 'bank-clearing' })
  assert.ok((await h.api('audit', owner)).some(row => row.action === 'pantry.configure' && row.actor === 'pantry-finance@example.test'))
}
