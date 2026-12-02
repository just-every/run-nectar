import type { FirstRunContent } from '@runeditrun/rer/modules/first-run'
import { runtimeBindings, type Bindings } from '../auth.server'
import branding from '../branding.json'
import { commit, guard, insist, NectarError, newId, now, one, stmt } from './core'
import { billingCurrency } from './currency'
import { validTimeZone } from './dates'
import { Input } from './input'
import { approvedOrigin } from './portal-policy'

const installer = 'system:company-setup'
const workspaceRecords = `SELECT 1 FROM nc_business UNION ALL SELECT 1 FROM nc_customers
  UNION ALL SELECT 1 FROM nc_products UNION ALL SELECT 1 FROM nc_meters
  UNION ALL SELECT 1 FROM nc_portal_policy`

export async function applyFirstRun(bindings: Bindings, content: FirstRunContent) {
  const env = runtimeBindings(bindings)
  if (await one(env, `${workspaceRecords} LIMIT 1`)) return

  const input = Input.of(content)
  const name = input.text('name', { max: 160 })
  const address = input.text('address', { optional: true, max: 400 })
  const email = input.text('email', { optional: true }).toLowerCase()
  const timezone = input.text('timeZone', { max: 60 })
  const currency = billingCurrency(input.text('currency', { max: 3 }))
  const origin = approvedOrigin(env, env.AUTH_ORIGIN)
  insist(validTimeZone(timezone), 'invalid_timezone')
  insist(!email || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 'invalid_billing_email')

  const offers = input.json('offers') ?? []
  insist(Array.isArray(offers) && offers.length <= 50, 'invalid_offers')
  const products = offers.map((offer, index) => {
    insist(offer && typeof offer === 'object' && !Array.isArray(offer), 'invalid_offer')
    const input = Input.of(offer)
    return {
      id: newId(), code: `offer-${index + 1}`, revision: newId(),
      name: input.text('name', { max: 160 }),
      description: input.text('description', { max: 500, optional: true }),
    }
  })
  const catalog = JSON.stringify(products)
  const revision = newId()
  const at = now()

  try {
    await commit(env, [
      guard(env, 'stale', `NOT EXISTS (${workspaceRecords})`),
      stmt(env, `INSERT INTO nc_business (singleton, legal_name, address, billing_email, currency, timezone, invoice_prefix, credit_prefix, updated_at)
        VALUES (1, ?, ?, ?, ?, ?, 'INV', 'INV-CN-', ?)`, name, address, email, currency, timezone, at),
      stmt(env, `INSERT INTO nc_portal_policy (singleton, hosts_json, parents_json, revision, brand_color)
        VALUES (1, ?, '[]', ?, ?)`, JSON.stringify([origin]), revision, branding.primaryColor),
      stmt(env, `INSERT INTO nc_audit (at, actor, action, subject, detail)
        SELECT ?, ?, 'portal.configure', revision, ? FROM nc_portal_policy WHERE revision = ?`, at, installer, JSON.stringify({ hosts: [origin], parents: [] }), revision),
      stmt(env, `INSERT INTO nc_products (id, code, name, description, revision, created_at)
        SELECT value->>'id', value->>'code', value->>'name', value->>'description', value->>'revision', ?
        FROM json_each(?)`, at, catalog),
      stmt(env, `INSERT INTO nc_audit (at, actor, action, subject, detail)
        SELECT ?, ?, 'product.create', p.id, json_object('code', p.code, 'name', p.name)
        FROM json_each(?) JOIN nc_products p ON p.id = value->>'id'`, at, installer, catalog),
    ], { actor: installer, action: 'business.configure', subject: 'business', detail: { legalName: name, currency, timezone, prefix: 'INV', terms: 30 } })
  } catch (error) {
    // A concurrent first request or owner write populated the workspace.
    if (!(error instanceof NectarError) || error.code !== 'stale' || !await one(env, `${workspaceRecords} LIMIT 1`)) throw error
  }
}
