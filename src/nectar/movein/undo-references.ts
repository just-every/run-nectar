// Which records still use the ones an import brought. Undo deletes, so one
// reference that stays would stop it half-way. The references are read from the
// database's own foreign keys: a table added later is covered without a list here.
import type { Bindings } from '../../auth.server'
import { all, readsTogether } from '../core'

/** Imported records that leave together, and the record of the journal each of their rows leaves with. */
interface Home { kind: string; id: string; only?: string }
const own = (kind: string): Home => ({ kind: `'${kind}'`, id: '#.id' })
const withSubscription = (only?: string): Home => ({ kind: "'subscription'", id: '#.subscription_id', only })
const HOMES: Record<string, Home> = {
  nc_meters: own('meter'), nc_products: own('product'), nc_prices: own('price'), nc_customers: own('customer'), nc_subscriptions: own('subscription'),
  nc_incumbent_history: own('history'),
  nc_incumbent_invoices: { kind: "CASE #.document_kind WHEN 'invoice' THEN 'invoice' ELSE 'credit_note' END", id: '#.id' },
  nc_price_intervals: { kind: "'price'", id: '#.price_id' },
  nc_contacts: { kind: "'customer'", id: '#.customer_id', only: "#.created_by = 'import:chargebee'" },
  nc_items: withSubscription("#.origin = 'import'"),
  nc_amendments: withSubscription("#.origin = 'import'"),
  nc_amendment_scopes: withSubscription("EXISTS(SELECT 1 FROM nc_amendments a WHERE a.id = #.amendment_id AND a.origin = 'import')"),
  nc_coupon_amount_terms: withSubscription(),
  // Bills rated only to compare. Any other bill already counts against its subscription.
  nc_invoices: withSubscription(),
}
/** A moved bill names its customer and subscription without a foreign key. It must not outlive them. */
const UNDECLARED = [['nc_incumbent_invoices', 'customer_id', 'nc_customers'], ['nc_incumbent_invoices', 'subscription_id', 'nc_subscriptions']] as const
/** Large, and answered already: usage counts against its customer and meter, and a line leaves with its bill. */
const COUNTED = new Set(['nc_usage_events', 'nc_invoice_lines'])
/** Whose record a row is, where an erased customer's record stays in the books after its journal entry has gone. */
const CUSTOMER: Record<string, string> = {
  nc_subscriptions: 'c.customer_id', nc_incumbent_invoices: 'c.customer_id',
  nc_items: '(SELECT s.customer_id FROM nc_subscriptions s WHERE s.id = c.subscription_id)',
  nc_amendments: '(SELECT s.customer_id FROM nc_subscriptions s WHERE s.id = c.subscription_id)',
}

export interface Reference {
  job: string
  /** The imported record that is used, and the column that names it. */
  kind: string; target: string; table: string; column: string
  /** The record of the same import that uses it; null when the user stays whatever this import does. */
  by: { kind: string; target: string } | null
  count: number
  /** Every user belongs to an erased customer. */
  erased: boolean
}

type Link = { table: string; columns: [string, string][]; parent: string }
async function links(env: Bindings): Promise<Link[]> {
  const tables = await all<{ name: string }>(env, "SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE '%REFERENCES%' AND name GLOB 'nc_*' ORDER BY name")
  const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`
  const found: Link[] = UNDECLARED.map(([table, column, parent]) => ({ table, columns: [[column, 'id']], parent }))
  const keys = await Promise.all(tables.filter(({ name }) => !COUNTED.has(name)).map(async ({ name }) =>
    ({ name, rows: await all<{ id: number; seq: number; table: string; from: string; to: string | null; on_delete: string }>(env, `PRAGMA foreign_key_list(${quoted(name)})`) })))
  for (const { name, rows } of keys) for (const id of new Set(rows.map(row => row.id))) {
    const key = rows.filter(row => row.id === id).sort((a, b) => a.seq - b.seq)
    // What the database itself removes with a record does not stop an undo. Earned revenue is no such thing.
    if (!Object.hasOwn(HOMES, key[0].table) || key[0].on_delete === 'CASCADE' && name !== 'nc_incumbent_revenue') continue
    found.push({ table: name, columns: key.map(row => [row.from, row.to ?? 'id']), parent: key[0].table })
  }
  return found
}

/** Uses of these imports' records by records that stay, and with `within` also by the import's own other records. */
export async function references(env: Bindings, jobs: string[], within = false): Promise<Reference[]> {
  if (!jobs.length) return []
  const reads = readsTogether(env)
  const at = (text: string, alias: string) => text.replaceAll('#', alias)
  const journal = (alias: string, home: Home, row: string) => `${alias}.destination = 'billing' AND ${alias}.target_kind = ${at(home.kind, row)} AND ${alias}.target_id = ${at(home.id, row)} AND ${alias}.reversed = 0`
  const answers = await Promise.all((await links(reads)).map(async ({ table, columns, parent }) => {
    const target = HOMES[parent], user = Object.hasOwn(HOMES, table) ? HOMES[table] : undefined, customer = CUSTOMER[table]
    // The user's table leads the join, so the many empty ones cost nothing.
    const rows = await all<{ job_id: string; target_kind: string; target_id: string; by_kind: string | null; by_target: string | null; n: number; erased: number }>(reads, `
      SELECT p.job_id, p.target_kind, p.target_id, ${user ? 'o.target_kind' : 'NULL'} AS by_kind, ${user ? 'o.target_id' : 'NULL'} AS by_target, COUNT(*) AS n,
        ${customer ? `MIN(EXISTS(SELECT 1 FROM nc_customers e WHERE e.id = ${customer} AND e.erased_at IS NOT NULL))` : '0'} AS erased
      FROM ${table} c CROSS JOIN ${parent} t ON ${columns.map(([from, to]) => `t."${to}" = c."${from}"`).join(' AND ')}
      CROSS JOIN ik_provenance p ON ${journal('p', target, 't')}
      ${user ? `LEFT JOIN ik_provenance o ON ${journal('o', user, 'c')} AND o.job_id = p.job_id AND ${at(user.only ?? '1', 'c')}` : ''}
      WHERE p.job_id IN (SELECT value FROM json_each(?)) AND ${at(target.only ?? '1', 't')}${user ? within ? ' AND o.id IS NOT p.id' : ' AND o.id IS NULL' : ''}
      GROUP BY p.job_id, p.target_kind, p.target_id, by_kind, by_target`, JSON.stringify(jobs))
    return rows.map((row): Reference => ({ job: row.job_id, kind: row.target_kind, target: row.target_id, table, column: columns.map(([from]) => from).join(','),
      by: row.by_kind === null ? null : { kind: row.by_kind, target: row.by_target! }, count: row.n, erased: !!row.erased }))
  }))
  return answers.flat()
}
