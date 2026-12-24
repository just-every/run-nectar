import type { Bindings } from '../auth.server'
import { actorLabel, requireOwner, type Actor } from './actor'
import { all, commit, guard, insist, one, parseJson, stmt, type Row } from './core'
import { clockInstant } from './clock'
import { business } from './business'
import { isDate, localDate } from './dates'
import { privacyCheckpoint } from './erasure-checkpoint'
import { financialAnniversary, financialHistory } from './erasure-history'
import { erasureChunks } from './erasure-sql'

// The retention register has no generation trigger. Check its exact membership
// and dates in the removal transaction without carrying any legal names.
function retainedGuards(env: Bindings, request: Row, retained: Row[]) {
  const guards = [guard(env, 'stale', '(SELECT COUNT(*) FROM nc_erasure_financial WHERE request_id=?)=?', request.id, retained.length)]
  for (const chunk of erasureChunks(retained.map(row => [row.kind, row.record_id, row.document_date]))) {
    guards.push(guard(env, 'stale', `NOT EXISTS(SELECT 1 FROM json_each(?) entry
      LEFT JOIN nc_erasure_financial f ON f.kind=json_extract(entry.value,'$[0]') AND f.record_id=json_extract(entry.value,'$[1]')
      WHERE f.request_id IS NOT ? OR f.retain_until IS NOT ? OR f.document_date IS NOT json_extract(entry.value,'$[2]'))`,
      JSON.stringify(chunk), request.id, request.retain_until))
  }
  return guards
}

// Numbering evidence stays outside the deletion graph. The register below
// is checked against the selected documents and fenced in the same batch.
const capturedInvoices = `source_invoice_id IN (SELECT record_id FROM nc_erasure_financial
  WHERE request_id=? AND kind='incumbent-invoice')`

/** Statutory removal is explicit and owner-authorized. An entire customer's
 * financial group expires together, from its latest issue/payment date. */
export async function purgeErasure(env: Bindings, actor: Actor) {
  requireOwner(actor)
  const company = await business(env), removed: string[] = []
  if (!company) return { removed }
  const day = localDate(clockInstant(env), company.timezone)
  // Older approvals could record a nonexistent February 29. Accept that
  // spelling only when the retained dates prove today's clamped anniversary.
  const through = day.endsWith('-02-28') && !isDate(day.slice(0, 8) + '29') ? day.slice(0, 8) + '29' : day
  const due = await all(env, `SELECT id,customer_id,retain_until,receipt_json FROM nc_erasure_requests
    WHERE status='complete' AND purged_at IS NULL AND retain_until<=?`, through)
  for (const request of due) {
    const generation = await one(env, 'SELECT value FROM nc_privacy_generation WHERE id=1')
    insist(generation, 'erasure_source_changed', 409)
    const retained = await all(env, `SELECT kind,record_id,document_date,retain_until FROM nc_erasure_financial
      WHERE request_id=? ORDER BY document_date`, request.id)
    insist(retained.length && retained.every(row => row.retain_until === request.retain_until && isDate(row.document_date)),
      'financial_retention_mismatch', 409)
    const latest = retained.at(-1)!.document_date, anniversary = financialAnniversary(latest)
    const legacyLeapDay = latest.endsWith('-02-29') && request.retain_until === anniversary.slice(0, 8) + '29'
    insist(anniversary <= day && (isDate(request.retain_until) || legacyLeapDay), 'financial_retention_mismatch', 409)

    const history = await financialHistory(env, request.customer_id, retained)
    const receipt = parseJson<Row>(request.receipt_json, {}), at = clockInstant(env)
    insist(receipt?.request === request.id && receipt.customer === request.customer_id && receipt.retained?.until === request.retain_until,
      'financial_retention_mismatch', 409)
    const captures = retained.some(row => row.kind === 'incumbent-invoice')
      ? await one(env, `SELECT COUNT(*) AS n FROM nc_numbering_sources WHERE ${capturedInvoices}`, request.id) : null
    receipt.removal = { at, records: history.records, retainedLegalIdentityRemoved: true,
      ...(captures?.n ? { numberingSourcesDetached: captures.n } : {}) }
    const statements = [
      guard(env, 'stale', '(SELECT value FROM nc_privacy_generation WHERE id=1)=?', generation.value),
      guard(env, 'stale', `EXISTS(SELECT 1 FROM nc_erasure_requests r JOIN nc_customers c ON c.id=r.customer_id
        WHERE r.id=? AND r.customer_id=? AND c.erased_at IS NOT NULL AND r.status='complete' AND r.approved_by IS NOT NULL
          AND r.purged_at IS NULL AND r.retain_until=? AND r.retain_until<=? AND r.receipt_json=?)`,
        request.id, request.customer_id, request.retain_until, through, request.receipt_json),
      ...retainedGuards(env, request, retained),
      guard(env, 'authority', `EXISTS(SELECT 1 FROM nc_members m JOIN oa_operators o ON o.email=m.email
        WHERE m.id=? AND m.role='owner' AND m.status='active' AND o.role='owner' AND o.status='active'
        AND (? IS NULL OR EXISTS(SELECT 1 FROM oa_sessions s WHERE s.id=? AND s.operator_id=o.id AND s.revoked_at IS NULL
          AND s.expires_at>CAST(strftime('%s','now') AS INTEGER)*1000 AND s.operator_version=o.version)))`,
        actor.id, actor.sessionId, actor.sessionId),
      stmt(env, "UPDATE nc_erasure_requests SET status='verified' WHERE id=?", request.id),
      stmt(env, 'INSERT INTO nc_privacy_context(request_id) VALUES(?)', request.id),
      ...(captures?.n ? [stmt(env, `UPDATE nc_numbering_sources SET removed_invoice_id=source_invoice_id,
        source_invoice_id=NULL WHERE ${capturedInvoices}`, request.id)] : []),
      stmt(env, 'DELETE FROM nc_erasure_financial WHERE request_id=?', request.id),
      ...history.statements,
      stmt(env, "UPDATE nc_erasure_requests SET status='complete',purged_at=?,receipt_json=? WHERE id=?", at, JSON.stringify(receipt), request.id),
      stmt(env, 'DELETE FROM nc_privacy_context WHERE request_id=?', request.id),
      ...(await privacyCheckpoint(env)).map(s => stmt(env, s.sql, ...(s.params ?? []))),
    ]
    await commit(env, statements, { actor: actorLabel(actor), action: 'erasure.financial.remove', subject: request.id, detail: receipt.removal })
    removed.push(request.id)
  }
  return { removed }
}

/** The owner's approved retention decision authorizes the daily statutory sweep.
 * An active owner is rechecked in each removal transaction. */
export async function removeExpiredFinancialRecords(env: Bindings) {
  const owner = await one(env, `SELECT m.* FROM nc_members m JOIN oa_operators o ON o.email=m.email
    WHERE m.role='owner' AND m.status='active' AND o.role='owner' AND o.status='active' ORDER BY m.id LIMIT 1`)
  if (!owner) return { removed: [] }
  return purgeErasure(env, { id: owner.id, kind: 'member', role: 'owner', name: owner.name, email: owner.email,
    sessionId: null, capabilities: new Set(['read', 'settings']) })
}
