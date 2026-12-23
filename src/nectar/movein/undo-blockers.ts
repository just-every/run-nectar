// What keeps a completed move from being undone, read for whole moves at once.
// Every native edit of an imported record gives it a new revision or adds a
// record that depends on it. Undo itself compares each record's full value again
// in the transaction that removes it.
import type { Bindings } from '../../auth.server'
import { all, type Row } from '../core'
import { DEPENDENTS, DOCUMENT_COLLECTIONS, NUMBERING_SOURCES } from './target'

export interface UndoBlocker { kind: string; target: string; reason: string }

/** Invoices and credit notes share a table. */
const DOCUMENTS = "'invoice','credit_note'"
/** Records another move brought that stand on this one, as when a book moves in parts. That move is undone first. */
const elsewhere = (from: string, kinds: string, id: string) => ` + (SELECT COUNT(*) FROM ${from} AND NOT EXISTS(SELECT 1 FROM ik_provenance o
  WHERE o.destination = p.destination AND o.target_kind IN (${kinds}) AND o.target_id = ${id} AND o.reversed = 0 AND o.job_id = p.job_id))`

/** Where each kind lives, and which of its rows an import may own. */
const RECORDS: Record<string, { table: string; own: string; dependents: string }> = {
  meter: { table: 'nc_meters', own: "t.origin = 'import'", dependents: DEPENDENTS.meter + elsewhere("nc_prices d WHERE d.meter_id = ?1 AND d.origin = 'import'", "'price'", 'd.id') },
  product: { table: 'nc_products', own: "t.origin = 'import'", dependents: DEPENDENTS.product + elsewhere("nc_prices d WHERE d.product_id = ?1 AND d.origin = 'import'", "'price'", 'd.id') },
  price: { table: 'nc_prices', own: "t.origin = 'import'", dependents: DEPENDENTS.price + elsewhere("nc_items d WHERE d.price_id = ?1 AND d.origin = 'import'", "'subscription'", 'd.subscription_id') },
  customer: { table: 'nc_customers', own: "t.origin = 'import'", dependents: DEPENDENTS.customer + elsewhere("nc_subscriptions d WHERE d.customer_id = ?1 AND d.origin = 'import'", "'subscription'", 'd.id') + elsewhere('nc_incumbent_invoices d WHERE d.customer_id = ?1', DOCUMENTS, 'd.id') },
  subscription: { table: 'nc_subscriptions', own: "t.origin = 'import'", dependents: DEPENDENTS.subscription + elsewhere('nc_incumbent_invoices d WHERE d.subscription_id = ?1', DOCUMENTS, 'd.id') },
  // The number register's choices are few and have no index: they are read once, not once per document.
  invoice: { table: 'nc_incumbent_invoices', own: "t.document_kind = 'invoice'", dependents: `${DOCUMENT_COLLECTIONS} + (?1 IN (SELECT source FROM numbered))` },
  credit_note: { table: 'nc_incumbent_invoices', own: "t.document_kind = 'credit-note'", dependents: `${DOCUMENT_COLLECTIONS} + (?1 IN (SELECT source FROM numbered))` },
  history: { table: 'nc_incumbent_history', own: '1', dependents: '0' },
}

/** Every record of these moves that has since been edited or built on, by move. */
export async function undoBlockers(env: Bindings, jobs: string[]): Promise<Map<string, UndoBlocker[]>> {
  const found = new Map<string, UndoBlocker[]>(jobs.map(job => [job, []]))
  if (!jobs.length) return found
  for (const [kind, { table, own, dependents }] of Object.entries(RECORDS)) {
    const rows = await all<Row>(env, `WITH numbered AS MATERIALIZED (${NUMBERING_SOURCES}), state AS (
        SELECT p.job_id, p.ordinal, p.effect_ordinal, p.target_id, t.id IS NULL AS removed,
          t.revision IS NOT json_extract(p.record_json, '$.appliedRevision') AS edited, ${dependents.replaceAll('?1', 'p.target_id')} AS dependents
        FROM ik_provenance p LEFT JOIN ${table} t ON t.id = p.target_id AND ${own}
        WHERE p.job_id IN (SELECT value FROM json_each(?)) AND p.reversed = 0 AND p.target_kind = ?)
      SELECT * FROM state WHERE removed OR edited OR dependents ORDER BY ordinal, effect_ordinal`, JSON.stringify(jobs), kind)
    for (const row of rows) found.get(row.job_id)!.push({ kind, target: row.target_id,
      reason: row.removed ? 'removed since import' : row.dependents ? `${row.dependents} later record(s) depend on it` : 'edited since import' })
  }
  // A closed month keeps the revenue it counted. Without its invoices no closed month could be read again.
  const closed = await all<{ job_id: string; id: string; period: string; invoices: number }>(env, `SELECT p.job_id, c.id, c.period, COUNT(DISTINCT p.target_id) AS invoices FROM nc_period_closes c JOIN json_each(c.keys_json) k
    JOIN ik_provenance p ON p.target_id = substr(k.value, 1, instr(k.value, '|') - 1) AND p.target_kind = 'invoice' AND p.job_id IN (SELECT value FROM json_each(?)) AND p.reversed = 0 GROUP BY p.job_id, c.id ORDER BY c.period`, JSON.stringify(jobs))
  for (const close of closed) found.get(close.job_id)!.push({ kind: 'period_close', target: close.id, reason: `${close.period} is closed and counts ${close.invoices} of its invoices. Keep this import: a newer capture can be imported over it` })
  return found
}
